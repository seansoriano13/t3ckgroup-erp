// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it, vi } from "vitest"
import { lockBytes } from "../../../scripts/lib/backupLock.mjs"
import { openCopy, runDbCopy } from "../../../scripts/lib/dbCopy.mjs"
import { memoryStore } from "./recoveryHelpers.js"

const PASS = "made-up passphrase for tests"
const folder = mkdtempSync(join(tmpdir(), "db-copy-test-"))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

const NOW = new Date("2027-01-31T18:17:00Z")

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

  it("opens a monthly copy by its month", async () => {
    const store = memoryStore()
    await copy(store)
    const opened = await openCopy({ store, passphrase: PASS, which: "monthly/2027-02", folder: join(folder, "month") })
    expect(opened.dumpFile).toBe(join(folder, "month", "2027-02.dump"))
    expect(readFileSync(opened.dumpFile, "utf8")).toBe("made-up dump")
    expect(readFileSync(join(folder, "month", "2027-02.manifest.json"), "utf8")).toContain("public.a")
  })

  it("does not keep a much smaller copy as the month's copy", async () => {
    const store = memoryStore()
    await copy(store) // 31 January UTC is February in Manila
    const big = { dump: async (file) => (writeFileSync(file, "made-up dump ".repeat(20)), { tables }) }
    await copy(store, { ...big, now: new Date("2027-02-27T18:17:00Z") })
    store.objects.delete("monthly/2027-02.dump.enc")
    const march = new Date("2027-02-28T18:17:00Z") // the first of March in Manila
    const log = vi.fn()
    await copy(store, { now: march, log })
    await copy(store, { now: new Date("2027-03-01T18:17:00Z"), log })
    expect([...store.objects.keys()].filter((key) => key.startsWith("monthly/2027-03"))).toEqual([])
    expect(log.mock.calls.join("\n")).toContain("much smaller, so it is not kept as the month's copy")
    await copy(store, { ...big, now: new Date("2027-03-02T18:17:00Z") })
    expect(store.objects.has("monthly/2027-03.dump.enc")).toBe(true)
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
