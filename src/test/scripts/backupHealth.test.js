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

const fine = hoursAgo(10) // the files run finished
const health = (objects, filesFinished = fine) => healthProblems(objects, { filesFinished, now: NOW })
const month = () => Object.values(copyKeys("monthly", "2027-02")).map((key) => stored(key))

describe("storage health", () => {
  it("passes a fresh copy of about the same size", () => {
    expect(health([...daily(25), ...daily(1, 900), ...month()])).toEqual([])
  })

  it("fails a stale newest copy, ignoring one that never finished", () => {
    const unfinished = stored(copyKeys("daily", stampFor(hoursAgo(1))).dump)
    expect(health([...daily(34), unfinished, ...month()])).toEqual(["The newest daily copy is 34 hours old."])
    expect(health([])).toEqual(["There is no complete daily copy in storage."])
  })

  it("fails a much smaller newest copy", () => {
    expect(health([...daily(25, 1000), ...daily(1, 600), ...month()])[0]).toContain("much smaller")
  })

  it("still fails a second small copy in a row", () => {
    const problems = health([...daily(49, 1000), ...daily(25, 100), ...daily(1, 100), ...month()])
    expect(problems).toEqual(["The newest daily copy is much smaller than one of the week before (100 against 1000 bytes)."])
  })

  it("accepts a smaller size once the bigger copies are over a week older", () => {
    expect(health([...daily(1 + 8 * 24, 1000), ...daily(25, 100), ...daily(1, 100), ...month()])).toEqual([])
  })

  it("compares with the copy before when the week holds no other", () => {
    expect(health([...daily(1 + 9 * 24, 1000), ...daily(1, 100), ...month()])[0]).toContain("much smaller")
  })

  it("notices copies the lifecycle rule should have removed", () => {
    const old = (key, days) => stored(key, 1, hoursAgo(days * 24))
    const problems = health([...daily(1), ...month(), old("daily/x", 33), old("monthly/y", 360), old("monthly/z", 370)])
    expect(problems).toHaveLength(2)
    expect(problems[0]).toContain("1 object(s) under daily/")
    expect(problems[1]).toContain("1 object(s) under monthly/")
  })

  it("fails when the files copy has not finished in over a day, or ever", () => {
    const objects = [...daily(1), ...month()]
    expect(health(objects, null)).toEqual(["No run of the files copy has finished successfully."])
    expect(health(objects, hoursAgo(34))).toEqual(["The files copy last finished successfully 34 hours ago."])
  })

  it("does not take the dated file index for a database copy", () => {
    const index = stored(`daily/${stampFor(hoursAgo(0))}.files-index.json.enc`, 1)
    expect(health([...daily(25), ...daily(1), ...month(), index])).toEqual([])
  })

  it("fails when this month has a daily copy and no complete monthly one", () => {
    const missing = ["This month (2027-02) has no complete monthly copy."]
    expect(health([...daily(1)])).toEqual(missing)
    expect(health([...daily(1), month()[0]])).toEqual(missing)
  })

  it("waits for the month's first daily copy before asking for its monthly one", () => {
    const early = new Date("2027-01-31T17:00:00Z") // 1 February in Manila, the run not yet made
    expect(healthProblems(daily(20), { filesFinished: fine, now: early })).toEqual([])
  })

  it("expects monthly copies to go after 365 days, the bucket's rule, with a little grace", () => {
    const monthly = (days) => stored("monthly/y", 1, hoursAgo(days * 24))
    const objects = (days) => [...daily(1), ...month(), monthly(days)]
    expect(health(objects(368))).toEqual([])
    expect(health(objects(369))).toEqual(["1 object(s) under monthly/ are older than 368 days: check the bucket's lifecycle rules."])
  })

  it("names the month as Manila sees it", () => {
    expect(manilaMonth(NOW)).toBe("2027-02")
  })
})
