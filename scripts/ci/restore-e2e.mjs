/**
 * CI only (.github/workflows/backup-test.yml): a full restore into a new local stack, one table, one file and
 * the files put back, from the made-up copies the two scripts before this left in the stand-in storage.
 */
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AwsClient } from "aws4fetch"
import { openCopy } from "../lib/dbCopy.mjs"
import { compareCounts, psql, restoreDatabase, restoreTable } from "../lib/restore.mjs"
import { storeFromEnv } from "../lib/s3Store.mjs"
import { comparePermissions, referenceRestore, startFreshStack, TARGET_DB_URL } from "./restore-shared.mjs"

const env = {
  ...process.env,
  R2_ENDPOINT: "http://127.0.0.1:9000",
  R2_BUCKET: "restore",
  R2_ACCESS_KEY_ID: "ci-access",
  R2_SECRET_ACCESS_KEY: "ci-secret-not-real",
  BACKUP_PASSPHRASE: "made-up passphrase for ci only",
  PROD_DB_URL: TARGET_DB_URL, // the source stack, before it is replaced by the empty one
}
const work = mkdtempSync(join(tmpdir(), "restore-e2e-"))
const step = (name) => console.log(`\n== ${name}`)
const run = (script, args, overrides = {}) => {
  const result = spawnSync("node", [script, ...args], { env: { ...env, ...overrides }, encoding: "utf8" })
  const output = result.stdout + result.stderr
  process.stdout.write(output)
  return { code: result.status, output }
}

const signer = new AwsClient({ accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY, service: "s3", region: "auto" })
assert.ok((await fetch(await signer.sign(`${env.R2_ENDPOINT}/${env.R2_BUCKET}`, {
  method: "PUT",
  body: "<CreateBucketConfiguration><LocationConstraint>auto</LocationConstraint></CreateBucketConfiguration>",
}))).ok)

step("a copy of the source as it is now")
await psql(TARGET_DB_URL, `revoke all on public.recovery_canary from anon;
  create function public.recovery_on_ddl() returns event_trigger language plpgsql as 'begin end';
  create event trigger recovery_on_ddl on ddl_command_end execute function public.recovery_on_ddl();
  update storage.objects set owner_id = 'made-up-owner' where bucket_id = 'recovery-ci'`)
assert.equal(run("scripts/db-copy.mjs", ["run"]).code, 0)
const { dumpFile, manifest } = await openCopy({ store: storeFromEnv(env), passphrase: env.BACKUP_PASSPHRASE, which: "latest", folder: join(work, "opened") })

step("replace the source with a new, empty stack")
execFileSync("supabase", ["stop", "--no-backup"], { stdio: "ignore" })
const stack = startFreshStack()

step("refusals")
const refused = run("scripts/restore.mjs", ["database", dumpFile], { RESTORE_DB_URL: "postgresql://postgres.abcdefgh:x@db.invalid:5432/postgres" })
assert.equal(refused.code, 1)
assert.match(refused.output, /Refused: the target is not on this computer/)
const prod = run("scripts/restore.mjs", ["database", dumpFile, "--into-project", "epqmberwewztzbrkhhss"],
  { RESTORE_DB_URL: "postgresql://postgres.epqmberwewztzbrkhhss:x@db.invalid:5432/postgres" })
assert.match(prod.output, /the target is PROD/)

step("restore everything")
const result = await restoreDatabase(dumpFile, TARGET_DB_URL, { log: console.log, debug: (text) => console.log(text.slice(0, 6000)) })
console.log(result.errors, [...result.leftOut], result.cronJobs)
assert.deepEqual(result.problems, [])
const counts = await compareCounts(TARGET_DB_URL, manifest.tables)
assert.deepEqual(counts.mismatches, [])
assert.ok(counts.compared > 150)
assert.ok(result.cronJobs >= 1)
assert.deepEqual(await psql(TARGET_DB_URL, "select count(*) from cron.job where active"), ["0"])

step("owners and permissions are the source's")
const reference = await referenceRestore(dumpFile, manifest.tables, result.ownSchemas)
assert.deepEqual(reference.problems, [])
const permissions = await comparePermissions(TARGET_DB_URL, reference.fingerprint, result.ownSchemas)
console.log(`${permissions.compared} compared.`, permissions.differences)
assert.deepEqual(permissions.differences, [])
assert.ok(permissions.compared > 500)
console.log(`Vault secrets readable where another key is used: ${reference.vault.opened} of ${reference.vault.secrets}.`)

assert.deepEqual(await psql(TARGET_DB_URL, "select count(*) from pg_event_trigger where evtname = 'recovery_on_ddl'"), ["1"])

step("a used database is refused")
assert.match(run("scripts/restore.mjs", ["database", dumpFile], { RESTORE_DB_URL: TARGET_DB_URL }).output, /already has tables/)

step("one table, beside the live one")
await psql(TARGET_DB_URL, "delete from public.recovery_canary where id <= 10")
assert.equal(await restoreTable(dumpFile, "public.recovery_canary", TARGET_DB_URL), 500)
assert.deepEqual(await psql(TARGET_DB_URL, "select count(*) from public.recovery_canary"), ["490"])
await assert.rejects(restoreTable(dumpFile, "public.recovery_canary", TARGET_DB_URL), /still there from an earlier restore/)

step("files put back, then again")
const target = {
  RESTORE_DB_URL: TARGET_DB_URL,
  RESTORE_SUPABASE_URL: stack.apiUrl,
  RESTORE_SUPABASE_SERVICE_ROLE_KEY: stack.serviceKey,
  R2_BUCKET: "uploads",
}
for (let time = 0; time < 2; time++) {
  const put = run("scripts/files-restore.mjs", ["put-back"], target)
  assert.equal(put.code, 0)
  assert.match(put.output, /Uploaded 2 of 2 files/)
}
assert.deepEqual(await psql(TARGET_DB_URL, "select distinct owner_id from storage.objects where bucket_id = 'recovery-ci'"), ["made-up-owner"])
const name = "made-up-secret-file-name one.txt"
const download = await fetch(`${stack.apiUrl}/storage/v1/object/authenticated/recovery-ci/${encodeURIComponent(name)}`,
  { headers: { apikey: stack.serviceKey, authorization: `Bearer ${stack.serviceKey}` } })
assert.equal(await download.text(), "first made-up file, replaced")

step("one file, and a sample")
const one = join(work, "one")
assert.equal(run("scripts/files-restore.mjs", ["get", `recovery-ci/${name}`, one], target).code, 0)
assert.equal(readFileSync(join(one, readdirSync(one)[0]), "utf8"), "first made-up file, replaced")
const row = join(work, "row")
assert.equal(run("scripts/files-restore.mjs", ["get", "recovery_links.many", "1", row], target).code, 0)
assert.equal(readdirSync(row).length, 1)
assert.equal(run("scripts/files-restore.mjs", ["sample", "3", join(work, "sample")], target).code, 0)
const linked = join(work, "linked")
assert.equal(run("scripts/files-restore.mjs", ["get", "https://res.cloudinary.com/made-up/image/upload/v1/made-up-secret-file-name-c.jpg", linked], target).code, 0)
assert.equal(readdirSync(linked).length, 1)
const exported = join(work, "exported")
const all = run("scripts/files-restore.mjs", ["export-cloudinary", exported], target)
assert.equal(all.code, 0)
const written = readdirSync(exported, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
assert.match(all.output, new RegExp(`PASS: ${written.length} Cloudinary`))
assert.ok(written.length >= 3)

console.log("\nAll restore cases passed.")
