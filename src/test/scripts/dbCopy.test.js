// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it, vi } from "vitest"
import { healthProblems, manilaMonth, stampFor, copyKeys } from "../../../scripts/lib/backupHealth.mjs"
import { lockBytes, unlockBytes } from "../../../scripts/lib/backupLock.mjs"
import { COPY_SETTINGS, SafeError, requireSettings, safeMessage } from "../../../scripts/lib/backupSettings.mjs"
import { openCopy, runDbCopy } from "../../../scripts/lib/dbCopy.mjs"
import { countMismatches, parseRestoreErrors, unexpectedErrors } from "../../../scripts/lib/restoreCheck.mjs"
import { createS3Store } from "../../../scripts/lib/s3Store.mjs"

const PASS = "made-up passphrase for tests"
const folder = mkdtempSync(join(tmpdir(), "db-copy-test-"))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

const NOW = new Date("2027-01-31T18:17:00Z")
const hoursAgo = (hours) => new Date(NOW.getTime() - hours * 3600 * 1000)
const stored = (key, size = 1000, lastModified = NOW) => ({ key, size, lastModified })
const daily = (hours, size = 1000) => {
  const keys = copyKeys("daily", stampFor(hoursAgo(hours)))
  return [stored(keys.dump, size, hoursAgo(hours)), stored(keys.manifest, 100, hoursAgo(hours))]
}

function memoryStore() {
  const objects = new Map()
  return {
    objects,
    put: vi.fn(async (key, body) => void objects.set(key, Buffer.from(body))),
    get: async (key) => objects.get(key),
    list: async (prefix = "") => [...objects].filter(([k]) => k.startsWith(prefix)).map(([key, b]) => stored(key, b.length)),
  }
}

const tables = [{ name: "public.a", condition: "", rows: 2 }]
const copy = (store, overrides = {}) =>
  runDbCopy({
    store,
    passphrase: PASS,
    dump: async (file) => {
      writeFileSync(file, "made-up dump")
      return { tables }
    },
    restoreCheck: async () => ({ problems: [] }),
    workDir: folder,
    now: NOW,
    ...overrides,
  })

describe("missing settings", () => {
  const all = Object.fromEntries(COPY_SETTINGS.map((name) => [name, "x".repeat(24)]))

  it("names what is missing and never a value", () => {
    expect(() => requireSettings({ ...all, BACKUP_PASSPHRASE: "", R2_BUCKET: undefined }, COPY_SETTINGS))
      .toThrow("Missing settings: R2_BUCKET, BACKUP_PASSPHRASE. Nothing was read or dumped.")
    expect(() => requireSettings({ ...all, BACKUP_PASSPHRASE: "short" }, COPY_SETTINGS)).toThrow("20 characters")
    expect(() => requireSettings(all, COPY_SETTINGS)).not.toThrow()
  })

  it("stops the command before it reaches the database or Docker", () => {
    const env = { ...process.env, ...all, PROD_DB_URL: "" }
    const result = spawnSync(process.execPath, ["scripts/db-copy.mjs", "run"], { env, encoding: "utf8" })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("Missing settings: PROD_DB_URL")
    expect(result.stdout).toBe("")
  })

  it("keeps unexpected error text out of the log", () => {
    expect(safeMessage(Object.assign(new Error("row: Juan"), { code: "23505" }))).not.toContain("Juan")
    expect(safeMessage(new SafeError("Storage upload failed (HTTP 403)."))).toContain("403")
  })
})

describe("locking", () => {
  const hasOpenssl = spawnSync("openssl", ["version"]).status === 0

  it("opens with the right password only", () => {
    const locked = lockBytes(Buffer.from("made-up dump"), PASS)
    expect(locked.includes("made-up dump")).toBe(false)
    expect(unlockBytes(locked, PASS).toString()).toBe("made-up dump")
    expect(() => unlockBytes(Buffer.from("not a locked file at all, sorry"), PASS)).toThrow("wrong password or damaged")
  })

  it.skipIf(!hasOpenssl)("works both ways with openssl", () => {
    const env = { ...process.env, P: PASS }
    const args = ["enc", "-aes-256-cbc", "-pbkdf2", "-iter", "600000", "-pass", "env:P"]
    writeFileSync(join(folder, "ours.enc"), lockBytes(Buffer.from("made-up dump"), PASS))
    expect(execFileSync("openssl", [...args, "-d", "-in", join(folder, "ours.enc")], { env }).toString()).toBe("made-up dump")
    writeFileSync(join(folder, "plain"), "made-up dump")
    const theirs = execFileSync("openssl", [...args, "-salt", "-in", join(folder, "plain")], { env })
    expect(unlockBytes(theirs, PASS).toString()).toBe("made-up dump")
  })
})

