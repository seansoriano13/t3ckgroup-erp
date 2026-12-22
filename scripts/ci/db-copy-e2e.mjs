/**
 * CI only (.github/workflows/backup-test.yml): the real copy flow and its failure cases against the
 * local Supabase stack and a local S3 server. Everything here is made up, so error messages may be printed.
 */
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AwsClient } from "aws4fetch"
import pg from "pg"
import { copyKeys, manilaMonth, stampFor } from "../lib/backupHealth.mjs"
import { sha256 } from "../lib/backupLock.mjs"
import { openCopy } from "../lib/dbCopy.mjs"
import { dumpDatabase } from "../lib/dbDump.mjs"
import { FINISHED_KEY } from "../lib/fileCopy.mjs"
import { restoreCheck } from "../lib/restoreCheck.mjs"
import { storeFromEnv } from "../lib/s3Store.mjs"

const CANARY = "made-up-canary-record-text"
const env = {
  ...process.env,
  R2_ENDPOINT: "http://127.0.0.1:9000",
  R2_BUCKET: "recovery",
  R2_ACCESS_KEY_ID: "ci-access",
  R2_SECRET_ACCESS_KEY: "ci-secret-not-real",
  BACKUP_PASSPHRASE: "made-up passphrase for ci only",
  PROD_DB_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
}
const work = mkdtempSync(join(tmpdir(), "db-copy-e2e-"))
const store = storeFromEnv(env)
const inBucket = (R2_BUCKET) => storeFromEnv({ ...env, R2_BUCKET })

const step = (name) => console.log(`\n== ${name}`)
function cli(args, overrides = {}) {
  const result = spawnSync("node", ["scripts/db-copy.mjs", ...args], { env: { ...env, ...overrides }, encoding: "utf8" })
  const output = result.stdout + result.stderr
  process.stdout.write(output)
  return { code: result.status, output }
}

async function makeBucket(name) {
  const signer = new AwsClient({ accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY, service: "s3", region: "auto" })
  const response = await fetch(await signer.sign(`${env.R2_ENDPOINT}/${name}`, {
    method: "PUT",
    body: "<CreateBucketConfiguration><LocationConstraint>auto</LocationConstraint></CreateBucketConfiguration>",
  }))
  assert.ok(response.ok, `could not create bucket ${name}: ${response.status} ${response.ok ? "" : await response.text()}`)
}

for (const bucket of ["recovery", "stale", "shrunk", "small"]) await makeBucket(bucket)

step("made-up rows, including a sign-in account, a cron job and a Vault secret")
const db = new pg.Client({ connectionString: env.PROD_DB_URL })
await db.connect()
await db.query(`
  create table public.recovery_canary (id int primary key, note text);
  insert into public.recovery_canary select g, '${CANARY} ' || g from generate_series(1, 500) g;
  insert into auth.users (id, email) select gen_random_uuid(), 'made-up-' || g || '@example.test' from generate_series(1, 3) g;
  create extension if not exists pg_cron with schema extensions;
  select cron.schedule('made-up-job', '0 0 * * *', 'select 1');
  select vault.create_secret('made-up-secret-value', 'made_up_secret');
`)
await db.end()

step("a missing secret stops before the dump")
for (const name of ["BACKUP_PASSPHRASE", "R2_SECRET_ACCESS_KEY"]) {
  const missing = cli(["run"], { [name]: "" })
  assert.equal(missing.code, 1)
  assert.match(missing.output, new RegExp(`Missing settings: ${name}`))
  assert.doesNotMatch(missing.output, /Dump made/)
}
assert.deepEqual(await store.list(), [])

step("empty storage is unhealthy")
assert.equal(cli(["check"]).code, 1)

step("the copy")
const first = cli(["run"])
if (first.code !== 0) {
  const file = join(work, "diagnose.dump")
  const { tables } = await dumpDatabase({ dbUrl: env.PROD_DB_URL })(file)
  console.log(await restoreCheck(file, tables))
}
assert.equal(first.code, 0)
assert.doesNotMatch(first.output, new RegExp(`${CANARY}|example\\.test|made-up-secret`))
const afterFirst = await store.list()
assert.equal(afterFirst.filter((o) => o.key.startsWith("daily/")).length, 2)
assert.equal(afterFirst.filter((o) => o.key.startsWith("monthly/")).length, 2)

step("the stored file is locked, and openssl gives back the same dump")
const dumpKey = afterFirst.find((o) => /^daily\/.*\.dump\.enc$/.test(o.key)).key
const locked = await store.get(dumpKey)
assert.equal(locked.subarray(0, 8).toString(), "Salted__")
assert.ok(!locked.includes(CANARY))
writeFileSync(join(work, "copy.enc"), locked)
execFileSync("openssl", ["enc", "-d", "-aes-256-cbc", "-pbkdf2", "-iter", "600000", "-pass", "env:BACKUP_PASSPHRASE",
  "-in", join(work, "copy.enc"), "-out", join(work, "copy.dump")], { env })
