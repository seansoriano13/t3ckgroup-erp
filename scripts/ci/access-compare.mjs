// Everyone's access, before and after migrations run (#1853, spec #1830). Run by
// .github/workflows/access-compare.yml: it takes a run, waits until the database has every migration of
// this branch, takes another and compares them.
//
//   ACCESS_TARGET  staging (default) or prod. Prod compares rights only, never the tables.
//   ACCESS_ONCE    true: one run, its counts and its fingerprint, and no waiting.
//
// It only reads. The repo is public and so are its logs: it prints counts, table names and error codes,
// never a person. The runs name people, so they stay in memory and are never saved.
import { readdirSync } from "node:fs"
import pg from "pg"
import { compareRuns, fingerprint, summarize } from "../lib/accessCheck.mjs"
import { takeRun } from "../lib/accessRun.mjs"

const TARGETS = {
  staging: { ref: "fpjxdyowngpnovotbzqi", env: "STAGING_DB_URL", name: "Staging", next: "Merge now.", giveUpMinutes: 60 },
  prod: { ref: "epqmberwewztzbrkhhss", env: "PROD_DB_URL", name: "Production", next: "Run the production migration step now.", giveUpMinutes: 300 },
}
const POLL_MS = 15_000

const target = process.env.ACCESS_TARGET || "staging"
const once = process.env.ACCESS_ONCE === "true"
const settings = TARGETS[target]
const url = process.env[settings?.env]
const say = (line) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`)
const countRights = (run) => run.people.reduce((n, p) => n + Object.keys(p.rights).length, 0)

async function recordedVersions() {
  const client = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
  await client.connect()
  try {
    await client.query("begin read only")
    const { rows } = await client.query("select version from supabase_migrations.schema_migrations")
    return new Set(rows.map((r) => r.version))
  } finally {
    await client.end()
  }
}

async function take(name) {
  const run = await takeRun({ target, url })
  const tables = run.tables ? `${Object.keys(run.tables).length} tables with access rules` : "rights only"
  say(`${name}: ${run.people.length} active people, ${tables}, ${run.seconds} s`)
  say(`${name}: ${countRights(run)} rights, read from the ${run.engine ? "Access Groups" : "old switches"}. Fingerprint ${fingerprint(run)}`)
  return run
}

async function main() {
  if (!settings) throw new Error("ACCESS_TARGET is staging or prod.")
  if (!url?.includes(settings.ref)) throw new Error(`${settings.env} is not ${target}'s address.`)
  if (once) {
    await take("Now")
    return
  }

  const mine = readdirSync("supabase/migrations").flatMap((file) => file.match(/^\d{14}(?=_.*\.sql$)/) ?? [])
  const missing = async () => {
    const recorded = await recordedVersions()
    return mine.filter((version) => !recorded.has(version))
  }

  const waitingFor = await missing()
  const before = await take("Before")
  say(
    waitingFor.length
      ? `Waiting for ${settings.name} to run ${waitingFor.length} migrations: ${waitingFor.join(", ")}. ${settings.next}`
      : `${settings.name} has every migration of this branch already.`,
  )
  const started = Date.now()
  while (waitingFor.length && (await missing()).length) {
    if (Date.now() - started > settings.giveUpMinutes * 60_000) throw new Error(`${settings.name} did not run them in ${settings.giveUpMinutes} minutes.`)
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
  const after = await take("After")

  const { differences, notes } = compareRuns(before, after)
  const tableMoved = (d) =>
    before.tables && after.tables && d.subject in before.tables && before.tables[d.subject] !== after.tables[d.subject]
  const still = differences.filter((d) => !tableMoved(d))
  const moved = differences.filter(tableMoved)
  for (const note of notes) say(note)
  say(`${countRights(before)} rights compared. ${still.length} differences.`)
  for (const line of summarize(still)) say(line)
  if (before.tables) {
    say(`${moved.length} more in tables whose own rows changed meanwhile, so new data.`)
    for (const line of summarize(moved)) say(line)
  }
  if (still.length) process.exitCode = 1
}

main().catch((error) => {
  // A database error can quote a row; its code cannot.
  console.error(error.code ? `Failed: ${error.code}` : `Failed: ${error.message}`)
  process.exit(2)
})
