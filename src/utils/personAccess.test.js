import { describe, expect, it } from "vitest"
import { isAccountsDepartment, inHeadsTeam } from "./departmentReach"
import { canManageLeavesRow, isHeadOrSuperAdminRow, isHrRow, isPurchaserRow, isSuperAdminRow, readsIpasByAccess } from "./personAccess"

describe("questions about other people (#1839)", () => {
  const holding = (...rights) => ({ accessRights: Object.fromEntries(rights.map((right) => [right, "full"])) })

  it("reads what the row says they hold in full", () => {
    expect(isSuperAdminRow(holding("super_admin"))).toBe(true)
    expect(isHrRow(holding("hr"))).toBe(true)
    expect(canManageLeavesRow(holding("leave_management"))).toBe(true)
    expect(isPurchaserRow(holding("purchasing"))).toBe(true)
    expect(isPurchaserRow(holding("sales"))).toBe(false)
    expect(isPurchaserRow({ accessRights: { purchasing: "view" } })).toBe(false)
  })

  it("says no about a row read without its rights, and about nobody", () => {
    for (const row of [null, undefined, {}, { is_super_admin: true, isSuperAdmin: true }]) expect(isSuperAdminRow(row)).toBe(false)
  })

  it("counts heads and Super Admins, and everyone whose access opens every IPAS", () => {
    expect([{ is_head: true }, holding("super_admin"), holding("hr")].map(isHeadOrSuperAdminRow)).toEqual([true, true, false])
    const reads = ["purchasing", "finance", "logistics", "super_admin", "hr", "sales"].map((right) => readsIpasByAccess(holding(right)))
    expect(reads).toEqual([true, true, true, true, false, false])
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
