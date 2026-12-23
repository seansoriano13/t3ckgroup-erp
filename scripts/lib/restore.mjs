/**
 * Restores a dump into a Supabase project or local stack (#1835), keeping owners and permissions, and
 * restores one table beside the live one. pg_restore and psql run from the postgres:17 image, so this needs
 * Docker and nothing else. Cron jobs come back switched off.
 */
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SafeError } from "./backupSettings.mjs"
import { countSql } from "./dbDump.mjs"
import { docker } from "./dbDocker.mjs"
import { intoSideTable, notLoaded, parseToc, planRestore, withoutEmptyTables } from "./restorePlan.mjs"
import { countMismatches, describeError, parseRestoreErrors, unexpectedErrors } from "./restoreCheck.mjs"

const IMAGE = "postgres:17"

/** Errors understood to be harmless in a restore into a project: `{ entry: RegExp, message: RegExp, why }`. */
export const ALLOWED_RESTORE_ERRORS = []

const sslMode = (url) => (/^(127\.0\.0\.1|localhost)$/.test(new URL(url).hostname) ? "disable" : "require")

/** Runs one program of the postgres image. The connection string travels in the environment only. */
function tool(url, script, { folder, stdin } = {}) {
  const env = { PGURL: url, PGSSLMODE: sslMode(url) }
  const mount = folder ? ["-v", `${folder}:/recovery`] : []
  return docker(
    ["run", "--rm", "-i", "--network", "host", ...mount, "-e", "PGURL", "-e", "PGSSLMODE", IMAGE, "sh", "-c", script],
    { env, stdin },
  )
}

export async function psql(url, sql, { flags = "" } = {}) {
  const result = await tool(url, `exec psql "$PGURL" -X -q -At -F '\t' -v ON_ERROR_STOP=1 -v VERBOSITY=verbose ${flags}`, { stdin: sql })
  if (result.code !== 0) throw psqlFailure(result.stderr)
  return result.stdout.split(/\r?\n/).filter(Boolean)
}

/**
 * psql's full message can quote a row: kept off the error's message, which is all the public log prints.
 * These messages name only objects of the schema, which is safe to print and needed to act on them.
 */
export function psqlFailure(stderr) {
  const code = /ERROR:\s+([0-9A-Z]{5})/.exec(stderr)?.[1]
  const named = /(?:permission denied (?:for (?:table|sequence|schema|function) [\w.]+|to set parameter "[\w.]+")|(?:column "\w+" of )?relation "[\w.]+" (?:does not exist|already exists))/.exec(stderr)?.[0]
  const error = new SafeError(`A database statement failed${code ? ` (${code})` : ""}${named ? `: ${named}` : ""}.`)
  error.detail = stderr
  return error
}

