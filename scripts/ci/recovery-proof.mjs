/**
 * The restore drill with the REAL copy (#1835), for a throwaway GitHub runner only
 * (.github/workflows/recovery-proof.yml). It follows docs/runbooks/restore-from-recovery-copy.md: restores
 * the newest copy into a new local stack, checks it, puts files back, then signs in to the app and opens a
 * record with its files. The log is public: it prints pass or fail, counts, sizes and times, never data.
 * The outside storage is only read.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium } from "@playwright/test"
import { SafeError, safeMessage } from "../lib/backupSettings.mjs"
import { loadCopies, openFile, nameOf, sampleFiles, signatureMatches } from "../lib/fileRestore.mjs"
import { inventory, psql } from "../lib/restore.mjs"
import { storeFromEnv } from "../lib/s3Store.mjs"
import { comparePermissions, referenceRestore, startFreshStack, TARGET_DB_URL } from "./restore-shared.mjs"

const SAMPLE = 40
const APP = "http://localhost:5173"

if (!process.env.GITHUB_ACTIONS) {
  console.error("FAIL: this drill changes the machine's network rules. It runs on a GitHub runner only.")
  process.exit(1)
}

const work = mkdtempSync(join(tmpdir(), "recovery-proof-"))
const failures = []
const times = []

/** A failed step is recorded and the next still runs, unless everything after it depends on it. */
async function step(title, task, { needed = false } = {}) {
  console.log(`\n== ${title}`)
  const started = Date.now()
  let ok = true
  try {
    await task()
  } catch (error) {
    ok = false
    failures.push(title)
    console.log(`FAIL: ${safeMessage(error)}`)
    if (needed) throw new SafeError(`The drill stopped at: ${title}.`)
  } finally {
    const seconds = Math.round((Date.now() - started) / 1000)
    times.push([title, seconds, ok])
    console.log(`${ok ? "Done" : "Failed"} in ${seconds}s.`)
  }
}
const check = (condition, message) => {
  if (!condition) throw new SafeError(message)
}

/** Runs one of the restore commands as a person would, and passes on only its summary lines. */
function command(script, args, env = {}) {
  const result = spawnSync("node", [script, ...args], { env: { ...process.env, ...env }, encoding: "utf8", maxBuffer: 64 << 20 })
  const lines = `${result.stdout}\n${result.stderr}`.split(/\r?\n/)
  let failed = false
  for (const line of lines) {
    failed ||= line.startsWith("FAIL:")
    // What follows a FAIL line names schema objects and counts, never rows.
    if (failed ? line : /^(PASS|Left out|Cron jobs|Row counts|Uploaded|Restoring)/.test(line)) console.log(line.startsWith("PASS: opened") ? "PASS: opened." : line)
  }
  check(result.status === 0, `${script} failed.`)
}

const canReachInternet = (container) =>
  spawnSync("docker", ["exec", container, "bash", "-c", "timeout 8 bash -c 'exec 3<>/dev/tcp/1.1.1.1/443'"], { stdio: "ignore" }).status === 0

const literal = (text) => `'${String(text).replaceAll("'", "''")}'`
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex")

let stack
let app
let browser
let manifest
let dumpFile
let copies
let ownSchemas
const source = { store: storeFromEnv(process.env), passphrase: process.env.BACKUP_PASSPHRASE }

