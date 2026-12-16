import { describe, expect, it } from "vitest"
import { db } from "@/test/db/store"
import { stubRpc } from "@/test/msw/server"
import {
  makeCommissionRate,
  makeCommissionSplit,
  makeEmployee,
  makeGroupTask,
  makeLwopLeave,
  makeOffsetLeave,
  makeOpportunity,
  makeOvertimeRequest,
  makeSilLeave,
  makeUndertimeRequest,
} from "@/test/factories"
import { fetchAllRows, PAGE_SIZE } from "@/lib/fetchAllRows"
import { supabase } from "@/lib/supabase"
import { opportunityService } from "./opportunityService"
import { commissionService } from "./commissionService"
import { purchasingDashboardService } from "./purchasingDashboardService"
import { silService } from "./silService"
import { offsetService } from "./offsetService"
import { lwopService } from "./lwopService"
import { groupTaskService } from "./groupTaskService"

/**
 * The server stops every list at 1,000 rows (supabase/config.toml `max_rows`)
 * and says nothing. These lists used to read once and quietly lose the rest.
 * Each test makes a little more than one page and expects every row back.
 */
const MORE_THAN_A_PAGE = PAGE_SIZE + 50

const times = (n, make) => Array.from({ length: n }, (_, i) => make(i))

describe("fetchAllRows", () => {
  it("reads every page, and each row once", async () => {
    times(MORE_THAN_A_PAGE, (i) => makeEmployee({ name: `Person ${i}` }))
    const total = db.rows("employees").length

    const rows = await fetchAllRows(() =>
      supabase.from("employees").select("id").order("id", { ascending: true }),
    )

    expect(rows).toHaveLength(total)
    expect(new Set(rows.map((r) => r.id)).size).toBe(total)
  })

  it("stops after one short page", async () => {
    makeEmployee()
    const rows = await fetchAllRows(() => supabase.from("employees").select("id").order("id"))
    expect(rows.length).toBeLessThan(PAGE_SIZE)
  })

  it("passes on a read error", async () => {
    await expect(fetchAllRows(() => supabase.from("no_such_table").select("id"))).rejects.toBeTruthy()
  })
})

describe("lists longer than one page", () => {
  it("SOR register, archived and deleted views", async () => {
    const owner = makeEmployee()
    times(MORE_THAN_A_PAGE, () => makeOpportunity({ registered_by: owner.id }))
    times(MORE_THAN_A_PAGE, () =>
      makeOpportunity({ registered_by: owner.id, archived_at: "2026-04-01T00:00:00Z" }),
    )
    times(MORE_THAN_A_PAGE, () => makeOpportunity({ registered_by: owner.id, is_deleted: true }))

    const live = await opportunityService.getOpportunities()
    expect(live).toHaveLength(MORE_THAN_A_PAGE * 2)
    expect(await opportunityService.getArchivedOpportunities()).toHaveLength(MORE_THAN_A_PAGE)
    expect(await opportunityService.getDeletedOpportunities(owner.id)).toHaveLength(MORE_THAN_A_PAGE)
    expect(await opportunityService.getDeletedOpportunities(null, { isSuperAdmin: true })).toHaveLength(
      MORE_THAN_A_PAGE,
    )
    expect(await opportunityService.getDeletedOpportunities(null)).toEqual([])
  })

  it("Retail tab", async () => {
    const owner = makeEmployee()
    times(MORE_THAN_A_PAGE, () => makeOpportunity({ registered_by: owner.id, is_retail: true }))
    expect(await opportunityService.getRetailOpportunities()).toHaveLength(MORE_THAN_A_PAGE)
  })

  it("Commission dashboard counts every deal", async () => {
    makeCommissionRate({ rate_type: "VAT", percent: 12, effective_from: "2000-01-01" })
    makeCommissionRate({ rate_type: "WITHHOLDING", percent: 8, effective_from: "2000-01-01" })
    makeCommissionRate({ rate_type: "POOL", percent: 1, effective_from: "2000-01-01" })
    makeCommissionSplit({ project_type: "SSP", share_role: "deal_owner", percent: 100 })
    const owner = makeEmployee()
    times(MORE_THAN_A_PAGE, (i) =>
      makeOpportunity({
        sales_reference: `S0${String(i).padStart(4, "0")}`,
        registered_by: owner.id,
        deal_owner_id: owner.id,
        project_type: "SSP",
        status: "AWARDED",
        contract_date: "2026-01-10",
        expected_value: 1000,
      }),
    )
    const dashboard = await commissionService.getCommissionDashboardData({ scope: "REALIZED" })
    expect(dashboard.wonDealsCount).toBe(MORE_THAN_A_PAGE)
    expect(dashboard.totalContractValue).toBe(MORE_THAN_A_PAGE * 1000)
  })

  it("Purchasing Dashboard", async () => {
    const rows = times(MORE_THAN_A_PAGE, (i) => ({ target_id: `t${i}`, grp: "not_checked" }))
    stubRpc("purchasing_dashboard_rows", () => rows)
    expect(await purchasingDashboardService.rows()).toHaveLength(MORE_THAN_A_PAGE)
  })

  it("HR time off for a long period", async () => {
    const employee = makeEmployee({ sil_hours_balance: 40, offset_hours_balance: 40 })
    const on = (i) => ({ employee_id: employee.id, date: `2026-0${(i % 9) + 1}-10` })
    times(MORE_THAN_A_PAGE, (i) => makeSilLeave(on(i)))
    times(MORE_THAN_A_PAGE, (i) => makeOffsetLeave(on(i)))
    times(MORE_THAN_A_PAGE, (i) => makeOvertimeRequest(on(i)))
    times(MORE_THAN_A_PAGE, (i) => makeUndertimeRequest(on(i)))
    times(MORE_THAN_A_PAGE, (i) => makeLwopLeave(on(i)))

    const year = ["2026-01-01", "2027-01-01"]
    expect(await silService.getAllSilLeaves(...year)).toHaveLength(MORE_THAN_A_PAGE)
    expect(await offsetService.getAllOffsetLeaves(...year)).toHaveLength(MORE_THAN_A_PAGE)
    expect(await offsetService.getAllOvertimeRequests(...year)).toHaveLength(MORE_THAN_A_PAGE)
    expect(await offsetService.getAllUndertimeRequests(...year)).toHaveLength(MORE_THAN_A_PAGE)
    expect(await lwopService.getAllLwopLeaves(...year)).toHaveLength(MORE_THAN_A_PAGE)
  })

  it("Group tasks keep a person's older task", async () => {
    const me = makeEmployee()
    const mine = makeGroupTask({ created_by: me.id, created_at: "2025-01-01T00:00:00Z" })
    const others = makeEmployee()
    times(MORE_THAN_A_PAGE, () =>
      makeGroupTask({ created_by: others.id, created_at: "2026-06-01T00:00:00Z" }),
    )

    const list = await groupTaskService.getGroupTasks(me.id, false, false)
    expect(list.map((t) => t.id)).toContain(mine.id)
  })
})
