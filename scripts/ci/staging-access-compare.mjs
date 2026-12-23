// Everyone's access on staging, before and after a merge that brings migrations (#1853, spec #1830).
// Run by .github/workflows/access-compare.yml: it takes a run, waits until staging has every migration
// of this branch, takes another and compares them.
//
// It only reads staging. The repo is public and so are its logs: it prints counts, table names and
// error codes, never a person. The runs name people, so they stay in memory and are never saved.
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import pg from "pg"
import { compareRuns, summarize } from "../lib/accessCheck.mjs"
import { takeRun } from "../lib/accessRun.mjs"

const STAGING_REF = "fpjxdyowngpnovotbzqi"
const POLL_MS = 15_000
const GIVE_UP_MS = 60 * 60_000

const url = process.env.STAGING_DB_URL
const say = (line) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`)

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
  const run = await takeRun({ target: "staging", url })
  say(`${name}: ${run.people.length} active people, ${Object.keys(run.tables).length} tables with access rules, ${run.seconds} s`)
  return run
}

/** What reading each creator's access adds to a list of 1,000 tasks. This branch only. */
async function timeTaskLists() {
  const client = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
  await client.connect()
  try {
    await client.query("begin read only")
    for (const [name, column] of [["without access", "e.is_head"], ["with access", "public.full_access(e)"]]) {
      const sql = `explain (analyze, format json) select t.id, ${column} from
        (select id, logged_by from public.tasks limit 1000) t join public.employees e on e.id = t.logged_by`
      await client.query(sql)
      const plan = (await client.query(sql)).rows[0]["QUERY PLAN"][0]
      say(`Task list ${name}: ${plan.Plan["Actual Rows"]} rows in ${Math.round(plan["Execution Time"])} ms`)
    }
  } finally {
    await client.end()
  }
}

async function main() {
  if (!url?.includes(STAGING_REF)) throw new Error("STAGING_DB_URL is not staging's address.")
  const mine = readdirSync("supabase/migrations").flatMap((file) => file.match(/^\d{14}(?=_.*\.sql$)/) ?? [])
  const missing = async () => {
    const recorded = await recordedVersions()
    return mine.filter((version) => !recorded.has(version))
  }

  // Two steps, so the first one's end shows outside the log: on the runner's own disk in between.
  const [stage, file] = process.argv.slice(2)
  if (stage === "before") {
    const waitingFor = await missing()
    writeFileSync(file, JSON.stringify({ waitingFor, before: await take("Before") }))
    return
  }
  const { waitingFor, before } = JSON.parse(readFileSync(file, "utf8"))
  say(waitingFor.length ? `Waiting for staging to run ${waitingFor.join(", ")}. Merge now.` : "Staging has every migration of this branch already.")
  const started = Date.now()
  while (waitingFor.length && (await missing()).length) {
    if (Date.now() - started > GIVE_UP_MS) throw new Error("Staging did not run them within an hour.")
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
  const after = await take("After")

  await timeTaskLists()

  const { differences, notes } = compareRuns(before, after)
  const tableMoved = (d) => d.subject in before.tables && before.tables[d.subject] !== after.tables[d.subject]
  const still = differences.filter((d) => !tableMoved(d))
  const moved = differences.filter(tableMoved)
  for (const note of notes) say(note)
  const rights = before.people.reduce((n, p) => n + Object.keys(p.rights).length, 0)
  say(`${rights} rights compared. ${still.length} differences.`)
  for (const line of summarize(still)) say(line)
  say(`${moved.length} more in tables whose own rows changed meanwhile, so new data.`)
  for (const line of summarize(moved)) say(line)
  if (still.length) process.exitCode = 1
}

main().catch((error) => {
  // A database error can quote a row; its code cannot.
  console.error(error.code ? `Failed: ${error.code}` : `Failed: ${error.message}`)
  process.exit(2)
})