describe("storage health", () => {
  it("passes a fresh copy of about the same size", () => {
    expect(healthProblems([...daily(25), ...daily(1, 900)], NOW)).toEqual([])
  })

  it("fails a stale newest copy, ignoring one that never finished", () => {
    const unfinished = stored(copyKeys("daily", stampFor(hoursAgo(1))).dump)
    expect(healthProblems([...daily(34), unfinished], NOW)).toEqual(["The newest daily copy is 34 hours old."])
    expect(healthProblems([], NOW)).toEqual(["There is no complete daily copy in storage."])
  })

  it("fails a much smaller newest copy", () => {
    expect(healthProblems([...daily(25, 1000), ...daily(1, 600)], NOW)[0]).toContain("much smaller")
  })

  it("notices copies the lifecycle rule should have removed", () => {
    const old = (key, days) => stored(key, 1, hoursAgo(days * 24))
    const problems = healthProblems([...daily(1), old("daily/x", 33), old("monthly/y", 360), old("monthly/z", 370)], NOW)
    expect(problems).toHaveLength(2)
    expect(problems[0]).toContain("1 object(s) under daily/")
    expect(problems[1]).toContain("1 object(s) under monthly/")
  })

  it("names the month as Manila sees it", () => {
    expect(manilaMonth(NOW)).toBe("2027-02")
  })
})

// Each lock derives its key 600,000 times over, so these take seconds.
describe("the copy", { timeout: 60000 }, () => {
  it("uploads a daily and the month's first copy, then only dailies", async () => {
    const store = memoryStore()
    await copy(store)
    await copy(store, { now: new Date(NOW.getTime() + 86400000) })
    expect([...store.objects.keys()].sort()).toEqual([
      "daily/20270131T181700Z.dump.enc",
      "daily/20270131T181700Z.manifest.enc",
      "daily/20270201T181700Z.dump.enc",
      "daily/20270201T181700Z.manifest.enc",
      "monthly/2027-02.dump.enc",
      "monthly/2027-02.manifest.enc",
    ])
    const opened = await openCopy({ store, passphrase: PASS, which: "latest", folder: join(folder, "out") })
    expect(readFileSync(opened.dumpFile, "utf8")).toBe("made-up dump")
    await expect(openCopy({ store, passphrase: "a wrong made-up passphrase", which: "latest", folder }))
      .rejects.toThrow("wrong password or damaged")
  })

  it("uploads nothing when the restore check fails", async () => {
    const store = memoryStore()
    const restoreCheck = async () => ({ problems: ["public.a: row count differs (2 dumped, 1 restored)"] })
    await expect(copy(store, { restoreCheck })).rejects.toThrow("nothing was uploaded")
    expect(store.put).not.toHaveBeenCalled()
  })

  it("fails when the stored file does not open back to the dump", async () => {
    const store = memoryStore()
    store.get = async () => lockBytes(Buffer.from("something else"), PASS)
    await expect(copy(store)).rejects.toThrow("does not open back")
    expect([...store.objects.keys()].some((k) => k.includes("manifest"))).toBe(false)
  })
})

describe("restore check rules", () => {
  const stderr = [
    "pg_restore: while PROCESSING TOC:",
    "pg_restore: from TOC entry 12; 3079 16384 EXTENSION - pg_cron ",
    "pg_restore: error: could not execute query: ERROR:  nope",
    "pg_restore: from TOC entry 40; 0 16400 TABLE DATA public employees postgres",
    "pg_restore: error: COPY failed: made-up row text",
  ].join("\n")

  it("reports each error by object, and only a named one is allowed", () => {
    const errors = parseRestoreErrors(stderr)
    expect(errors.map((e) => e.entry)).toEqual(["EXTENSION -", "TABLE DATA public employees"])
    const allowed = [{ entry: /^EXTENSION/, message: /nope/, why: "test" }]
    expect(unexpectedErrors(errors, allowed).map((e) => e.entry)).toEqual(["TABLE DATA public employees"])
  })

  it("finds a missing table and a different count", () => {
    const expected = [{ name: "public.a", rows: 2 }, { name: "public.b", rows: 0 }]
    expect(countMismatches(expected, new Map([["public.a", 1]]))).toEqual([
      "public.a: row count differs (2 dumped, 1 restored)",
      "public.b: missing from the restore",
    ])
  })
})

describe("the storage client", () => {
  const options = { endpoint: "https://storage.example.test/", bucket: "b", accessKeyId: "a", secretAccessKey: "s", retryDelayMs: 0 }
  const page = (key, more) => new Response(
    `<ListBucketResult><IsTruncated>${more}</IsTruncated>` +
    (more ? "<NextContinuationToken>n&amp;1</NextContinuationToken>" : "") +
    `<Contents><Key>${key}</Key><LastModified>2027-01-01T00:00:00.000Z</LastModified><Size>5</Size></Contents></ListBucketResult>`)

  it("follows every page of a listing", async () => {
    const urls = []
    const fetchImpl = async (request) => {
      urls.push(request.url)
      return urls.length === 1 ? page("daily/a", true) : page("daily/b", false)
    }
    const objects = await createS3Store({ ...options, fetchImpl }).list("daily/")
    expect(objects.map((o) => o.key)).toEqual(["daily/a", "daily/b"])
    expect(urls[1]).toContain("continuation-token=n%261")
  })

  it("retries a server error, and gives up on a refusal without naming the address", async () => {
    const flaky = vi.fn().mockResolvedValueOnce(new Response("", { status: 503 })).mockResolvedValue(new Response("ok"))
    expect((await createS3Store({ ...options, fetchImpl: flaky }).get("k")).toString()).toBe("ok")
    const refused = vi.fn().mockResolvedValue(new Response("", { status: 403 }))
    await expect(createS3Store({ ...options, fetchImpl: refused }).put("k", "x")).rejects.toThrow(/^Storage upload failed \(HTTP 403\)\.$/)
    expect(refused).toHaveBeenCalledTimes(1)
  })
})
