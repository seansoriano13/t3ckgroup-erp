// @vitest-environment node
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it, vi } from "vitest"
import { lockBytes, lockBytesAsync, unlockBytes } from "../../../scripts/lib/backupLock.mjs"
import { safeMessage } from "../../../scripts/lib/backupSettings.mjs"
import { INDEX_KEY, runFileCopy } from "../../../scripts/lib/fileCopy.mjs"
import { createDownloader, projectUrl } from "../../../scripts/lib/fileDownload.mjs"
import { cloudinaryFiles, linkRowsSql, linksIn, originalLink, supabaseFiles } from "../../../scripts/lib/fileSources.mjs"

const PASS = "made-up passphrase for tests"
const BASE = "https://res.cloudinary.com/made-up"
const folder = mkdtempSync(join(tmpdir(), "file-copy-test-"))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

const stored = (path, etag = "e1", size = 5) => ({ bucket: "hr-attachments", path, size: String(size), type: "text/plain", etag, updated: "x" })
const linked = (value, id = 1) => ({ table: "notes", column: "body", row: { id }, value })

function memoryStore() {
  const objects = new Map()
  return {
    objects,
    put: vi.fn(async (key, body) => void objects.set(key, Buffer.from(body))),
    get: async (key) => objects.get(key),
    list: async (prefix = "") => [...objects].filter(([k]) => k.startsWith(prefix)).map(([key, b]) => ({ key, size: b.length })),
  }
}
const bytesFor = (file) => Buffer.from(file.path ? file.path.slice(0, 5).padEnd(5) : file.url)
const downloader = () => vi.fn(async (file) => ({ bytes: bytesFor(file), type: "text/plain" }))
const run = (store, files, download = downloader(), extra = {}) =>
  runFileCopy({ store, passphrase: PASS, files, download, ...extra })
const indexOf = (store) => JSON.parse(unlockBytes(store.objects.get(INDEX_KEY), PASS))

const sources = () => [
  ...supabaseFiles([stored("secret-name-one.pdf"), stored("secret-name-two.pdf")]),
  ...cloudinaryFiles([linked(`${BASE}/raw/upload/v1/secret-name-three.pdf`)]),
]

describe("finding Cloudinary links", () => {
  it("reads bare links, links in prose or markdown, and joined lists", () => {
    const a = `${BASE}/image/upload/v1/a.jpg`
    const b = `${BASE}/image/upload/v2/b (2).jpg`.replace(" (2)", "_(2)")
    expect(linksIn(`see ${a}. Then [pic](${b}), and ${a},${b}`)).toEqual([a, b, a, b])
    expect(linksIn(`{"url":"${a}"}`)).toEqual([a])
  })

  it("strips delivery transformations only when certain", () => {
    const original = `${BASE}/image/upload/v7/dir/a.jpg`
    expect(originalLink(`${BASE}/image/upload/c_limit,w_400,q_auto,f_auto/v7/dir/a.jpg?_a=1`)).toBe(original)
    for (const kept of [
      `${BASE}/image/upload/pg_1,c_limit,w_240/v7/dir/a.jpg`, // a page of a PDF: not the original
      `${BASE}/image/upload/w_240/my_folder/a.jpg`, // no version to say where the name starts
      `${BASE}/image/authenticated/s--abc--/w_240/v7/a.jpg`,
    ]) {
      expect(originalLink(kept)).toBe(kept)
    }
    expect(originalLink("https://example.test/v1/a.jpg")).toBeNull()
  })

  it("keeps each original once and records every place that uses it", () => {
    const original = `${BASE}/image/upload/v7/a.jpg`
    const files = cloudinaryFiles([
      linked({ list: [{ url: original }] }, 1),
      linked([`${BASE}/image/upload/w_200/v7/a.jpg`, "https://example.test/x"], 2),
    ])
    expect(files).toHaveLength(1)
    expect(files[0].places.map((p) => p.row.id)).toEqual([1, 2])
  })

  it("quotes table and column names", () => {
    expect(linkRowsSql({ table: "t", column: 'we"ird', key: ["id"] })).toContain('to_jsonb("we""ird")')
  })
})

