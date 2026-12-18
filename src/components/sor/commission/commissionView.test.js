import { describe, expect, it } from "vitest"
import { monthlyPool } from "./commissionView"

describe("monthlyPool (M4)", () => {
  it("puts an undated deal in the Manila month it was made, not the UTC month", () => {
    // 7:30 AM Manila on March 1 is still February 28 in UTC.
    const months = monthlyPool([{ contractDate: null, createdAt: "2026-02-28T23:30:00.000Z", commissionPool: 100 }])
    expect(months.map((m) => m.key)).toEqual(["2026-03"])
  })

  it("uses the Contract Date when there is one", () => {
    const months = monthlyPool([{ contractDate: "2026-01-31", createdAt: "2026-02-28T23:30:00.000Z", commissionPool: 100 }])
    expect(months.map((m) => m.key)).toEqual(["2026-01"])
  })
})