const { dumpFile, manifest } = await openCopy({ store, passphrase: env.BACKUP_PASSPHRASE, which: "latest", folder: join(work, "opened") })
assert.equal(sha256(readFileSync(join(work, "copy.dump"))), manifest.sha256)

step("sign-in accounts, cron jobs and Vault secrets are in the copy")
const rows = new Map(manifest.tables.map((t) => [t.name, t.rows]))
assert.equal(rows.get("public.recovery_canary"), 500)
assert.ok(rows.get("auth.users") >= 3)
assert.ok(rows.get("cron.job") >= 1)
assert.ok(rows.get("vault.secrets") >= 1)

step("wrong password")
const wrong = cli(["open", "latest", join(work, "wrong")], { BACKUP_PASSPHRASE: "another made-up passphrase" })
assert.equal(wrong.code, 1)
assert.match(wrong.output, /wrong password or damaged/)

step("failed restore: a cut-off dump")
writeFileSync(join(work, "cut.dump"), readFileSync(dumpFile).subarray(0, Math.floor(manifest.bytes / 2)))
const cut = await restoreCheck(join(work, "cut.dump"), manifest.tables)
assert.ok(cut.problems.length > 0)

step("row count mismatch")
const altered = manifest.tables.map((t) => (t.name === "public.recovery_canary" ? { ...t, rows: 501 } : t))
const mismatch = await restoreCheck(dumpFile, altered)
assert.deepEqual(mismatch.problems, ["public.recovery_canary: row count differs (501 dumped, 500 restored)"])

step("a second run keeps the month's first copy")
await new Promise((done) => setTimeout(done, 1500))
assert.equal(cli(["run"]).code, 0)
const afterSecond = await store.list("", { pageSize: 1 }) // every page
assert.equal(afterSecond.length, 6)
const monthly = (list) => list.filter((o) => o.key.startsWith("monthly/")).map((o) => [o.key, o.lastModified.getTime()])
assert.deepEqual(monthly(afterSecond), monthly(afterFirst))

step("a monthly copy opens by its month")
const month = manilaMonth(new Date())
assert.equal(cli(["open", `monthly/${month}`, join(work, "month")]).code, 0)
assert.equal(sha256(readFileSync(join(work, "month", `${month}.dump`))),
  JSON.parse(readFileSync(join(work, "month", `${month}.manifest.json`))).sha256)

step("the check also wants a finished files copy")
const unfinished = cli(["check"])
assert.equal(unfinished.code, 1)
assert.match(unfinished.output, /No run of the files copy has finished/)
const finished = (hours) => Buffer.from(JSON.stringify({ finishedAt: new Date(Date.now() - hours * 3600 * 1000).toISOString() }))
await store.put(FINISHED_KEY, finished(40))
assert.match(cli(["check"]).output, /last finished successfully 40 hours ago/)

step("healthy storage passes")
await store.put(FINISHED_KEY, finished(1))
assert.equal(cli(["check"]).code, 0)

async function fakeCopy(bucket, date, size) {
  const keys = copyKeys("daily", stampFor(date))
  await inBucket(bucket).put(keys.dump, Buffer.alloc(size))
  await inBucket(bucket).put(keys.manifest, Buffer.alloc(16))
}

step("stale newest copy")
await fakeCopy("stale", new Date(Date.now() - 40 * 3600 * 1000), 1000)
const stale = cli(["check"], { R2_BUCKET: "stale" })
assert.equal(stale.code, 1)
assert.match(stale.output, /hours old/)

step("a second much smaller copy in a row still fails, and so does a month without its copy")
await fakeCopy("shrunk", new Date(Date.now() - 48 * 3600 * 1000), 1000)
await fakeCopy("shrunk", new Date(Date.now() - 24 * 3600 * 1000), 100)
await fakeCopy("shrunk", new Date(), 100)
const shrunk = cli(["check"], { R2_BUCKET: "shrunk" })
assert.equal(shrunk.code, 1)
assert.match(shrunk.output, /much smaller/)
assert.match(shrunk.output, /no complete monthly copy/)

step("a much smaller copy does not become the month's copy")
const whole = (await store.get(dumpKey)).length
await fakeCopy("small", new Date(Date.now() - 24 * 3600 * 1000), whole * 3)
const small = cli(["run"], { R2_BUCKET: "small" })
assert.equal(small.code, 0)
assert.match(small.output, /not kept as the month's copy/)
assert.deepEqual(await inBucket("small").list("monthly/"), [])

console.log("\nAll recovery copy cases passed.")
