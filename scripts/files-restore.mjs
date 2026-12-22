#!/usr/bin/env node
/**
 * Gets uploaded files back from the recovery copy (spec #1829, ticket #1835). Steps:
 * docs/runbooks/restore-from-recovery-copy.md. Only reads the outside storage.
 *
 *   node scripts/files-restore.mjs get <bucket>/<path> <folder>      one file of Supabase storage
 *   node scripts/files-restore.mjs get <cloudinary link> <folder>    one Cloudinary file, by its link
 *   node scripts/files-restore.mjs get <table>.<column> <row id> <folder>   the files a row links to
 *   node scripts/files-restore.mjs sample <number> <folder>          that many from each source
 *   node scripts/files-restore.mjs export-cloudinary <folder>        every Cloudinary file, under its own path
 *   node scripts/files-restore.mjs put-back                          Supabase files into a restored project
 *
 * Settings from the environment: R2_*, BACKUP_PASSPHRASE; for put-back also RESTORE_DB_URL,
 * RESTORE_SUPABASE_URL and RESTORE_SUPABASE_SERVICE_ROLE_KEY. A remote target is refused unless named with
 * `--into-project <ref>` (prod also `--this-is-prod`). Fetched files are real data: delete them after use.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { parseArgs } from "node:util"
import { STORAGE_SETTINGS, SafeError, requireSettings, safeMessage } from "./lib/backupSettings.mjs"
import { assertSafeTarget } from "./lib/restorePlan.mjs"
import { safeName, sampleCount } from "./lib/fileRestore.mjs"

const SETTINGS = [...STORAGE_SETTINGS, "BACKUP_PASSPHRASE"]
const TARGET = ["RESTORE_DB_URL", "RESTORE_SUPABASE_URL", "RESTORE_SUPABASE_SERVICE_ROLE_KEY"]

async function main(argv) {
  const env = process.env
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { "into-project": { type: "string" }, "this-is-prod": { type: "boolean" } },
  })
  const [command, ...args] = positionals
  const known = { get: [2, 3], sample: [2], "export-cloudinary": [1], "put-back": [0] }
  if (!known[command]?.includes(args.length)) {
    throw new SafeError("Usage: node scripts/files-restore.mjs <get <place> <folder> | sample <n> <folder> | export-cloudinary <folder> | put-back>")
  }
  if (command === "sample") sampleCount(args[0])
  requireSettings(env, command === "put-back" ? [...SETTINGS, ...TARGET] : SETTINGS)
  if (command === "put-back") {
    for (const url of [env.RESTORE_DB_URL, env.RESTORE_SUPABASE_URL]) {
      assertSafeTarget(url, { intoProject: values["into-project"], thisIsProd: values["this-is-prod"] })
    }
  }

  const { storeFromEnv } = await import("./lib/s3Store.mjs")
  const restore = await import("./lib/fileRestore.mjs")
  const source = { store: storeFromEnv(env), passphrase: env.BACKUP_PASSPHRASE }
  const copies = await restore.loadCopies(source)
  const save = async (file, path) => {
    const { bytes } = await restore.openFile(source, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, bytes)
    return bytes.length
  }

  if (command === "get") {
    const [place, second, third] = args
    const folder = third ?? second
    const slash = place.indexOf("/")
    const query = third
      ? { table: place.split(".")[0], column: place.split(".")[1], row: second }
      : place.startsWith("http")
        ? { link: place }
        : { bucket: place.slice(0, slash), path: place.slice(slash + 1) }
    let found = restore.findFiles(copies, query)
    if (!found.length) throw new SafeError("No stored copy is listed for that place.")
    // A replaced file has one copy per version: the newest, unless the place holds several files.
    if (!third) found = found.slice(0, 1)
    for (const [i, file] of found.entries()) await save(file, join(folder, `${i + 1}-${safeName(restore.nameOf(file))}`))
    return console.log(`PASS: ${found.length} file(s) saved to the folder.`)
  }
  if (command === "sample") {
    const [count, folder] = args
    for (const from of ["supabase", "cloudinary"]) {
      const files = restore.sampleFiles(copies, from, sampleCount(count))
      let bytes = 0
      for (const [i, file] of files.entries()) bytes += await save(file, join(folder, from, `${i + 1}-${safeName(restore.nameOf(file))}`))
      console.log(`PASS: ${files.length} ${from} file(s) opened and saved, ${bytes} bytes.`)
    }
    return
  }
  if (command === "export-cloudinary") {
    const all = restore.sampleFiles(copies, "cloudinary", Infinity, () => 0)
    for (const file of all) {
      const parts = new URL(file.places[0].link).pathname.split("/").filter(Boolean).map((p) => safeName(p))
      await save(file, join(args[0], ...parts.filter((p) => p !== "." && p !== "..")))
    }
    return console.log(`PASS: ${all.length} Cloudinary file(s) saved.`)
  }

  const { psql } = await import("./lib/restore.mjs")
  const { createUploader } = await import("./lib/fileRestore.mjs")
  // Uploading rewrites a row's owner, so it is put as it was afterwards.
  await psql(env.RESTORE_DB_URL, `create schema if not exists recovery; revoke all on schema recovery from public, anon, authenticated;
    create table if not exists recovery.object_owners as select id, owner, owner_id from storage.objects`)
  const objects = (await psql(env.RESTORE_DB_URL, `select json_build_object('bucket', bucket_id, 'path', name, 'size', metadata->>'size',
    'type', metadata->>'mimetype', 'etag', metadata->>'eTag', 'updated', updated_at::text) from storage.objects`)).map((line) => JSON.parse(line))
  let done
  try {
    done = await restore.putBack({
      ...source,
      copies,
      objects,
      upload: createUploader({ supabaseUrl: env.RESTORE_SUPABASE_URL, serviceKey: env.RESTORE_SUPABASE_SERVICE_ROLE_KEY }),
    })
  } finally {
    // Also after a failed upload, so files already put back are not left owned by nobody.
    await psql(env.RESTORE_DB_URL, `update storage.objects o set owner = w.owner, owner_id = w.owner_id from recovery.object_owners w where w.id = o.id;
      drop table recovery.object_owners`)
  }
  console.log(`Uploaded ${done.files} of ${objects.length} files, ${done.bytes} bytes.`)
  if (done.missing) throw new SafeError(`${done.missing} file(s) the database lists have no stored copy.`)
  return console.log("PASS: the files are back.")
}

main(process.argv.slice(2)).catch((error) => {
  console.error(`FAIL: ${safeMessage(error)}`)
  process.exitCode = 1
})
