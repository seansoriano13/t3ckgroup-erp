import { describe, expect, it } from "vitest"
import { db } from "@/test/db/store"
import { stubRpc } from "@/test/msw/server"
import {
  makeCommissionRate,
  makeCommissionSplit,
  makeEmployee,
  makeFlowSnapshot,
  makeFlowStage,
  makeGroupTask,
  makeLwopLeave,
  makeOffsetLeave,
  makeOpportunity,
  makeOvertimeRequest,
  makeSaleType,
  makeSalesFlow,
  makeSilLeave,
  makeStageCondition,
  makeTask,
  makeUndertimeRequest,
} from "@/test/factories"
import { fetchAllRows, fetchAllRowsIn, ID_CHUNK, PAGE_SIZE } from "@/lib/fetchAllRows"
import { supabase } from "@/lib/supabase"
import { opportunityService } from "./opportunityService"
import { commissionService } from "./commissionService"
import { purchasingDashboardService } from "./purchasingDashboardService"
import { silService } from "./silService"
import { offsetService } from "./offsetService"
import { lwopService } from "./lwopService"
import { groupTaskService } from "./groupTaskService"
import { calendarService } from "./calendarService"
import { groupTaskTemplateService } from "./groupTaskTemplateService"
import { purchaseRequestService } from "./purchaseRequestService"
import { canvassService } from "./canvassService"
import { costingMatrixService } from "./costingMatrixService"
import { readIpasStatusFacts, readWorkedOn } from "./ipasStatusFacts"
import { orderMonitoringService } from "./orderMonitoringService"
import { transmittalService } from "./transmittalService"
import { readSection3Signoffs } from "./ipasSection3Signoffs"
import { deliveryDeadlineService } from "./deliveryDeadlineService"
import { ipasService } from "./ipasService"
import { taskApprovalEngine } from "./tasks/taskApprovalEngine"

/**
 * The server stops every list at 1,000 rows (supabase/config.toml `max_rows`)
 * and says nothing. These lists used to read once and quietly lose the rest.
 * Each test makes a little more than one page and expects every row back.
 */
const MORE_THAN_A_PAGE = PAGE_SIZE + 50

const times = (n, make) => Array.from({ length: n }, (_, i) => make(i))

