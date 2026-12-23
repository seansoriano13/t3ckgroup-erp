import { beforeEach, describe, expect, it } from "vitest"
import { commissionService } from "./commissionService"
import { stubCommissionRpc } from "@/test/stubs/commissionRpc"
import {
  makeCommissionDepartment,
  makeCommissionPosition,
  makeCommissionRate,
  makeEmployee,
  makeOpportunity,
  makeSuperAdmin,
} from "@/test/factories"

const seedRates = () => {
  makeCommissionRate({ rate_type: "VAT", percent: 12, effective_from: "2000-01-01" })
  makeCommissionRate({ rate_type: "WITHHOLDING", percent: 8, effective_from: "2000-01-01" })
  makeCommissionRate({ rate_type: "POOL", percent: 1, effective_from: "2000-01-01" })
}

const seedDepartments = () => {
  makeCommissionDepartment({ key: "sales", name: "Sales", allocation_percent: 50 })
  makeCommissionDepartment({ key: "operations", name: "Operations", allocation_percent: 25 })
  makeCommissionDepartment({ key: "administration", name: "Administration", allocation_percent: 15 })
  makeCommissionDepartment({ key: "human_resources", name: "Human Resources", allocation_percent: 5 })
  makeCommissionDepartment({ key: "finance_accounting", name: "Finance & Accounting", allocation_percent: 5 })
}

