// @vitest-environment node
import { describe, expect, it } from "vitest"
import { healthProblems, manilaMonth, stampFor, copyKeys } from "../../../scripts/lib/backupHealth.mjs"

const NOW = new Date("2027-01-31T18:17:00Z")
const hoursAgo = (hours) => new Date(NOW.getTime() - hours * 3600 * 1000)
const stored = (key, size = 1000, lastModified = NOW) => ({ key, size, lastModified })
const daily = (hours, size = 1000) => {
  const keys = copyKeys("daily", stampFor(hoursAgo(hours)))
  return [stored(keys.dump, size, hoursAgo(hours)), stored(keys.manifest, 100, hoursAgo(hours))]
}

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
