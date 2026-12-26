import { describe, expect, it } from "vitest"
import { isTaskOverdue } from "./taskOverdue"

const now = new Date("2027-02-01T09:00:00Z")
const task = (extra) => ({ status: "INCOMPLETE", endAt: "2027-02-01T08:00:00Z", ...extra })

describe("isTaskOverdue", () => {
  it("is a task still being logged after its end time", () => {
    expect(isTaskOverdue(task(), now)).toBe(true)
    expect(isTaskOverdue(task({ endAt: "2027-02-01T10:00:00Z" }), now)).toBe(false)
    expect(isTaskOverdue(task({ endAt: null }), now)).toBe(false)
    expect(isTaskOverdue(task({ status: "AWAITING APPROVAL" }), now)).toBe(false)
  })

  it("is never a Facilities day task, whose end time is the last tick", () => {
    expect(isTaskOverdue(task({ facilityDate: "2027-02-01" }), now)).toBe(false)
  })
})
