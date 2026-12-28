// @vitest-environment node
import { describe, expect, it, vi } from "vitest"
import { lockBytes, unlockBytes } from "../../../scripts/lib/backupLock.mjs"
import { safeMessage } from "../../../scripts/lib/backupSettings.mjs"
import { INDEX_KEY, filesFinishedAt, runFileCopy } from "../../../scripts/lib/fileCopy.mjs"
import { createDownloader } from "../../../scripts/lib/fileDownload.mjs"
import { cloudinaryFiles, supabaseFiles } from "../../../scripts/lib/fileSources.mjs"
import { memoryStore } from "./recoveryHelpers.js"

const PASS = "made-up passphrase for tests"
const BASE = "https://res.cloudinary.com/made-up"

const stored = (path, etag = "e1", size = 5) => ({ bucket: "hr-attachments", path, size: String(size), type: "text/plain", etag, updated: "x" })
const linked = (value, id = 1) => ({ table: "notes", column: "body", row: { id }, value })

const underFiles = (store) => [...store.objects.keys()].filter((key) => key.startsWith("files/"))
const bytesFor = (file) => Buffer.from(file.path ? file.path.slice(0, 5).padEnd(5) : file.url)
const downloader = () => vi.fn(async (file) => ({ bytes: bytesFor(file), type: "text/plain" }))
const run = (store, files, download = downloader(), extra = {}) =>
  runFileCopy({ store, passphrase: PASS, files, download, ...extra })
const indexIn = (store, key) => JSON.parse(unlockBytes(store.objects.get(key), PASS))
const indexOf = (store) => indexIn(store, INDEX_KEY)

const sources = () => [
  ...supabaseFiles([stored("secret-name-one.pdf"), stored("secret-name-two.pdf")]),
  ...cloudinaryFiles([linked(`${BASE}/raw/upload/v1/secret-name-three.pdf`)]),
]

