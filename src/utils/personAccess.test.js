import { describe, expect, it } from "vitest"
import { isAccountsDepartment, inHeadsTeam } from "./departmentReach"
import { isHrRow, isPurchaserRow, isSuperAdminRow } from "./personAccess"

describe("questions about other people (#1839)", () => {
  it("reads a row in either spelling", () => {
    expect([isSuperAdminRow({ is_super_admin: true }), isHrRow({ isHr: true }), isPurchaserRow(null)]).toEqual([
      true,
      true,
      false,
    ])
  })

  it("a head's team is their sub-department when they have one, else their department", () => {
    const work = { department: "SALES", subDepartment: "NGO" }
    expect(inHeadsTeam({ department: "SALES", subDepartment: "GOV" }, work)).toBe(false)
    expect(inHeadsTeam({ department: "SALES" }, work)).toBe(true)
  })

  it("accounting and finance departments are recognised by name", () => {
    expect(["Accounting", "FINANCE", "SALES", null].map(isAccountsDepartment)).toEqual([true, true, false, false])
  })
})
