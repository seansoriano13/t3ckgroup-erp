import { describe, expect, it } from "vitest"
import { tryAgainDay } from "@/utils/tryAgain"

describe("tryAgainDay", () => {
  it("counts the quick picks from today, in Manila days", () => {
    expect(tryAgainDay("3m", "", "2027-01-31")).toBe("2027-04-30")
    expect(tryAgainDay("6m", "", "2027-03-05")).toBe("2027-09-05")
    expect(tryAgainDay("year", "", "2027-03-05")).toBe("2028-03-05")
  })

  it("takes a chosen day only when it is after today", () => {
    expect(tryAgainDay("day", "2027-03-06", "2027-03-05")).toBe("2027-03-06")
    expect(tryAgainDay("day", "2027-03-05", "2027-03-05")).toBeNull()
    expect(tryAgainDay("day", "", "2027-03-05")).toBeNull()
  })

  it("gives no day for Don't ask", () => {
    expect(tryAgainDay("none", "2027-03-06", "2027-03-05")).toBeNull()
  })
})
