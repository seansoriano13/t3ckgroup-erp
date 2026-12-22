#!/usr/bin/env node
/**
 * Puts the recovery copy of the database back (spec #1829, ticket #1835). Steps:
 * docs/runbooks/restore-from-recovery-copy.md. Get the dump first with `scripts/db-copy.mjs open`.
 *
 *   node scripts/restore.mjs database <dump file>                 into a new, empty project or local stack
 *   node scripts/restore.mjs table <dump file> <schema.table>     into recovery.<table>, beside the live one
 *
 * The target's connection string comes from RESTORE_DB_URL. A target that is not on this computer is
 * refused unless named with `--into-project <ref>`; prod also needs `--this-is-prod`.
 */
import { dirname, join, basename } from "node:path"
import { existsSync, readFileSync } from "node:fs"
import { parseArgs } from "node:util"
import { SafeError, requireSettings, safeMessage } from "./lib/backupSettings.mjs"
import { assertSafeTarget } from "./lib/restorePlan.mjs"

async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { "into-project": { type: "string" }, "this-is-prod": { type: "boolean" } },
  })
  const [command, dumpFile, table] = positionals
  if (!(command === "database" && dumpFile) && !(command === "table" && table)) {
    throw new SafeError("Usage: node scripts/restore.mjs <database <dump file> | table <dump file> <schema.table>>")
  }
  requireSettings(process.env, ["RESTORE_DB_URL"])
  const url = process.env.RESTORE_DB_URL
  assertSafeTarget(url, { intoProject: values["into-project"], thisIsProd: values["this-is-prod"] })
  const restore = await import("./lib/restore.mjs")

  if (command === "table") {
    const rows = await restore.restoreTable(dumpFile, table, url)
    return console.log(`PASS: ${rows} rows are in the recovery schema. The live table was not changed.`)
  }
  const result = await restore.restoreDatabase(dumpFile, url, { log: console.log })
  for (const [name, why] of result.leftOut) console.log(`Left out: ${name} (${why}).`)
  console.log(`Cron jobs restored switched off: ${result.cronJobs}.`)
  const manifestFile = join(dirname(dumpFile), basename(dumpFile).replace(/\.dump$/, ".manifest.json"))
  if (existsSync(manifestFile)) {
    const counts = await restore.compareCounts(url, JSON.parse(readFileSync(manifestFile)).tables)
    console.log(`Row counts compared for ${counts.compared} tables; ${counts.skipped} not restored by design.`)
    result.problems.push(...counts.mismatches)
  }
  if (result.problems.length) throw new SafeError(result.problems.join("\n"))
  return console.log("PASS: the database is restored.")
}

main(process.argv.slice(2)).catch((error) => {
  console.error(`FAIL: ${safeMessage(error)}`)
  process.exitCode = 1
})