async function main() {
  await step("Start a new, empty local Supabase stack", async () => {
    stack = startFreshStack()
  }, { needed: true })

  await step("Cut the database containers off the internet", async () => {
    const db = "supabase_db_recovery-target"
    check(canReachInternet(db), "The check itself does not work: the container could not reach the internet before the block.")
    const nic = /\bdev (\S+)/.exec(execFileSync("ip", ["route", "show", "default"], { encoding: "utf8" }))?.[1]
    check(nic, "No default network interface.")
    execFileSync("sudo", ["iptables", "-I", "DOCKER-USER", "-o", nic, "-j", "DROP"])
    check(!canReachInternet(db), "The containers can still reach the internet.")
    console.log("PASS: the database containers cannot reach the internet.")
  }, { needed: true })

  await step("Download and unlock the newest database copy", async () => {
    const folder = join(work, "database")
    command("scripts/db-copy.mjs", ["open", "latest", folder])
    dumpFile = join(folder, readdirSync(folder).find((f) => f.endsWith(".dump")))
    manifest = JSON.parse(readFileSync(dumpFile.replace(/\.dump$/, ".manifest.json")))
    const age = (Date.now() - Date.parse(manifest.stamp.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)/, "$1-$2-$3T$4:$5:$6"))) / 3600000
    console.log(`Dump: ${statSync(dumpFile).size} bytes, ${manifest.tables.length} tables, ${manifest.tables.reduce((n, t) => n + t.rows, 0)} rows.`)
    if (Number.isFinite(age)) console.log(`The copy is ${age.toFixed(1)} hours old.`)
  }, { needed: true })

  await step("Restore everything into the new stack", async () => {
    const before = await inventory(TARGET_DB_URL)
    try {
      command("scripts/restore.mjs", ["database", dumpFile], { RESTORE_DB_URL: TARGET_DB_URL })
    } finally {
      const after = await inventory(TARGET_DB_URL)
      ownSchemas = ["public", ...[...after.schemas].filter((s) => !before.schemas.has(s) && !["cron", "net", "vault"].includes(s))]
    }
  })

  await step("No cron job can run, and no web call is waiting", async () => {
    const [active] = await psql(TARGET_DB_URL, "select count(*) from cron.job where active")
    const [queued] = await psql(TARGET_DB_URL, "select count(*) from net.http_request_queue")
    console.log(`Active cron jobs: ${active}. Queued web calls: ${queued}.`)
    check(active === "0", "A restored cron job is switched on.")
  }, { needed: true })

  await step("Second restore as superuser: all rows, owners and permissions, Vault", async () => {
    const reference = await referenceRestore(dumpFile, manifest.tables, ownSchemas)
    console.log(`Tables checked against the manifest: ${manifest.tables.length}. Problems: ${reference.problems.length}.`)
    for (const problem of reference.problems) console.log(problem)
    console.log(`Vault secrets readable with another database's key: ${reference.vault?.opened} of ${reference.vault?.secrets}.`)
    check(reference.fingerprint, "Owners and permissions could not be read from the second restore.")
    const { compared, differences } = await comparePermissions(TARGET_DB_URL, reference.fingerprint, ownSchemas)
    console.log(`Owners, grants, policies and triggers compared: ${compared}. Different: ${differences.length}.`)
    for (const name of differences.slice(0, 40)) console.log(`  differs: ${name}`)
    check(!reference.problems.length && !differences.length, "The restore is not the same as the copy.")
  })

  await step("Restore one table beside the live one", async () => {
    command("scripts/restore.mjs", ["table", dumpFile, "public.employees"], { RESTORE_DB_URL: TARGET_DB_URL })
    const [rows] = await psql(TARGET_DB_URL, "select count(*) from recovery.employees")
    check(Number(rows) === manifest.tables.find((t) => t.name === "public.employees").rows, "The side table's rows differ from the manifest.")
    await psql(TARGET_DB_URL, "drop schema recovery cascade")
  })

  await step("Unlock a sample of files from both sources", async () => {
    copies = await loadCopies(source)
    const listed = Object.entries(copies.index.files)
    for (const from of ["supabase", "cloudinary"]) {
      const all = listed.filter(([, e]) => e.source === from)
      console.log(`${from}: ${all.length} in the index, ${all.filter(([key]) => copies.stored.has(key)).length} stored.`)
      const tally = { opened: 0, bytes: 0, hash: 0, signature: 0, unknown: 0, wrong: 0, failed: 0 }
      for (const file of sampleFiles(copies, from, SAMPLE)) {
        try {
          const { bytes, verified } = await openFile(source, file)
          tally.opened++
          tally.bytes += bytes.length
          if (verified === "hash") tally.hash++
          const matches = signatureMatches(bytes, file.type, nameOf(file))
          tally[matches === null ? "unknown" : matches ? "signature" : "wrong"]++
        } catch {
          tally.failed++
        }
      }
      console.log(`${from}: opened ${tally.opened} (${tally.bytes} bytes), ${tally.hash} match the index's hash, ` +
        `${tally.signature} start as their type, ${tally.wrong} do not, ${tally.unknown} of a type with no signature, ${tally.failed} failed.`)
      check(tally.opened && !tally.failed && tally.hash === tally.opened, `The ${from} sample did not all open and match.`)
      // A file uploaded under a wrong extension is the original's fault, so a few are reported, not failed.
      check(tally.wrong <= tally.opened / 10, `Too many ${from} files do not start as their type.`)
    }
  })

  const target = () => ({
    RESTORE_DB_URL: TARGET_DB_URL,
    RESTORE_SUPABASE_URL: stack.apiUrl,
    RESTORE_SUPABASE_SERVICE_ROLE_KEY: stack.serviceKey,
  })

  await step("Get one file back by its place in the app", async () => {
    const [file] = sampleFiles(copies, "supabase", 1)
    const folder = join(work, "one")
    command("scripts/files-restore.mjs", ["get", `${file.places[0].bucket}/${file.places[0].path}`, folder])
    check(readdirSync(folder).length === 1, "No file was saved.")
  })

  await step("Put every Supabase file back into the restored project", async () => {
    command("scripts/files-restore.mjs", ["put-back"], target())
  })

  await step("Sign in to the app on the restored database and open a record with its files", async () => {
    let at = "choosing the record"
    try {
      const [record] = await psql(TARGET_DB_URL, `select r.id, r.attachments::text from public.bug_reports r
        where r.attachments_purged_at is null and exists (select 1 from jsonb_array_elements(r.attachments) a where a->>'type' like 'image/%')
        order by r.created_at desc limit 1`)
      check(record, "No bug report with a picture in the copy.")
      const [id, json] = record.split("\t")
      const attachments = JSON.parse(json)
      const images = attachments.filter((a) => a.type?.startsWith("image/")).length

      at = "choosing who signs in"
      const [email] = await psql(TARGET_DB_URL, `select u.email from public.employees e join auth.users u on lower(u.email) = lower(e.email)
        where public._employee_has_access(e.id, 'super_admin') order by u.last_sign_in_at desc nulls last limit 1`)
      check(email, "No Super Admin with a sign-in account in the copy.")
      const password = randomBytes(18).toString("base64url")
      await psql(TARGET_DB_URL, `update auth.users set encrypted_password = extensions.crypt(${literal(password)}, extensions.gen_salt('bf')),
        banned_until = null where email = ${literal(email)}; notify pgrst, 'reload schema'`)

      at = "starting the app"
      app = spawn("node_modules/.bin/vite", ["--port", "5173", "--strictPort"], {
        stdio: "ignore",
        // Only local addresses and keys: the app is given nothing of prod's.
        env: { PATH: process.env.PATH, HOME: process.env.HOME, VITE_APP_ENV: "local", VITE_SUPABASE_URL: stack.apiUrl, VITE_SUPABASE_ANON_KEY: stack.anonKey },
      })
      for (let second = 0; ; second++) {
        if (await fetch(APP).then((r) => r.ok, () => false)) break
        check(second < 90, "The app did not start.")
        await new Promise((done) => setTimeout(done, 1000))
      }

      at = "opening the browser"
      browser = await chromium.launch({ args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"] })
      const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } })
      let blocked = 0
      await context.route("**/*", (route) => {
        if (["localhost", "127.0.0.1"].includes(new URL(route.request().url()).hostname)) return route.continue()
        blocked++
        return route.abort()
      })
      const page = await context.newPage()
      page.setDefaultTimeout(120000)

      at = "signing in"
      await page.goto(`${APP}/login`)
      await page.fill("#login-email", email)
      await page.fill("#login-password", password)
      await page.click('button[type="submit"]')
      await page.waitForURL((url) => !url.pathname.startsWith("/login"))
      console.log("PASS: signed in.")

      at = "opening the record"
      await page.goto(`${APP}/bug-reports?record=${encodeURIComponent(id)}`)
      const signed = "/storage/v1/object/sign/bug-reports/"
      await page.waitForFunction(([selector, wanted]) => {
        const shown = [...document.querySelectorAll(selector)]
        return shown.length >= wanted && shown.every((img) => img.complete && img.naturalWidth > 0)
      }, [`img[src*="${signed}"]`, images])
      console.log(`PASS: the record is open and its ${images} picture(s) are shown.`)

      at = "comparing the files the record gives"
      const links = await page.locator(`a[href*="${signed}"]`).evaluateAll((list) => list.map((a) => a.href))
      let same = 0
      for (const href of new Set(links)) {
        const path = decodeURIComponent(new URL(href).pathname.split(signed)[1])
        const served = await (await context.request.get(href)).body()
        const listed = Object.values(copies.index.files).filter((e) => e.places.some((p) => p.bucket === "bug-reports" && p.path === path))
        if (listed.some((e) => e.sha256 === sha(served))) same++
      }
      console.log(`Files on the record: ${attachments.length}. Downloaded through the app and identical to the copy: ${same}. ` +
        `Requests to outside addresses blocked: ${blocked}.`)
      check(same === attachments.length, "Not every file of the record came back identical.")
    } catch (error) {
      // A browser message can quote what is on the screen.
      if (error instanceof SafeError) throw error
      throw new SafeError(`Failed while ${at} (${error.name}). Details are withheld from the public log.`)
    }
  })
}