describe("copying", { timeout: 60000 }, () => {
  it("copies everything the first time, locked, under keys that say nothing", async () => {
    const store = memoryStore()
    await run(store, sources())
    expect(store.objects.size).toBe(4)
    for (const key of store.objects.keys()) expect(key).not.toMatch(/secret|made-up/)
    const index = indexOf(store)
    for (const file of sources()) {
      expect(unlockBytes(store.objects.get(file.key), PASS)).toEqual(bytesFor(file))
      expect(index.files[file.key]).toMatchObject({ source: file.source, size: bytesFor(file).length, places: file.places })
    }
  })

  it("copies only what is new, and keeps what the source deleted", async () => {
    const store = memoryStore()
    await run(store, sources())
    const download = downloader()
    const later = [...sources().slice(1), ...supabaseFiles([stored("new.pdf")])]
    await run(store, later, download)
    expect(download.mock.calls.map(([f]) => f.path)).toEqual(["new.pdf"])
    expect(store.objects.has(sources()[0].key)).toBe(true)
    expect(indexOf(store).files[sources()[0].key]).toBeDefined()
    expect(Object.keys(indexOf(store).files)).toHaveLength(4)
  })

  it("copies a replaced file again and keeps the old copy", async () => {
    const store = memoryStore()
    await run(store, supabaseFiles([stored("a.pdf", "e1")]))
    await run(store, supabaseFiles([stored("a.pdf", "e2")]))
    expect([...store.objects.keys()].filter((k) => k !== INDEX_KEY)).toHaveLength(2)
  })

  it("has the index in storage before the first file, and resumes after a stop", async () => {
    const store = memoryStore()
    const put = store.put.getMockImplementation()
    let uploads = 0
    store.put.mockImplementation(async (key, body) => {
      if (key !== INDEX_KEY && ++uploads > 1) throw new Error("cut off")
      return put(key, body)
    })
    await expect(run(store, sources(), downloader(), { concurrency: 1 })).rejects.toThrow("cut off")
    expect(store.put.mock.calls[0][0]).toBe(INDEX_KEY)
    expect(Object.keys(indexOf(store).files)).toHaveLength(3)

    store.put.mockImplementation(put)
    const download = downloader()
    await run(store, sources(), download)
    expect(download).toHaveBeenCalledTimes(2)
    expect(store.objects.size).toBe(4)
  })

  it("copies the rest, then fails for a file it cannot download, without naming it", async () => {
    const store = memoryStore()
    const log = vi.fn()
    const download = createDownloader({
      supabaseUrl: "https://x.example.test",
      serviceKey: "key",
      retryDelayMs: 0,
      fetchImpl: async (url) => (url.includes("cloudinary") ? new Response("gone", { status: 404 }) : new Response("12345")),
    })
    const error = await run(store, sources(), download, { log }).catch((e) => e)
    expect(safeMessage(error)).toMatch(/1 file\(s\) could not be copied[\s\S]*1 from cloudinary, HTTP 404/)
    expect(`${safeMessage(error)}\n${log.mock.calls.join("\n")}`).not.toMatch(/secret-name|res\.cloudinary/)
    expect(store.objects.size).toBe(3)
  })

  it.each([
    ["a damaged index", (store) => store.objects.set(INDEX_KEY, Buffer.from("junk"))],
    ["an index under another password", (store) => store.objects.set(INDEX_KEY, lockBytes(Buffer.from("{}"), "another made-up passphrase"))],
    ["copies without an index", (store) => store.objects.delete(INDEX_KEY)],
  ])("changes nothing with %s", async (_, spoil) => {
    const store = memoryStore()
    await run(store, sources())
    spoil(store)
    store.put.mockClear()
    await expect(run(store, [...sources(), ...supabaseFiles([stored("new.pdf")])])).rejects.toThrow(/Nothing was changed/)
    expect(store.put).not.toHaveBeenCalled()
  })
})

describe("downloading", () => {
  const make = (fetchImpl) => createDownloader({ supabaseUrl: "https://x.example.test", serviceKey: "key", retryDelayMs: 0, fetchImpl })
  const supabaseFile = supabaseFiles([stored("a b/c#.pdf")])[0]

  it("uses GET with the key for Supabase only", async () => {
    const fetchImpl = vi.fn(async () => new Response("12345"))
    await make(fetchImpl)(supabaseFile)
    await make(fetchImpl)({ source: "cloudinary", url: `${BASE}/raw/upload/v1/a` })
    const [[url, init], [, other]] = fetchImpl.mock.calls
    expect(url).toBe("https://x.example.test/storage/v1/object/authenticated/hr-attachments/a%20b/c%23.pdf")
    expect(init.method).toBeUndefined()
    expect(init.headers.authorization).toBe("Bearer key")
    expect(JSON.stringify(other.headers)).not.toContain("key")
  })

  it("refuses a cut-off file or an error page", async () => {
    await expect(make(async () => new Response("123"))(supabaseFile)).rejects.toThrow("wrong size")
    await expect(
      make(async () => new Response("123", { headers: { "content-length": "9" } }))({ source: "cloudinary", url: BASE }),
    ).rejects.toThrow("wrong size")
  })

  it("works out the project address", () => {
    expect(projectUrl({ PROD_DB_URL: "postgresql://postgres.abc:pw@pooler.example.test:5432/postgres" })).toBe("https://abc.supabase.co")
    expect(projectUrl({ PROD_DB_URL: "postgresql://postgres:pw@db.abc.supabase.co:5432/postgres" })).toBe("https://abc.supabase.co")
    expect(() => projectUrl({ PROD_DB_URL: "postgresql://postgres:pw@127.0.0.1:5432/postgres" })).toThrow("PROD_SUPABASE_URL")
  })
})

describe("locking many files", { timeout: 30000 }, () => {
  it("is the same format as openssl reads", async () => {
    const file = join(folder, "locked")
    writeFileSync(file, await lockBytesAsync(Buffer.from("made-up"), PASS))
    const opened = execFileSync("openssl", ["enc", "-d", "-aes-256-cbc", "-pbkdf2", "-iter", "600000", "-pass", `pass:${PASS}`, "-in", file], { stdio: ["ignore", "pipe", "pipe"] })
    expect(opened.toString()).toBe("made-up")
  })
})