describe("copying", { timeout: 60000 }, () => {
  it("copies everything the first time, locked, under keys that say nothing", async () => {
    const store = memoryStore()
    await run(store, sources())
    expect(underFiles(store)).toHaveLength(4)
    for (const key of underFiles(store)) expect(key).not.toMatch(/secret|made-up/)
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
    expect(underFiles(store).filter((k) => k !== INDEX_KEY)).toHaveLength(2)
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
    expect(underFiles(store)).toHaveLength(4)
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
    expect(underFiles(store)).toHaveLength(3)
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

describe("files left out", { timeout: 60000 }, () => {
  const file = (name) => supabaseFiles([stored(name)])[0]
  const dead = async () => {
    throw Object.assign(new Error("gone"), { reason: "HTTP 404" })
  }

  it("fails every run for a copied file that storage and the app have both lost", async () => {
    const store = memoryStore()
    await run(store, [file("a.pdf"), file("b.pdf")])
    store.objects.delete(file("a.pdf").key)
    for (let i = 0; i < 2; i++) {
      await expect(run(store, [file("b.pdf")])).rejects.toThrow("1 copied file(s) are gone from storage and from the app")
    }
  })

  it("copies a lost copy again while the app still has the file", async () => {
    const store = memoryStore()
    await run(store, [file("a.pdf")])
    store.objects.delete(file("a.pdf").key)
    await run(store, [file("a.pdf")])
    expect(store.objects.has(file("a.pdf").key)).toBe(true)
  })

  it("fails once for a file that left the app before it was copied, then only counts it", async () => {
    const store = memoryStore()
    await expect(run(store, [file("a.pdf")], dead)).rejects.toThrow("could not be copied")
    await expect(run(store, [])).rejects.toThrow("1 file(s) left the app before they were copied")
    expect(indexOf(store).files[file("a.pdf").key].lost).toMatch(/^\d{4}-\d\d-\d\d$/)
    const log = vi.fn()
    await run(store, [], downloader(), { log })
    expect(log.mock.calls.join("\n")).toContain("Never copied and no longer in the app, reported before: 1.")
  })
})

describe("checksums after a stop", { timeout: 60000 }, () => {
  const file = (name) => supabaseFiles([stored(name)])[0]
  const one = { concurrency: 1 }
  const cutOffAfter = (store, uploads, indexSaves = Infinity) => {
    const put = store.put.getMockImplementation()
    let files = 0
    let saves = 0
    store.put.mockImplementation(async (key, body) => {
      if (key === INDEX_KEY && ++saves > indexSaves) throw new Error("save failed")
      if (key.startsWith("files/") && key !== INDEX_KEY && ++files > uploads) throw new Error("cut off")
      return put(key, body)
    })
  }
  /** As a killed run leaves it: the copies are stored, the index never heard. */
  const forget = (store) => {
    const index = indexOf(store)
    for (const entry of Object.values(index.files)) {
      delete entry.sha256
      entry.size = null
    }
    store.objects.set(INDEX_KEY, lockBytes(Buffer.from(JSON.stringify(index)), PASS))
  }

  it("saves what was copied when the storage fails", async () => {
    const store = memoryStore()
    cutOffAfter(store, 1)
    await expect(run(store, [file("a.pdf"), file("b.pdf")], downloader(), one)).rejects.toThrow("cut off")
    expect(indexOf(store).files[file("a.pdf").key].sha256).toHaveLength(64)
  })

  it("keeps the first error when saving fails too", async () => {
    const store = memoryStore()
    cutOffAfter(store, 1, 1)
    await expect(run(store, [file("a.pdf"), file("b.pdf")], downloader(), one)).rejects.toThrow("cut off")
  })

  it("reads stored copies back to fill in what the index lacks, gone from the app or not", async () => {
    const store = memoryStore()
    await run(store, sources())
    const before = indexOf(store).files
    forget(store)
    const download = downloader()
    await run(store, sources().slice(1), download)
    expect(download).not.toHaveBeenCalled()
    for (const [key, entry] of Object.entries(indexOf(store).files)) {
      expect(entry).toMatchObject({ sha256: before[key].sha256, size: before[key].size })
    }
  })

  it("copies again a stored copy that cannot be opened", async () => {
    const store = memoryStore()
    await run(store, [file("a.pdf")])
    forget(store)
    store.objects.set(file("a.pdf").key, Buffer.from("cut off half way through the upload"))
    await run(store, [file("a.pdf")])
    expect(unlockBytes(store.objects.get(file("a.pdf").key), PASS).toString()).toBe("a.pdf")
  })

  it("counts a copy that cannot be opened as missing, every run", async () => {
    const store = memoryStore()
    await run(store, [file("a.pdf")])
    forget(store)
    store.objects.set(file("a.pdf").key, Buffer.from("cut off half way through the upload"))
    for (let i = 0; i < 2; i++) {
      await expect(run(store, [])).rejects.toThrow("1 copied file(s) are gone from storage and from the app")
    }
  })
})

describe("the mark a finished run leaves", { timeout: 60000 }, () => {
  const now = new Date("2027-01-31T18:17:00Z")

  it("says when a run last finished successfully, and a failed one leaves it alone", async () => {
    const store = memoryStore()
    expect(await filesFinishedAt(store)).toBeNull()
    await run(store, sources(), downloader(), { now, clock: () => new Date(now.getTime() + 3600000) })
    expect(await filesFinishedAt(store)).toEqual(new Date("2027-01-31T19:17:00Z"))
    const dead = async () => {
      throw new Error("no answer")
    }
    await expect(run(store, supabaseFiles([stored("new.pdf")]), dead)).rejects.toThrow("could not be copied")
    expect(await filesFinishedAt(store)).toEqual(new Date("2027-01-31T19:17:00Z"))
  })

  it("is outside files/, so it never looks like copies without an index", async () => {
    const store = memoryStore()
    await run(store, [])
    store.objects.delete(INDEX_KEY)
    await expect(run(store, sources())).resolves.toEqual({ copied: 3 })
  })
})

describe("keeping the index", { timeout: 60000 }, () => {
  const now = new Date("2027-01-31T18:17:00Z")
  const DATED = "daily/20270131T181700Z.files-index.json.enc"

  it("keeps a dated locked copy where the 30 day rule expires it, even when nothing changed", async () => {
    const store = memoryStore()
    await run(store, sources(), downloader(), { now })
    expect(indexIn(store, DATED)).toEqual(indexOf(store))
    await run(store, sources(), downloader(), { now: new Date("2027-02-01T18:17:00Z") })
    expect(indexIn(store, "daily/20270201T181700Z.files-index.json.enc")).toEqual(indexOf(store))
  })

  it("fails when the saved index does not open back to what was saved", async () => {
    const store = memoryStore()
    const get = store.get
    store.get = async (key) => (key === INDEX_KEY ? lockBytes(Buffer.from("{}"), PASS) : get(key))
    await expect(run(store, sources(), downloader(), { now })).rejects.toThrow("index does not open back")
    expect(store.objects.has(DATED)).toBe(false)
  })

  it.each([
    ["is damaged", (store) => store.objects.set(INDEX_KEY, Buffer.from("junk"))],
    ["is missing", (store) => store.objects.delete(INDEX_KEY)],
  ])("says a dated copy can be used when the index %s", async (_, spoil) => {
    const store = memoryStore()
    await run(store, sources())
    spoil(store)
    await expect(run(store, sources())).rejects.toThrow("dated copy under daily/")
  })
})
