#!/usr/bin/env node
/**
 * The daily recovery copy of the database, kept outside Supabase (spec #1829, ticket #1832).
 * Used by .github/workflows/daily-backup.yml and by hand on any machine with Docker.
 *
 *   node scripts/db-copy.mjs require [--storage]    stop if a setting is missing (names only)
 *   node scripts/db-copy.mjs run                    dump, restore-check, lock, upload
 *   node scripts/db-copy.mjs check                  fail on a stale, much smaller or overdue copy of either kind
 *   node scripts/db-copy.mjs open <latest|stamp|monthly/YYYY-MM> <folder>
 *                                                   download and unlock a copy (plain data: delete after)
 *
 * Settings come from the environment only, never the command line: R2_ENDPOINT, R2_BUCKET,
 * R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY (R2_REGION optional), BACKUP_PASSPHRASE, PROD_DB_URL.
 * The job log is public, so this prints sizes, counts and pass or fail.
 *
 * "Much smaller" means under 70% of the largest copy of the week before. Such a copy is not kept as the
 * month's copy. If the shrink is real and wanted, do nothing: the check passes, and the month's copy is made,
 * once the bigger copies are over a week older than the newest (about 8 days).
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { COPY_SETTINGS, STORAGE_SETTINGS, SafeError, requireSettings, safeMessage } from "./lib/backupSettings.mjs"

// Imported after the settings check, so `require` needs no installed packages.
async function main([command, ...args]) {
  const env = process.env
  if (command === "require") {
    requireSettings(env, args.includes("--storage") ? STORAGE_SETTINGS : COPY_SETTINGS)
    return console.log("All settings are present.")
  }
  if (command === "run") {
    requireSettings(env, COPY_SETTINGS)
    const { storeFromEnv } = await import("./lib/s3Store.mjs")
    const { runDbCopy } = await import("./lib/dbCopy.mjs")
    const { dumpDatabase } = await import("./lib/dbDump.mjs")
    const { restoreCheck } = await import("./lib/restoreCheck.mjs")
    const workDir = mkdtempSync(join(tmpdir(), "db-copy-"))
    try {
      await runDbCopy({
        store: storeFromEnv(env),
        passphrase: env.BACKUP_PASSPHRASE,
        dump: dumpDatabase({ dbUrl: env.PROD_DB_URL }),
        restoreCheck,
        workDir,
        log: console.log,
      })
    } finally {
      rmSync(workDir, { recursive: true, force: true })
    }
    return console.log("PASS: today's database copy is in storage.")
  }
  if (command === "check") {
    requireSettings(env, STORAGE_SETTINGS)
    const { storeFromEnv } = await import("./lib/s3Store.mjs")
    const { completeDailyCopies, healthProblems } = await import("./lib/backupHealth.mjs")
    const { filesFinishedAt } = await import("./lib/fileCopy.mjs")
    const store = storeFromEnv(env)
    const objects = [...(await store.list("daily/")), ...(await store.list("monthly/"))]
    const copies = completeDailyCopies(objects)
    console.log(`Daily copies: ${copies.length}. Newest: ${copies.at(-1)?.size ?? 0} bytes.`)
    const filesFinished = await filesFinishedAt(store)
    console.log(`Files copy last finished: ${filesFinished?.toISOString() ?? "never"}.`)
    const problems = healthProblems(objects, { filesFinished })
    if (problems.length) throw new SafeError(problems.join("\n"))
    return console.log("PASS: the stored copies are healthy.")
  }
  if (command === "open" && args.length === 2) {
    requireSettings(env, [...STORAGE_SETTINGS, "BACKUP_PASSPHRASE"])
    const { storeFromEnv } = await import("./lib/s3Store.mjs")
    const { openCopy } = await import("./lib/dbCopy.mjs")
    const { dumpFile } = await openCopy({ store: storeFromEnv(env), passphrase: env.BACKUP_PASSPHRASE, which: args[0], folder: args[1] })
    return console.log(`PASS: opened to ${dumpFile}`)
  }
  throw new SafeError("Usage: node scripts/db-copy.mjs <require [--storage] | run | check | open <latest|stamp|monthly/YYYY-MM> <folder>>")
}

main(process.argv.slice(2)).catch((error) => {
  console.error(`FAIL: ${safeMessage(error)}`)
  process.exitCode = 1
})
