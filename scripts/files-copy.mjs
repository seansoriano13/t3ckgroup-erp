#!/usr/bin/env node
/**
 * The daily copy of uploaded files, from Supabase storage and Cloudinary, kept outside Supabase
 * (spec #1829, ticket #1834). Used by .github/workflows/daily-backup.yml and by hand. Only reads the sources.
 *
 *   node scripts/files-copy.mjs run    copy what storage does not hold yet; fail if any file is left out
 *
 * Settings come from the environment only: those of scripts/db-copy.mjs plus PROD_SUPABASE_SERVICE_ROLE_KEY
 * (PROD_SUPABASE_URL optional, else worked out from PROD_DB_URL). A run can be stopped and run again.
 * The job log is public, so this prints counts, sizes and pass or fail: never a file name or a link.
 */
import { FILE_SETTINGS, SafeError, requireSettings, safeMessage } from "./lib/backupSettings.mjs"

async function main([command]) {
  const env = process.env
  if (command !== "run") throw new SafeError("Usage: node scripts/files-copy.mjs run")
  requireSettings(env, FILE_SETTINGS)
  const { storeFromEnv } = await import("./lib/s3Store.mjs")
  const { readSources } = await import("./lib/fileSources.mjs")
  const { createDownloader, projectUrl } = await import("./lib/fileDownload.mjs")
  const { runFileCopy } = await import("./lib/fileCopy.mjs")
  const download = createDownloader({ supabaseUrl: projectUrl(env), serviceKey: env.PROD_SUPABASE_SERVICE_ROLE_KEY })
  await runFileCopy({
    store: storeFromEnv(env),
    passphrase: env.BACKUP_PASSPHRASE,
    files: await readSources(env.PROD_DB_URL),
    download,
    log: console.log,
  })
  console.log("PASS: every uploaded file is in storage.")
}

main(process.argv.slice(2)).catch((error) => {
  console.error(`FAIL: ${safeMessage(error)}`)
  process.exitCode = 1
})
