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
import { groupTaskTemplateService } from "./groupTaskTemplateService"
import { purchaseRequestService } from "./purchaseRequestService"
import { canvassService } from "./canvassService"
import { costingMatrixService } from "./costingMatrixService"
import { readIpasStatusFacts, readWorkedOn } from "./ipasStatusFacts"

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

  it("Purchase Requests list", async () => {
    const rows = times(MORE_THAN_A_PAGE, () => ({ id: crypto.randomUUID(), item_count: 1, open_count: 1 }))
    stubRpc("purchase_request_queue", () => rows)
    expect(await purchaseRequestService.listQueue()).toHaveLength(MORE_THAN_A_PAGE)
  })

  it("Canvasses list", async () => {
    const rows = times(MORE_THAN_A_PAGE, (i) => ({ id: crypto.randomUUID(), number: `C${i}` }))
    stubRpc("canvass_list", () => rows)
    expect(await canvassService.list()).toHaveLength(MORE_THAN_A_PAGE)
  })

  it("Group task template use counts every task", async () => {
    const owner = makeEmployee()
    const template = db.seed("group_task_templates", { name: "Monthly check", created_by: owner.id })
    times(MORE_THAN_A_PAGE, () => makeGroupTask({ created_by: owner.id, template_id: template.id }))
    const stats = await groupTaskTemplateService.getUsageStats()
    expect(stats[template.id].count).toBe(MORE_THAN_A_PAGE)
  })

  it("IPAS list facts for a long list", async () => {
    const signer = makeEmployee()
    const ids = times(300, (i) =>
      db.seed("ipas", {
        number: `TGIPAS_${9000 + i}`,
        po_number: `P0${5000 + i}`,
        priority: "high",
        source: "local",
        purpose: "inventory",
        odoo_copy: {},
      }).id,
    )
    // Four sign-offs each: 1,200 rows, past one page.
    for (const ipasId of ids) {
      for (const section of [1, 6]) {
        for (const role of ["prepared", "approved"]) {
          db.seed("ipas_signoffs", { ipas_id: ipasId, section, role, signed_by: signer.id })
        }
      }
    }
    stubRpc("ipas_worked_on", (args) => args.p_ipas_ids)
    const facts = await readIpasStatusFacts(ids)
    expect(facts.section1Started.size).toBe(ids.length)
    expect(facts.section3Approved.size).toBe(ids.length)

    const many = times(MORE_THAN_A_PAGE, () => crypto.randomUUID())
    expect((await readWorkedOn(many)).size).toBe(MORE_THAN_A_PAGE)
  })

  it("Costing Matrix, standalone and Technical lists", async () => {
    stubRpc("costing_matrix_page", () =>
      times(MORE_THAN_A_PAGE, () => ({ opportunity_id: crypto.randomUUID(), project_title: "P" })),
    )
    stubRpc("costing_standalone_page", () =>
      times(MORE_THAN_A_PAGE, () => ({ matrix_id: crypto.randomUUID(), s0_number: "S00001" })),
    )
    stubRpc("costing_technical_list", () =>
      times(MORE_THAN_A_PAGE, () => ({ opportunity_id: crypto.randomUUID(), project_title: "P" })),
    )
    expect(await costingMatrixService.matrixPage()).toHaveLength(MORE_THAN_A_PAGE)
    expect(await costingMatrixService.standalonePage()).toHaveLength(MORE_THAN_A_PAGE)
    expect(await costingMatrixService.technicalList()).toHaveLength(MORE_THAN_A_PAGE)
  })
})