try {
  await main()
} catch (error) {
  console.log(`FAIL: ${safeMessage(error)}`)
  if (!failures.length) failures.push("the drill")
} finally {
  await step("Delete the scratch database and the downloaded files", async () => {
    await browser?.close()
    app?.kill()
    if (stack) execFileSync("supabase", ["stop", "--no-backup", "--workdir", stack.workdir], { stdio: "ignore" })
    rmSync(work, { recursive: true, force: true })
    const left = execFileSync("docker", ["ps", "-aq", "--filter", "name=recovery-target", "--filter", "name=restore-check"], { encoding: "utf8" }).trim()
    const volumes = execFileSync("docker", ["volume", "ls", "-q", "--filter", "name=recovery-target"], { encoding: "utf8" }).trim()
    check(!left && !volumes, "Something of the scratch database is left.")
    console.log("PASS: nothing of the scratch database or the downloads is left.")
  })
}

console.log("\n== Times")
for (const [title, seconds, ok] of times) console.log(`${ok ? "pass" : "FAIL"}  ${String(seconds).padStart(5)}s  ${title}`)
console.log(`Total: ${times.reduce((n, [, s]) => n + s, 0)}s.`)
console.log(failures.length ? `\nFAIL: ${failures.length} step(s) failed.` : "\nPASS: the recovery copy restores.")
process.exit(failures.length ? 1 : 0)
