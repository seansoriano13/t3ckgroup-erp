/**
 * CI only (.github/workflows/backup-test.yml): the real file copy against the local Supabase stack (its
 * database and storage API), a local S3 server, and made-up Cloudinary files. Run after db-copy-e2e.mjs.
 */
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AwsClient } from "aws4fetch"
import pg from "pg"
import { unlockBytes } from "../lib/backupLock.mjs"
import { INDEX_KEY } from "../lib/fileCopy.mjs"
import { storeFromEnv } from "../lib/s3Store.mjs"

const stack = JSON.parse(execFileSync("supabase", ["status", "-o", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }))
const work = mkdtempSync(join(tmpdir(), "file-copy-e2e-"))
const FAKE_LOG = join(work, "cloudinary.log")
const env = {
  ...process.env,
  R2_ENDPOINT: "http://127.0.0.1:9000",
  R2_BUCKET: "uploads",
  R2_ACCESS_KEY_ID: "ci-access",
  R2_SECRET_ACCESS_KEY: "ci-secret-not-real",
  BACKUP_PASSPHRASE: "made-up passphrase for ci only",
  PROD_DB_URL: "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
  PROD_SUPABASE_URL: stack.API_URL,
  PROD_SUPABASE_SERVICE_ROLE_KEY: stack.SERVICE_ROLE_KEY,
  FAKE_LOG,
}
const store = storeFromEnv(env)
const CANARY = "made-up-secret-file-name"
const BASE = "https://res.cloudinary.com/made-up"
const step = (name) => console.log(`\n== ${name}`)

function cli(overrides = {}) {
  rmSync(FAKE_LOG, { force: true })
  const result = spawnSync("node", ["--import", "./scripts/ci/fake-cloudinary.mjs", "scripts/files-copy.mjs", "run"],
    { env: { ...env, ...overrides }, encoding: "utf8" })
  const output = result.stdout + result.stderr
  process.stdout.write(output)
  assert.doesNotMatch(output, new RegExp(`${CANARY}|res\\.cloudinary\\.com`), "the log must hold no name or link")
  const downloads = existsSync(FAKE_LOG) ? readFileSync(FAKE_LOG, "utf8").trim().split("\n") : []
  return { code: result.status, signal: result.signal, output, downloads }
}

const signer = new AwsClient({ accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY, service: "s3", region: "auto" })
const made = await fetch(await signer.sign(`${env.R2_ENDPOINT}/${env.R2_BUCKET}`, {
  method: "PUT",
  body: "<CreateBucketConfiguration><LocationConstraint>auto</LocationConstraint></CreateBucketConfiguration>",
}))
assert.ok(made.ok, `could not create the bucket: ${made.status}`)

const api = (method, path, body, headers = {}) =>
  fetch(`${env.PROD_SUPABASE_URL}/storage/v1/${path}`, {
    method,
    body,
    headers: { apikey: env.PROD_SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.PROD_SUPABASE_SERVICE_ROLE_KEY}`, ...headers },
  })
const upload = async (name, text) => {
  const response = await api("POST", `object/recovery-ci/${encodeURIComponent(name)}`, text, { "content-type": "text/plain", "x-upsert": "true" })
  assert.ok(response.ok, `upload failed: ${response.status}`)
}

step("made-up files in both sources")
assert.ok((await api("POST", "bucket", JSON.stringify({ id: "recovery-ci", name: "recovery-ci", public: false }), { "content-type": "application/json" })).ok)
await upload(`${CANARY} one.txt`, "first made-up file")
await upload(`${CANARY} two.txt`, "second made-up file")
const db = new pg.Client({ connectionString: env.PROD_DB_URL })
await db.connect()
await db.query(`create table public.recovery_links (id int primary key, one text, many text[], doc jsonb)`)
await db.query("insert into public.recovery_links values (1, $1, $2, $3)", [
  `see ${BASE}/raw/upload/v1/${CANARY}-a.pdf.`,
  [`${BASE}/image/upload/v1/${CANARY}-b.jpg`, `${BASE}/image/upload/c_limit,w_40/v1/${CANARY}-b.jpg`],
  { files: [{ url: `${BASE}/image/upload/v1/${CANARY}-c.jpg` }] },
])

const openIndex = async () => JSON.parse(unlockBytes(await store.get(INDEX_KEY), env.BACKUP_PASSPHRASE))
const placedAt = (index, test) => Object.entries(index.files).filter(([, e]) => e.places.some(test))
const ours = (e) => e.bucket === "recovery-ci" || e.table === "recovery_links"
async function checkCopies() {
  const index = await openIndex()
  const copies = placedAt(index, ours)
  for (const [key, entry] of copies) {
    const plain = unlockBytes(await store.get(key), env.BACKUP_PASSPHRASE)
    assert.ok(plain.length > 0 && (entry.size === null || entry.size === plain.length))
  }
  return copies.length
}

step("an interrupted run")
const cut = cli({ FAKE_KILL_AFTER: "1" })
assert.equal(cut.signal, "SIGKILL")
assert.equal(placedAt(await openIndex(), ours).length, 5, "the index is complete before copying")

step("the next run finishes the first copy")
const first = cli()
assert.equal(first.code, 0)
assert.equal(await checkCopies(), 5)
const afterFirst = (await store.list("files/")).length
const [, twice] = placedAt(await openIndex(), (p) => p.link?.includes(`${CANARY}-b`))[0] ?? []
assert.equal(twice, undefined)
assert.equal(placedAt(await openIndex(), (p) => p.link?.includes(`${CANARY}-b`))[0][1].places.length, 2)

step("nothing new: nothing is downloaded")
const again = cli()
assert.equal(again.code, 0)
assert.deepEqual(again.downloads, [])
assert.match(again.output, /To copy: 0\./)

step("only the new file is copied; a deleted one stays; a replaced one is copied again")
await upload(`${CANARY} three.txt`, "third made-up file")
await upload(`${CANARY} one.txt`, "first made-up file, replaced")
assert.ok((await api("DELETE", `object/recovery-ci/${encodeURIComponent(`${CANARY} two.txt`)}`)).ok)
const changed = cli()
assert.equal(changed.code, 0)
assert.match(changed.output, /To copy: 2\./)
assert.equal((await store.list("files/")).length, afterFirst + 2)
assert.equal(await checkCopies(), 7)

step("a file that cannot be downloaded fails the job after the rest are copied")
await db.query("insert into public.recovery_links (id, one) values (2, $1), (3, $2)", [
  `${BASE}/raw/upload/v1/${CANARY}-missing.pdf`,
  `${BASE}/raw/upload/v1/${CANARY}-d.pdf`,
])
await db.end()
const dead = cli()
assert.equal(dead.code, 1)
assert.match(dead.output, /1 file\(s\) could not be copied[\s\S]*1 from cloudinary, HTTP 404/)
assert.equal((await store.list("files/")).length, afterFirst + 3)

step("a wrong password changes nothing")
const before = await store.get(INDEX_KEY)
const wrong = cli({ BACKUP_PASSPHRASE: "another made-up passphrase" })
assert.equal(wrong.code, 1)
assert.match(wrong.output, /Nothing was changed/)
assert.deepEqual(await store.get(INDEX_KEY), before)

step("a missing service key stops before anything is read")
assert.match(cli({ PROD_SUPABASE_SERVICE_ROLE_KEY: "" }).output, /Missing settings: PROD_SUPABASE_SERVICE_ROLE_KEY/)

console.log("\nAll file copy cases passed.")
