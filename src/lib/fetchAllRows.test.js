import { describe, expect, it } from "vitest"
import { fetchAllRows, PAGE_SIZE } from "./fetchAllRows"

/** A stand-in query: `.range(from, to)` answers that slice of `rows`, capped like the server. */
function fakeQuery(rows, { failAt } = {}) {
  const asked = []
  const build = () => ({
    range: async (from, to) => {
      asked.push(from)
      if (from === failAt) return { data: null, error: new Error("boom") }
      return { data: rows.slice(from, Math.min(to + 1, from + PAGE_SIZE)), error: null }
    },
  })
  return { build, asked }
}

const rowsOf = (n) => Array.from({ length: n }, (_, i) => i)

describe("fetchAllRows", () => {
  it("reads one page at a time by default", async () => {
    const { build, asked } = fakeQuery(rowsOf(2500))
    expect(await fetchAllRows(build)).toEqual(rowsOf(2500))
    expect(asked).toEqual([0, 1000, 2000])
  })

  it("with concurrency, reads the pages after the first in groups and keeps their order", async () => {
    const { build, asked } = fakeQuery(rowsOf(5834))
    expect(await fetchAllRows(build, { concurrency: 4 })).toEqual(rowsOf(5834))
    expect(asked).toEqual([0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000])
  })

  it("asks for one page only when the list fits on it", async () => {
    const { build, asked } = fakeQuery(rowsOf(12))
    expect(await fetchAllRows(build, { concurrency: 4 })).toEqual(rowsOf(12))
    expect(asked).toEqual([0])
  })

  it("stops at the first short page of a group and ignores the empty ones after it", async () => {
    const { build } = fakeQuery(rowsOf(2000))
    expect(await fetchAllRows(build, { concurrency: 4 })).toEqual(rowsOf(2000))
  })

  it("throws when a page fails", async () => {
    const { build } = fakeQuery(rowsOf(3000), { failAt: 2000 })
    await expect(fetchAllRows(build, { concurrency: 4 })).rejects.toThrow("boom")
  })
})
