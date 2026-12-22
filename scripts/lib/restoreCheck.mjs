/**
 * Restores a dump into a throwaway Supabase Postgres and compares every table's row count with the
 * manifest. Any pg_restore error fails the check unless it is named in ALLOWED_ERRORS.
 */
import { randomBytes } from "node:crypto"
import { countSql } from "./dbDump.mjs"
import { docker } from "./dbDocker.mjs"
import { SafeError } from "./backupSettings.mjs"

export const RESTORE_IMAGE = "supabase/postgres:17.6.1.063"
const DATABASE = "restore_check"

/** Errors understood to be harmless: `{ entry: RegExp, message: RegExp, command?: RegExp, why }`. */
export const ALLOWED_ERRORS = []

const PLATFORM = "(?:cron|net|realtime|supabase_functions)"

/**
 * For a restore that keeps owners and permissions into the bare database image: it lacks the roles and parts a
 * project's own services make. Only statements whose target is one of those; nothing of the app's matches.
 */
export const PLATFORM_ERRORS = [
  new RegExp(`^ALTER (?:TYPE|FUNCTION|TABLE|SEQUENCE|SCHEMA) ${PLATFORM}[. ]`),
  new RegExp(`^(?:GRANT|REVOKE) [A-Z, ]+ ON (?:SCHEMA ${PLATFORM} |(?:TABLE|SEQUENCE|FUNCTION|TYPE) ${PLATFORM}\\.)`),
  /^ALTER PUBLICATION supabase_realtime_messages_publication OWNER TO /,
].map((command) => ({ entry: /./, message: /./, command, why: "Supabase's own parts, which the bare image lacks" }))

/** Grants and owner changes are object and role names. Any other statement could quote text, so only its verb. */
const namesOnly = (command) =>
  /^(GRANT|REVOKE|ALTER DEFAULT PRIVILEGES|CREATE EVENT TRIGGER) |^ALTER [A-Z ]+ [^']* OWNER TO [^']*;$/.test(command)
    ? command
    : command.split(" ").slice(0, 2).join(" ")

/** An event trigger holds no data, so the server's reason is safe to print too. */
export const describeError = (e) =>
  `pg_restore error at ${e.entry}${e.command ? `: ${e.command}` : ""}${/EVENT TRIGGER/.test(e.command ?? "") ? ` (${e.message})` : ""}`

/**
 * pg_restore's stderr as `{ entry, message, command? }`. `entry` is the object's type and name, and `command`
 * the part of the failed statement that names only objects, both safe to print.
 */
export function parseRestoreErrors(stderr) {
  const errors = []
  let entry = "(no object)"
  for (const line of stderr.split(/\r?\n/)) {
    const from = /^pg_restore: from TOC entry \d+; \d+ \d+ (.+?) *$/.exec(line)
    if (from) entry = from[1].replace(/ \S+$/, "") // the last word is the owner
    else if (line.startsWith("pg_restore: error:")) errors.push({ entry, message: line.slice("pg_restore: error:".length).trim() })
    else if (line.startsWith("Command was: ") && errors.length) errors.at(-1).command = namesOnly(line.slice("Command was: ".length))
  }
  return errors
}

export const unexpectedErrors = (errors, allowed = ALLOWED_ERRORS) =>
  errors.filter((e) => !allowed.some((a) =>
    a.entry.test(e.entry) && a.message.test(e.message) && (!a.command || a.command.test(e.command ?? ""))))

/** Both arguments: `name` -> rows. */
export function countMismatches(expected, found) {
  return expected.flatMap(({ name, rows }) => {
    if (!found.has(name)) return [`${name}: missing from the restore`]
    return found.get(name) === rows ? [] : [`${name}: row count differs (${rows} dumped, ${found.get(name)} restored)`]
  })
}

async function startScratch(name, image, owners) {
  const run = async (args, options) => {
    const result = await docker(args, options)
    if (result.code !== 0) throw new SafeError(`The scratch database could not be prepared (docker ${args[0]}).`)
    return result
  }
  // Over TCP: the server that runs while the image is still setting itself up only listens on a socket.
  const ready = async () => {
    for (let second = 0; second < 180; second++) {
      if ((await docker(["exec", name, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"])).code === 0) return
      await new Promise((done) => setTimeout(done, 1000))
    }
    throw new SafeError("The scratch database did not start.")
  }
  const psql = (database, sql, flags = []) =>
    docker(["exec", "-i", "-e", "PGPASSWORD=scratch", name, "psql", "-h", "127.0.0.1", "-U", "supabase_admin", "-d", database, "-At", ...flags], { stdin: sql })

  await run(["run", "-d", "--name", name, "-e", "POSTGRES_PASSWORD=scratch", image])
  await ready()
  // pg_cron can only be created in the one database it is pointed at. There it would also run the restored
  // jobs, which can call out, so launching is off.
  for (const sql of [`alter system set cron.database_name = '${DATABASE}'`, "alter system set cron.launch_active_jobs = off",
    `create database ${DATABASE} template template0`,
    // A project lets "postgres" own event triggers; the bare image only lets a superuser.
    ...(owners ? ["alter role postgres superuser"] : [])]) {
    if ((await psql("postgres", sql, ["-v", "ON_ERROR_STOP=1"])).code !== 0) throw new SafeError("The scratch database could not be prepared.")
  }
  await run(["restart", name])
  await ready()
  return { psql }
}

/**
 * `owners` keeps the dump's owners and permissions; `inspect(psql)` looks at the restored database before it
 * is thrown away (#1835).
 * @returns {Promise<{ problems: string[], errors: {entry: string, message: string}[] }>}
 */
export async function restoreCheck(dumpFile, tables, { image = RESTORE_IMAGE, allowed = ALLOWED_ERRORS, owners = false, inspect } = {}) {
  const name = `restore-check-${randomBytes(4).toString("hex")}`
  try {
    const { psql } = await startScratch(name, image, owners)
    const restore = await docker(
      ["exec", "-i", "-e", "PGPASSWORD=scratch", name, "pg_restore", "-h", "127.0.0.1", "-U", "supabase_admin",
        "-d", DATABASE, ...(owners ? [] : ["--no-owner", "--no-privileges"])],
      { stdinFile: dumpFile },
    )
    const errors = parseRestoreErrors(restore.stderr)
    const unexpected = unexpectedErrors(errors, allowed)
    const problems = unexpected.map(describeError)
    if (restore.code !== 0 && !errors.length) problems.push(`pg_restore failed (exit ${restore.code}).`)

    // One statement each, so a missing table loses only its own line.
    const sql = tables.map((t, i) => countSql(t).replace("select ", `select ${i} as i, `) + ";").join("\n")
    const counted = await psql(DATABASE, `set row_security = off;\n${sql}`, ["-F", "\t"])
    const found = new Map(
      counted.stdout.split(/\r?\n/).filter((line) => line.includes("\t")).map((line) => {
        const [i, rows] = line.split("\t")
        return [tables[i].name, Number(rows)]
      }),
    )
    problems.push(...countMismatches(tables, found))
    if (inspect) await inspect((sql, flags) => psql(DATABASE, sql, flags))
    return { problems, errors: unexpected }
  } finally {
    await docker(["rm", "-f", "-v", name]).catch(() => {})
  }
}