/** An IPAS row the fake database accepts. */
const seedIpas = (i, extra = {}) =>
  db.seed("ipas", {
    number: `TGIPAS_${9000 + i}`,
    po_number: `P0${5000 + i}`,
    priority: "high",
    source: "local",
    purpose: "inventory",
    odoo_copy: {},
    ...extra,
  })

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

  it("Calendar month with more than 1,000 entries", async () => {
    const rows = times(MORE_THAN_A_PAGE, () => ({ kind: "OVERTIME", id: crypto.randomUUID(), manila_date: "2026-08-03" }))
    stubRpc("calendar_entries", () => rows)
    expect(await calendarService.fetchEntries({ from: "2026-07-26", to: "2026-09-05" })).toHaveLength(MORE_THAN_A_PAGE)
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

  it("Order Monitoring with more IPAS than fit in one request", async () => {
    // Enough IPAS that their ids no longer fit in one address, and past one page.
    const ids = times(MORE_THAN_A_PAGE, (i) => seedIpas(i).id)
    stubRpc("ipas_sor_headers", () => [])
    stubRpc("sor_delivery_deadlines", () => [])

    const rows = await orderMonitoringService.list({ today: new Date("2026-12-16T04:00:00Z") })
    expect(rows).toHaveLength(MORE_THAN_A_PAGE)
    expect(new Set(rows.map((row) => row.id))).toEqual(new Set(ids))
  })

  it("Transmittals list", async () => {
    const preparer = makeEmployee()
    times(MORE_THAN_A_PAGE, (i) =>
      db.seed("transmittals", { number: `TR-${i}`, prepared_by: preparer.id, origin: "purchasing", entity: "T3ck Trading", priority: "medium", state: "draft" }),
    )
    expect(await transmittalService.list()).toHaveLength(MORE_THAN_A_PAGE)
  })

  it("the Transmittals of a long order list", async () => {
    const preparer = makeEmployee()
    const ids = times(300, (i) => seedIpas(i).id)
    for (const ipasId of ids) {
      const slip = db.seed("transmittals", { number: `TR-${ipasId}`, prepared_by: preparer.id, origin: "purchasing", entity: "T3ck Trading", priority: "medium", state: "closed" })
      db.seed("transmittal_lines", { transmittal_id: slip.id, ipas_id: ipasId, kind: "po_line", position: 1, odoo_po_line_id: 1, description: "Item", unit: "Unit", quantity: 1 })
    }
    const byIpas = await transmittalService.forOrders(ids)
    expect(byIpas.size).toBe(ids.length)
    expect(ids.every((id) => byIpas.get(id).length === 1)).toBe(true)
  })

  it("section 3 sign-offs of a long order list", async () => {
    const signer = makeEmployee()
    const ids = times(300, (i) => seedIpas(i).id)
    // Four sign-offs each (two of them section 3): past one page in all.
    for (const ipasId of ids) {
      for (const section of [1, 6]) {
        for (const role of ["prepared", "approved"]) {
          db.seed("ipas_signoffs", { ipas_id: ipasId, section, role, signed_by: signer.id })
        }
      }
    }
    expect((await readSection3Signoffs(ids)).approved.size).toBe(ids.length)
    expect((await readSection3Signoffs()).approved.size).toBe(ids.length)
  })

  it("delivery deadlines of a long order list", async () => {
    const ids = times(MORE_THAN_A_PAGE, () => crypto.randomUUID())
    stubRpc("sor_delivery_deadlines", (args) =>
      args.p_opportunity_ids.map((id) => ({ opportunity_id: id, due_at: "2026-12-20T00:00:00Z", days: 5 })),
    )
    expect((await deliveryDeadlineService.forSors(ids)).size).toBe(MORE_THAN_A_PAGE)
  })

  it("sign-offs waiting on someone, when open IPAS carry many sign-offs", async () => {
    const approver = makeEmployee()
    const preparer = makeEmployee()
    db.seed("ipas_signer_lists", { list_key: "s1_approved", employee_id: approver.id })
    // 560 open IPAS with section 1 done (two sign-offs each, 1,120 rows), so the
    // rows pass one page before the one IPAS still waiting.
    const done = times(560, (i) => seedIpas(i).id)
    for (const ipasId of done) {
      for (const role of ["prepared", "approved"]) {
        db.seed("ipas_signoffs", { ipas_id: ipasId, section: 1, role, signed_by: preparer.id })
      }
    }
    const waiting = seedIpas(999)
    db.seed("ipas_signoffs", { ipas_id: waiting.id, section: 1, role: "prepared", signed_by: preparer.id })

    const queue = await ipasService.pendingSignoffsFor(approver.id)
    expect(queue.map((entry) => entry.ipasId)).toEqual([waiting.id])
  })
  it("moving every SOR of a flow up to a new version", async () => {
    const saleType = makeSaleType()
    const flow = makeSalesFlow({ sale_type_id: saleType.id })
    const stage = makeFlowStage({ flow_id: flow.id })
    const v1 = makeFlowSnapshot({ flow_id: flow.id })
    const v2 = makeFlowSnapshot({ flow_id: flow.id })
    const owner = makeEmployee()
    const ids = times(MORE_THAN_A_PAGE, (i) =>
      makeOpportunity({
        registered_by: owner.id,
        sale_type_id: saleType.id,
        flow_stage_id: stage.id,
        flow_snapshot_id: v1.id,
        sales_reference: `S${String(i).padStart(5, "0")}`,
      }).id,
    )

    expect(await opportunityService.countOpportunitiesOnFlow(flow.id)).toBe(MORE_THAN_A_PAGE)
    expect(await opportunityService.countOpportunitiesOnFlowMajor(flow.id, v1.version)).toBe(MORE_THAN_A_PAGE)
    expect((await opportunityService.getVersionMoveOffer(v2.id)).count).toBe(MORE_THAN_A_PAGE)
    const offered = await opportunityService.listOpportunitiesEligibleForVersionMove(v2.id)
    expect(new Set(offered.map((sor) => sor.id))).toEqual(new Set(ids))
    const preview = await opportunityService.previewVersionUpdate(ids, v2.id)
    expect(preview.lines).toEqual([])
  })
  it("HR's pending lists for every kind of time off, past 1000 rows", async () => {
    const filer = makeEmployee({ sil_hours_balance: 100000, offset_hours_balance: 100000 })
    const pending = { status: "PENDING", head_status: "APPROVED", employee_id: filer.id }
    times(MORE_THAN_A_PAGE, () => makeSilLeave(pending))
    times(MORE_THAN_A_PAGE, () => makeLwopLeave(pending))
    times(MORE_THAN_A_PAGE, () => makeOffsetLeave(pending))
    times(MORE_THAN_A_PAGE, () => makeOvertimeRequest(pending))
    times(MORE_THAN_A_PAGE, () => makeUndertimeRequest(pending))

    expect(await silService.getAllPendingSilLeaves()).toHaveLength(MORE_THAN_A_PAGE)
    expect(await lwopService.getAllPendingLwopLeaves()).toHaveLength(MORE_THAN_A_PAGE)
    expect(await offsetService.getAllPendingOffsetLeaves()).toHaveLength(MORE_THAN_A_PAGE)
    expect(await offsetService.getAllPendingOvertimeRequests()).toHaveLength(MORE_THAN_A_PAGE)
    expect(await offsetService.getAllPendingUndertimeRequests()).toHaveLength(MORE_THAN_A_PAGE)
  })

  it("My SORs for someone on hundreds of SORs", async () => {
    const me = makeEmployee()
    // The first one is archived, so it leaves the list.
    const ids = times(300, (i) =>
      makeOpportunity({
        registered_by: me.id,
        deal_owner_id: me.id,
        ...(i === 0 && { archived_at: "2026-12-01T00:00:00Z" }),
      }).id,
    )
    stubRpc("sor_my_deal_team_sor_ids", () => ids)
    stubRpc("sor_my_sors_facets", () => [])
    stubRpc("sor_locked_summaries", () => [])

    const rows = await opportunityService.getMySors(me.id)
    expect(new Set(rows.map((row) => row.opportunityId))).toEqual(new Set(ids.slice(1)))
  })

  it("My SORs names the Stage of each call-in for someone called into hundreds of SORs", async () => {
    const me = makeEmployee()
    const owner = makeEmployee()
    const saleType = makeSaleType()
    const flow = makeSalesFlow({ sale_type_id: saleType.id })
    const stage = makeFlowStage({ flow_id: flow.id, name: "Bidding" })
    const ids = times(250, () => {
      const sor = makeOpportunity({ registered_by: owner.id, flow_stage_id: stage.id })
      const visit =
        db.rows("sor_stage_visits").find((v) => v.opportunity_id === sor.id) ??
        db.seed("sor_stage_visits", { opportunity_id: sor.id, flow_stage_id: stage.id, sequence: 1, entered_at: "2026-12-01T00:00:00Z" })
      db.seed("sor_stage_participants", { opportunity_id: sor.id, employee_id: me.id, source: "assignment", opened_visit_id: visit.id, until_rule: "stage_left" })
      return sor.id
    })
    stubRpc("sor_my_deal_team_sor_ids", () => [])
    stubRpc("sor_my_sors_facets", () => [])
    stubRpc("sor_locked_summaries", () => [])

    const rows = await opportunityService.getMySors(me.id)
    expect(rows).toHaveLength(ids.length)
    const names = rows.flatMap((row) => row.windows.map((w) => w.calledInAtStageName))
    expect(new Set(names)).toEqual(new Set(["Bidding"]))
  })

  it("blocked deals on a register of hundreds of moving SORs", async () => {
    const saleType = makeSaleType()
    const flow = makeSalesFlow({ sale_type_id: saleType.id })
    const stage = makeFlowStage({ flow_id: flow.id })
    makeStageCondition({ stage_id: stage.id, kind: "tickbox", label: "Bid documents sent" })
    const snapshot = makeFlowSnapshot({ flow_id: flow.id })
    const owner = makeEmployee()
    const deals = times(300, () =>
      makeOpportunity({
        registered_by: owner.id,
        sale_type_id: saleType.id,
        flow_snapshot_id: snapshot.id,
        flow_stage_id: stage.id,
      }),
    )

    const blocked = await opportunityService.getBlockedDeals(deals)
    expect(Object.keys(blocked)).toHaveLength(deals.length)
  })
  it("a bulk grade of hundreds of tasks still tells each person", async () => {
    const people = times(3, () => makeEmployee())
    const taskIds = times(300, (i) => makeTask({ logged_by: people[i % 3].id }).id)
    stubRpc("approval_answer_many", (args) => args.p_items.map((item) => ({ record: item.record, ok: true })))

    await taskApprovalEngine.gradeMany(taskIds, { grade: 5, remarks: null, adminId: makeEmployee().id })
    const told = db.rows("notifications").filter((n) => n.type === "TASK_GRADED")
    expect(new Set(told.map((n) => n.recipient_id))).toEqual(new Set(people.map((p) => p.id)))
  })
})

describe("fetchAllRowsIn", () => {
  it("sends the ids a chunk at a time and reads each chunk in pages", async () => {
    const ids = times(MORE_THAN_A_PAGE, (i) => makeEmployee({ name: `Person ${i}` }).id)
    const rows = await fetchAllRowsIn([...ids, ids[0], null], (chunk) => {
      expect(chunk.length).toBeLessThanOrEqual(ID_CHUNK)
      return supabase.from("employees").select("id").in("id", chunk).order("id")
    })
    expect(new Set(rows.map((row) => row.id))).toEqual(new Set(ids))
    expect(rows).toHaveLength(ids.length)
  })
})