describe("commissionService", () => {
  beforeEach(() => {
    seedRates()
    seedDepartments()
  })

  describe("getEffectiveRates", () => {
    it("resolves the currently-effective VAT, Withholding, and Pool percentages", async () => {
      const rates = await commissionService.getEffectiveRates()

      expect(rates).toEqual({ vatPercent: 12, withholdingPercent: 8, poolPercent: 1 })
    })

    it("picks the latest rate on or before the given date when multiple exist", async () => {
      makeCommissionRate({ rate_type: "POOL", percent: 2, effective_from: "2026-06-01" })

      const before = await commissionService.getEffectiveRates("2026-05-01")
      const after = await commissionService.getEffectiveRates("2026-07-01")

      expect(before.poolPercent).toBe(1)
      expect(after.poolPercent).toBe(2)
    })

    it("throws when a rate type has no effective row for the given date", async () => {
      await expect(commissionService.getEffectiveRates("1999-01-01")).rejects.toThrow(/No effective Commission Rate/)
    })
  })

  describe("getEffectiveRetentionPercent", () => {
    it("returns null when no Retention rate has ever been set", async () => {
      expect(await commissionService.getEffectiveRetentionPercent()).toBeNull()
    })

    it("does not affect getEffectiveRates, which stays VAT/Withholding/Pool only", async () => {
      makeCommissionRate({ rate_type: "RETENTION", percent: 1, effective_from: "2000-01-01" })

      const rates = await commissionService.getEffectiveRates()
      expect(rates).toEqual({ vatPercent: 12, withholdingPercent: 8, poolPercent: 1 })
    })

    it("picks the latest Retention rate on or before the given date", async () => {
      makeCommissionRate({ rate_type: "RETENTION", percent: 1, effective_from: "2026-01-01" })
      makeCommissionRate({ rate_type: "RETENTION", percent: 2, effective_from: "2026-06-01" })

      expect(await commissionService.getEffectiveRetentionPercent("2026-03-01")).toBe(1)
      expect(await commissionService.getEffectiveRetentionPercent("2026-07-01")).toBe(2)
    })
  })

  describe("getDepartments", () => {
    it("returns every Commission Department with its allocation percentage", async () => {
      const departments = await commissionService.getDepartments()

      expect(departments).toHaveLength(5)
      expect(departments.find((d) => d.name === "Sales")).toMatchObject({ allocationPercent: 50 })
    })
  })

  // The figures themselves are worked out by the database; the policy tier proves them
  // (1612-commission-parity and 1612-commission-masking).
  describe("getCommissionBreakdownForOpportunity", () => {
    it("serves the database's breakdown of that SOR", async () => {
      const calls = stubCommissionRpc({ breakdown: { fullView: false, salesRoleShares: [] } })

      const breakdown = await commissionService.getCommissionBreakdownForOpportunity("sor-1")

      expect(breakdown).toEqual({ fullView: false, salesRoleShares: [] })
      expect(calls).toEqual([{ name: "commission_sor_breakdown", args: { p_opportunity_id: "sor-1" } }])
    })
  })

  describe("listRateHistory", () => {
    it("returns every rate, most recent first", async () => {
      makeCommissionRate({ rate_type: "POOL", percent: 2, effective_from: "2026-06-01" })

      const history = await commissionService.listRateHistory()

      expect(history[0]).toMatchObject({ rate_type: "POOL", percent: 2, effective_from: "2026-06-01" })
    })
  })

  describe("createRate", () => {
    it("adds a new dated rate that the next lookup picks up", async () => {
      const admin = makeSuperAdmin()

      await commissionService.createRate({ rateType: "POOL", percent: 3, effectiveFrom: "2027-01-01" }, admin.id)

      const rates = await commissionService.getEffectiveRates("2027-02-01")
      expect(rates.poolPercent).toBe(3)
    })

    it("rejects an unknown rate type", async () => {
      const admin = makeSuperAdmin()

      await expect(
        commissionService.createRate({ rateType: "SALES_TAX", percent: 1, effectiveFrom: "2027-01-01" }, admin.id),
      ).rejects.toThrow(/Rate type must be one of/)
    })

    // Issue #42.
    it("accepts a Retention rate, even though it's not required by getEffectiveRates", async () => {
      const admin = makeSuperAdmin()

      await commissionService.createRate(
        { rateType: "RETENTION", percent: 1, effectiveFrom: "2027-01-01" },
        admin.id,
      )

      const retention = await commissionService.getEffectiveRetentionPercent("2027-02-01")
      expect(retention).toBe(1)
    })

    it("rejects a non-Super-Admin without writing anything", async () => {
      const regular = makeEmployee()
      const before = await commissionService.listRateHistory()

      await expect(
        commissionService.createRate({ rateType: "POOL", percent: 3, effectiveFrom: "2027-01-01" }, regular.id),
      ).rejects.toThrow(/Only a Super Admin/)

      expect(await commissionService.listRateHistory()).toEqual(before)
    })
  })

  describe("percent bounds", () => {
    it("rejects a negative department allocation even when the total is 100", async () => {
      const admin = makeSuperAdmin()
      const before = await commissionService.getDepartments()

      await expect(
        commissionService.saveDepartmentAllocations(
          before.map((d, i) => ({ id: d.id, name: d.name, allocationPercent: i === 0 ? -5 : i === 1 ? 105 : 0 })),
          admin.id,
        ),
      ).rejects.toThrow(/between 0% and 100%/)
      expect((await commissionService.getDepartments()).map((d) => d.allocationPercent)).toEqual(
        before.map((d) => d.allocationPercent),
      )
    })

    it("rejects a negative or oversized rate and split", async () => {
      const admin = makeSuperAdmin()
      await expect(
        commissionService.createRate({ rateType: "POOL", percent: -1, effectiveFrom: "2027-01-01" }, admin.id),
      ).rejects.toThrow(/between 0% and 100%/)
      await expect(
        commissionService.createRate({ rateType: "POOL", percent: 101, effectiveFrom: "2027-01-01" }, admin.id),
      ).rejects.toThrow(/between 0% and 100%/)
      await expect(
        commissionService.saveSplitsForProjectType(
          "CP",
          [{ shareRole: "deal_owner", percent: -10 }, { shareRole: "closing_salesperson", percent: 110 }],
          admin.id,
        ),
      ).rejects.toThrow(/between 0% and 100%/)
    })
  })

  describe("saveDepartmentAllocations", () => {
    it("persists new allocation percentages that sum to 100", async () => {
      const admin = makeSuperAdmin()
      const departments = await commissionService.getDepartments()

      await commissionService.saveDepartmentAllocations(
        departments.map((d) => ({
          id: d.id,
          name: d.name,
          allocationPercent: d.name === "Sales" ? 60 : d.allocationPercent - 2.5,
        })),
        admin.id,
      )

      const updated = await commissionService.getDepartments()
      expect(updated.find((d) => d.name === "Sales").allocationPercent).toBe(60)
    })

    it("rejects a set that does not sum to 100 without writing anything", async () => {
      const admin = makeSuperAdmin()
      const before = await commissionService.getDepartments()

      await expect(
        commissionService.saveDepartmentAllocations([{ id: before[0].id, name: "Sales", allocationPercent: 60 }], admin.id),
      ).rejects.toThrow(/must sum to 100/)

      const after = await commissionService.getDepartments()
      expect(after).toEqual(before)
    })

    it("rejects a non-Super-Admin without writing anything", async () => {
      const regular = makeEmployee()
      const before = await commissionService.getDepartments()

      await expect(
        commissionService.saveDepartmentAllocations(
          before.map((d) => ({ id: d.id, name: d.name, allocationPercent: d.allocationPercent })),
          regular.id,
        ),
      ).rejects.toThrow(/Only a Super Admin/)

      expect(await commissionService.getDepartments()).toEqual(before)
    })
  })

  describe("getPositions / savePositionAllocations", () => {
    it("lists positions scoped to their department", async () => {
      const sales = makeCommissionDepartment({ name: "Sales Dept" })
      const ops = makeCommissionDepartment({ name: "Ops Dept" })
      makeCommissionPosition({ department_id: sales.id, name: "Account Executive", allocation_percent: 100 })
      makeCommissionPosition({ department_id: ops.id, name: "Ops Staff", allocation_percent: 100 })

      const positions = await commissionService.getPositions(sales.id)

      expect(positions).toEqual([
        expect.objectContaining({ name: "Account Executive", allocationPercent: 100, isManager: false }),
      ])
    })

    it("marks the manager position through the database, which logs it (#1903)", async () => {
      const calls = stubCommissionRpc()
      await commissionService.setManagerPosition("dept-1", "pos-1")
      await commissionService.setManagerPosition("dept-1", null)
      expect(calls.map((c) => [c.name, c.args])).toEqual([
        ["commission_set_manager_position", { p_department_id: "dept-1", p_position_id: "pos-1" }],
        ["commission_set_manager_position", { p_department_id: "dept-1", p_position_id: null }],
      ])
    })

    it("rejects a position set that does not sum to 100", async () => {
      const admin = makeSuperAdmin()
      const dept = makeCommissionDepartment({ name: "Ops Dept 2" })

      await expect(
        commissionService.savePositionAllocations(dept.id, [{ name: "Manager", allocationPercent: 60 }], admin.id),
      ).rejects.toThrow(/must sum to 100/)
    })

    it("rejects a non-Super-Admin without writing anything", async () => {
      const regular = makeEmployee()
      const dept = makeCommissionDepartment({ name: "Ops Dept 3" })
      makeCommissionPosition({ department_id: dept.id, name: "Manager", allocation_percent: 100 })
      const before = await commissionService.getPositions(dept.id)

      await expect(
        commissionService.savePositionAllocations(dept.id, [{ name: "Someone Else", allocationPercent: 100 }], regular.id),
      ).rejects.toThrow(/Only a Super Admin/)

      expect(await commissionService.getPositions(dept.id)).toEqual(before)
    })

    it("adds new positions and removes ones no longer in the saved set", async () => {
      const admin = makeSuperAdmin()
      const dept = makeCommissionDepartment({ name: "Ops Dept 4" })
      const toRemove = makeCommissionPosition({ department_id: dept.id, name: "Old Role", allocation_percent: 100 })

      await commissionService.savePositionAllocations(
        dept.id,
        [{ name: "New Role", allocationPercent: 100 }],
        admin.id,
      )

      const after = await commissionService.getPositions(dept.id)
      expect(after.map((p) => p.name)).toEqual(["New Role"])
      expect(after.find((p) => p.id === toRemove.id)).toBeUndefined()
    })
  })

  describe("isSalesDirector", () => {
    it("is true for an employee set as sales_director_id on any opportunity", async () => {
      const director = makeEmployee({ name: "Director" })
      makeOpportunity({ sales_director_id: director.id })

      expect(await commissionService.isSalesDirector(director.id)).toBe(true)
    })

    it("is false for an employee never set as a sales director", async () => {
      const regular = makeEmployee()

      expect(await commissionService.isSalesDirector(regular.id)).toBe(false)
    })

    // Issue #36 — this is an authorization check, not a report. A Scratch SOR
    // is drawn by whoever is at the canvas; naming somebody Sales Director on
    // one must not hand them the Commission Dashboard.
    it("is false for an employee who is only a sales director on a Scratch SOR", async () => {
      const director = makeEmployee({ name: "Scratch Director" })
      makeOpportunity({ sales_director_id: director.id, is_scratch: true })

      expect(await commissionService.isSalesDirector(director.id)).toBe(false)
    })

    // Issue #170/#171 — approving one Shopee order through the retail queue
    // must not hand the approver Commission Split write access.
    it("is false for an employee who is only a sales director on a Retail SOR", async () => {
      const director = makeEmployee({ name: "Retail Director" })
      makeOpportunity({ sales_director_id: director.id, is_retail: true })

      expect(await commissionService.isSalesDirector(director.id)).toBe(false)
    })
  })

  describe("saveSplitsForProjectType", () => {
    it("persists split percentages", async () => {
      const admin = makeSuperAdmin()

      await commissionService.saveSplitsForProjectType("CP", [{ shareRole: "deal_owner", percent: 100 }], admin.id)

      expect(await commissionService.getSplitsForProjectType("CP")).toEqual([{ shareRole: "deal_owner", percent: 100 }])
    })

    it("rejects a split set that does not sum to 100", async () => {
      const admin = makeSuperAdmin()

      await expect(
        commissionService.saveSplitsForProjectType("CP", [{ shareRole: "deal_owner", percent: 50 }], admin.id),
      ).rejects.toThrow(/must sum to 100/)
    })

    it("allows an opportunity's own Sales Director to edit", async () => {
      const director = makeEmployee({ name: "Director" })
      makeOpportunity({ sales_director_id: director.id })

      await expect(
        commissionService.saveSplitsForProjectType("CP", [{ shareRole: "deal_owner", percent: 100 }], director.id),
      ).resolves.not.toThrow()
    })

    it("rejects an ordinary salesperson who is not a Sales Director on any opportunity", async () => {
      const salesperson = makeEmployee({ has_sales_flow: true })

      await expect(
        commissionService.saveSplitsForProjectType("CP", [{ shareRole: "deal_owner", percent: 100 }], salesperson.id),
      ).rejects.toThrow(/Only a Sales Director or Super Admin/)
    })
  })

  describe("getCommissionDashboardData", () => {
    it("asks the database for the scope and period, and serves what it answers", async () => {
      const calls = stubCommissionRpc({ dashboard: { fullView: true, dealLedger: [] } })

      const dashboard = await commissionService.getCommissionDashboardData({
        scope: "FORECAST",
        dateFilter: { startDate: "2026-01-01", endDate: "2026-03-31" },
      })
      await commissionService.getCommissionDashboardData()

      expect(dashboard).toEqual({ fullView: true, dealLedger: [] })
      expect(calls.map((c) => c.args)).toEqual([
        { p_scope: "FORECAST", p_start: "2026-01-01", p_end: "2026-03-31" },
        { p_scope: "REALIZED", p_start: null, p_end: null },
      ])
    })
  })
})