/** The dump alone in its own folder, which the containers mount. */
async function withDumpFolder(dumpFile, work) {
  const folder = mkdtempSync(join(tmpdir(), "restore-"))
  try {
    copyFileSync(dumpFile, join(folder, "database.dump"))
    return await work(folder)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

async function read(folder, args) {
  const result = await docker(["run", "--rm", "-v", `${folder}:/recovery:ro`, IMAGE, "pg_restore", ...args, "/recovery/database.dump"])
  if (result.code !== 0) throw new SafeError("The dump could not be read.")
  return result.stdout
}

const INVENTORY_SQL = `
  select 'role', current_user
  union all select 'schemas', nspname from pg_namespace
  union all select 'tables', format('%s.%s', n.nspname, c.relname)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where case when c.relkind in ('r', 'p') then has_table_privilege(c.oid, 'INSERT')
               when c.relkind = 'S' then has_sequence_privilege(c.oid, 'UPDATE') else false end
  union all select 'extensions', extname from pg_extension
  union all select 'triggers', format('%s.%s.%s', n.nspname, c.relname, t.tgname)
    from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
    where not t.tgisinternal
  union all select 'policies', format('%s.%s.%s', schemaname, tablename, policyname) from pg_policies
  union all select 'eventTriggers', evtname from pg_event_trigger
  union all select 'publications', pubname from pg_publication`

export async function inventory(url) {
  const found = {}
  for (const name of ["schemas", "tables", "extensions", "triggers", "policies", "eventTriggers", "publications"]) found[name] = new Set()
  for (const line of await psql(url, INVENTORY_SQL)) {
    const [kind, value] = line.split("\t")
    if (kind === "role") found.role = value
    else found[kind].add(value)
  }
  return found
}

/** New tables would otherwise get the project's default grants on top of the ones the dump gives. */
const NO_DEFAULT_GRANTS = ["tables", "sequences", "functions"]
  .map((kind) => `alter default privileges in schema public revoke all on ${kind} from anon, authenticated, service_role;`)
  .join("\n")

/** The cron jobs of the dump, scheduled and switched off in one transaction, so none can start. */
async function restoreCronJobs(url, folder) {
  const sql = await read(folder, ["--data-only", "--schema=cron", "--table=job", "--file=-"])
  const copy = /^COPY cron\.job \(([^)]*)\) FROM stdin;\r?\n[\s\S]*?^\\\.\r?$/m.exec(sql)
  if (!copy) return 0
  const [count] = await psql(url, [
    "begin;",
    "create temp table recovered_jobs (like cron.job);",
    copy[0].replace("COPY cron.job ", "COPY recovered_jobs "),
    `select count(cron.alter_job(case when jobname is null then cron.schedule(schedule, command)
       else cron.schedule(jobname, schedule, command) end, active => false)) from recovered_jobs;`,
    "commit;",
  ].join("\n"))
  return Number(count)
}

/**
 * The sign-in accounts and storage rows go first, into tables the project already has, all or nothing. As a
 * replica, its triggers and foreign keys stay quiet, so the order does not matter. A statement can set
 * that role in a Supabase project; a connection setting is refused.
 */
async function loadPlatformRows(url, folder, lines) {
  if (!lines.length) return
  writeFileSync(join(folder, "data.list"), lines.join("\n") + "\n")
  // A table with no rows has nothing to load, and the project's copy of it may be shaped differently.
  const sql = withoutEmptyTables(await read(folder, ["--use-list=/recovery/data.list", "--file=-"]))
  await psql(url, `set session_replication_role = replica;\n${sql}`, { flags: "--single-transaction" })
}

/**
 * Into a project that has none of the app's tables yet.
 * @returns {Promise<{ problems: string[], leftOut: Map<string,string>, ownSchemas: string[], cronJobs: number }>}
 */
export async function restoreDatabase(dumpFile, url, { allowed = ALLOWED_RESTORE_ERRORS, log = () => {}, debug = () => {} } = {}) {
  const [used] = await psql(url, "select count(*) from pg_tables where schemaname = 'public'")
  if (used !== "0") throw new SafeError("Refused: the target already has tables in public. Restore into a new, empty project. Nothing was changed.")

  return withDumpFolder(dumpFile, async (folder) => {
    const plan = planRestore(parseToc(await read(folder, ["--list"])), await inventory(url))
    writeFileSync(join(folder, "restore.list"), plan.keep.join("\n") + "\n")
    await psql(url, NO_DEFAULT_GRANTS)
    log(`Restoring ${plan.data.length + plan.keep.length} entries.`)
    await loadPlatformRows(url, folder, plan.data)
    const result = await tool(url, 'exec pg_restore -d "$PGURL" --use-list=/recovery/restore.list /recovery/database.dump', { folder })
    debug(result.stderr) // quotes rows: for made-up data only
    const errors = parseRestoreErrors(result.stderr)
    const problems = unexpectedErrors(errors, allowed).map(describeError)
    if (result.code !== 0 && !errors.length) problems.push(`pg_restore failed (exit ${result.code}).`)
    const cronJobs = await restoreCronJobs(url, folder)
    return { problems, errors, leftOut: plan.leftOut, ownSchemas: plan.ownSchemas, cronJobs }
  })
}

/** Row counts of the restored database against the manifest, for every table a restore loads. */
export async function compareCounts(url, tables) {
  const there = new Set(await psql(url, "select format('%I.%I', schemaname, tablename) from pg_tables"))
  const compared = tables.filter((t) => !notLoaded(t.name.replaceAll('"', "")))
  const present = compared.filter((t) => there.has(t.name))
  const sql = present.map((t, i) => countSql(t).replace("select ", `select ${i}, `) + ";").join("\n")
  const found = new Map((await psql(url, `set row_security = off;\n${sql}`)).map((line) => {
    const [i, rows] = line.split("\t")
    return [present[i].name, Number(rows)]
  }))
  // A table with no rows that the project does not have loses nothing.
  const mismatches = countMismatches(compared.filter((t) => t.rows > 0 || there.has(t.name)), found)
  return { compared: compared.length, skipped: tables.length - compared.length, mismatches }
}

/** One table's rows into recovery.<table>, to copy back from by hand. The live table is not touched. */
export async function restoreTable(dumpFile, name, url) {
  const [schema, table] = name.split(".")
  if (!/^[a-z_][a-z0-9_]*$/.test(schema ?? "") || !/^[a-z_][a-z0-9_]*$/.test(table ?? "")) {
    throw new SafeError("Name the table as schema.table, for example public.employees.")
  }
  const [live, earlier] = await psql(url, `select count(*) filter (where schemaname = '${schema}'),
    count(*) filter (where schemaname = 'recovery') from pg_tables where tablename = '${table}'`).then(([line]) => line.split("\t"))
  if (live !== "1") throw new SafeError("The target has no such table. Restore the whole copy into a local stack and take it from there.")
  if (earlier !== "0") {
    throw new SafeError(`recovery.${table} is still there from an earlier restore. Copy what you need from it, then drop it and run this again. Nothing was changed.`)
  }
  return withDumpFolder(dumpFile, async (folder) => {
    const data = await read(folder, ["--data-only", `--schema=${schema}`, `--table=${table}`, "--file=-"])
    await psql(url, [
      "create schema if not exists recovery;",
      "revoke all on schema recovery from public, anon, authenticated;",
      `create table recovery."${table}" (like "${schema}"."${table}");`,
      intoSideTable(data, schema, table),
    ].join("\n"), { flags: "--single-transaction" })
    const [rows] = await psql(url, `select count(*) from recovery."${table}"`)
    return Number(rows)
  })
}
