#!/usr/bin/env node
/**
 * Proves nobody's access changed (#1833, spec #1830). Take a run before a change,
 * another after it, and compare them.
 *
 *   pnpm access:run staging                      # or: local, prod
 *   pnpm access:compare before.json after.json
 *
 * Options: --names (print who, not only counts), --out <file> (where the run
 * goes), --connections N (run; at most 4 off local), --rights-only (run),
 * --url <127.0.0.1 address> (local only).
 *
 * Reports name people. They are written to access-reports/, which git ignores.
 * compare exits 1 when there is any difference.
 *
 * A run records, for every active employee:
 *   - each right: the old switch, and the engine's answer if its tables exist;
 *   - off prod, for every table with row level security in public and storage:
 *     the rows they can read, the rows they can change, the rows they can
 *     delete, and whether they can add a row.
 * On prod it records the rights only, inside BEGIN READ ONLY ... ROLLBACK.
 *
 * HOW THE TABLE ANSWERS ARE WORKED OUT
 * Each connection holds one READ ONLY transaction, rolled back at the end, and
 * acts as a person with `set local role authenticated` and their email in
 * request.jwt.claims. Nothing can be written, so no trigger fires, nothing is
 * sent out of the database and no number sequence moves.
 *   read    count(*), with the database applying the table's rules itself.
 *   change  of the rows they can read, those that also pass the table's update
 *   delete  or delete rules. The rules are read from the catalogue and put
 *           together the way Postgres does it (permissive OR, restrictive AND),
 *           with helpers that take nothing worked out once per query for speed.
 *   add     whether any sample row passes the insert rules: up to 25 existing
 *           rows as they are, the same rows made the person's own (every column
 *           pointing at an employee set to them), and a blank one of theirs.
 * src/test/policy/1833-access-check.test.js checks these against real
 * rolled-back writes.
 *
 * NOT COVERED: what triggers or functions (RPCs) refuse or allow, column by
 * column rules, anonymous visitors, and an insert that only passes for a row
 * unlike any sampled one. Row counts move when data changes, so take the two
 * runs close together on a quiet database; a difference says when it did.
 *
 * Reads PROD_DB_URL / STAGING_DB_URL / LOCAL_DB_URL from .env.local, like
 * scripts/db-query.mjs.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { DEFAULT_LOCAL_DB_URL, loadDotEnvLocal } from "./lib/seedShared.mjs"
import { compareRuns, mismatches, summarize, targetRefusal } from "./lib/accessCheck.mjs"
import { takeRun } from "./lib/accessRun.mjs"

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..")
const reports = join(repoRoot, "access-reports")
const USAGE = `Usage: pnpm access:run <local|staging|prod> [--names] [--out file] [--connections N] [--rights-only] [--url URL]
       pnpm access:compare <first.json> <second.json> [--names]`

function fail(message) {
  console.error(message)
  process.exit(2)
}

const args = process.argv.slice(2).filter((a) => a !== "--")
const command = args.shift()
const options = { names: false, rightsOnly: false, connections: 4, out: null, url: null }
const positional = []
for (let i = 0; i < args.length; i++) {
  const arg = args[i]
  if (arg === "--names") options.names = true
  else if (arg === "--rights-only") options.rightsOnly = true
  else if (arg === "--connections") options.connections = Number(args[++i])
  else if (arg === "--out") options.out = args[++i] ?? fail(USAGE)
  else if (arg === "--url") options.url = args[++i] ?? fail(USAGE)
  else if (!arg.startsWith("-")) positional.push(arg)
  else fail(`Unknown argument: ${arg}\n${USAGE}`)
}
if (!Number.isInteger(options.connections) || options.connections < 1) fail("--connections takes a whole number above 0.")

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)
const save = (file, text) => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

if (command === "run") {
  const target = positional[0]
  if (positional.length !== 1 || !["local", "staging", "prod"].includes(target)) fail(USAGE)
  if (options.url && target !== "local") fail("--url is for local only.")
  const env = loadDotEnvLocal(repoRoot)
  const read = (name) => env[name] ?? process.env[name]
  const envVar = { prod: "PROD_DB_URL", staging: "STAGING_DB_URL", local: "LOCAL_DB_URL" }[target]
  const url = options.url ?? read(envVar) ?? (target === "local" ? DEFAULT_LOCAL_DB_URL : null)
  if (!url) fail(`Missing ${envVar} in .env.local.`)
  const prodUrl = read("PROD_DB_URL")
  const refused = targetRefusal({ target, url, prodUrl })
  if (refused) fail(refused)

  const run = await takeRun({
    ...options,
    target,
    url,
    prodUrl,
    onProgress: (done, total) => {
      if (done % 20 === 0 || done === total) console.log(`  ${done}/${total} people`)
    },
  })
  const file = resolve(options.out ?? join(reports, `${target}-${stamp()}.json`))
  save(file, JSON.stringify(run, null, 1))

  console.log(`-- ${target}, read-only, ${run.seconds} s`)
  console.log(`${run.people.length} active people; engine ${run.engine ? "present" : "not there yet"}.`)
  console.log(run.tables ? `${Object.keys(run.tables).length} tables with access rules.` : "Rights only; tables not checked.")
  const off = mismatches(run)
  if (run.engine) console.log(`${off.length} answers where the old switch and the engine disagree.`)
  for (const line of options.names ? off.map((d) => `  ${d.text}`) : summarize(off)) console.log(line)
  console.log(`Saved to ${file}`)
} else if (command === "compare") {
  if (positional.length !== 2) fail(USAGE)
  const [first, second] = positional.map((file) => JSON.parse(readFileSync(file, "utf8")))
  if (first.target !== second.target) console.log(`Note: comparing a ${first.target} run with a ${second.target} run.`)
  const { differences, notes } = compareRuns(first, second)
  const file = join(reports, `compare-${stamp()}.txt`)
  save(file, [...differences.map((d) => d.text), ...notes].join("\n") + "\n")

  for (const note of notes) console.log(note)
  console.log(`${differences.length} differences.`)
  for (const line of options.names ? differences.map((d) => `  ${d.text}`) : summarize(differences)) console.log(line)
  console.log(`Saved to ${file}`)
  process.exitCode = differences.length ? 1 : 0
} else {
  fail(USAGE)
}
