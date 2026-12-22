import { describe, expect, it } from "vitest"
import { ledgerCsv, monthlyPool } from "./commissionView"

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

describe("ledgerCsv", () => {
  const deal = {
    opportunityNo: "SOR-1",
    clientName: "-Acme Rescue",
    projectTitle: "=1+1",
    status: "Won",
    projectType: "Supply",
    contractDate: "2026-03-01",
    createdAt: "2026-02-28T23:30:00.000Z",
    contractValue: 1000,
    salesRoleShares: [],
    participants: { dealOwner: { name: "@Owner" } },
  }

  it("keeps a name that starts like a formula as plain text", () => {
    const row = ledgerCsv([deal]).split("\r\n")[1]
    expect(row).toContain(`"'-Acme Rescue"`)
    expect(row).toContain(`"'=1+1"`)
    expect(row).toContain(`"'@Owner"`)
  })

  it("puts the SOR number first and the old S0 number beside it", () => {
    const [header, row] = ledgerCsv([{ ...deal, sorCode: "SOR-40", opportunityNo: null }]).split("\r\n")
    expect(header).toContain("SOR Number,Old S0 Number,Company")
    expect(row).toMatch(/^"SOR-40","",/)
  })

  it("still quotes commas and quote marks", () => {
    const row = ledgerCsv([{ ...deal, clientName: 'Acme, "North"' }]).split("\r\n")[1]
    expect(row).toContain('"Acme, ""North"""')
  })
})
