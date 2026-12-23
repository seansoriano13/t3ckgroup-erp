import { describe, expect, it } from "vitest"
import { supabase } from "@/lib/supabase"
import { db } from "@/test/db/store"
import { makeCompany, makeEmployee, makeLeaveCategory, makeOpportunity, makeOpportunityItem, makeTask } from "@/test/factories"
import { YEARLY_MODULES, buildYearlyModule } from "../../supabase/functions/_shared/yearlyRecord.ts"

// #1847: what each Excel file of a yearly record holds, for a small year.

const IN_2026 = "2026-05-10T02:00:00Z"
const IN_2025 = "2025-05-10T02:00:00Z"

/** A file's sheet as objects keyed by its column headings. */
const read = async (key, sheetName) => {
  const { sheets } = await buildYearlyModule(supabase, key, 2026)
  const sheet = sheetName ? sheets.find((s) => s.sheetName === sheetName) : sheets[0]
  return sheet.rows.map((row) => Object.fromEntries(sheet.header.map((heading, i) => [heading, row[i]])))
}

const person = () => makeEmployee({ name: "Person A" })

describe("the yearly record's files", () => {
  it("has a file for every module in the spec", () => {
    expect(YEARLY_MODULES.map((m) => m.name)).toEqual([
      "SORs", "S0 Evaluations", "Purchase Requests", "Canvasses", "IPAS", "Transmittals",
      "Tasks", "Group Tasks", "Time off and overtime", "Activities",
    ])
  })

  it("counts a year by creation, in Manila time", async () => {
    for (const [task_description, created_at] of [
      ["before", "2025-12-31T15:59:59Z"],
      ["first", "2025-12-31T16:00:00Z"],
      ["last", "2026-12-31T15:59:59Z"],
      ["after", "2026-12-31T16:00:00Z"],
    ]) {
      makeTask({ task_description, created_at })
    }
    const rows = await read("tasks")
    expect(rows.map((r) => r["Task description"])).toEqual(["first", "last"])
    expect(rows[0].Created).toBe("2026-01-01 00:00")
  })

  it("is complete past the 1,000 rows one read gives", async () => {
    const author = person()
    const category = makeTask({ created_at: IN_2025, logged_by: author.id }).category_id
    for (let i = 0; i < 2003; i += 1) makeTask({ logged_by: author.id, category_id: category, created_at: IN_2026 })
    const { counts } = await buildYearlyModule(supabase, "tasks", 2026)
    expect(counts).toEqual({ Tasks: 2003 })
  })

  it("leaves out deleted Tasks and shows people by name", async () => {
    const author = person()
    makeTask({ logged_by: author.id, status: "DELETED", created_at: IN_2026 })
    makeTask({ logged_by: author.id, priority: "HIGH", created_at: IN_2026 })
    const rows = await read("tasks")
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ "Submitted by": "Person A", Priority: "High" })
  })

  it("leaves out deleted and test SORs, keeps retail and archived ones, and lists their items", async () => {
    const owner = person()
    const kept = makeOpportunity({ deal_owner_id: owner.id, client_name: "Client A", created_at: IN_2026, status: "AWARDED", sales_reference: "S00002" })
    makeOpportunityItem(kept.id, { product_name: "Item A", quantity: 3 })
    makeOpportunity({ is_retail: true, client_name: "Client B", created_at: IN_2026 })
    makeOpportunity({ archived_at: IN_2026, client_name: "Client C", created_at: IN_2026 })
    makeOpportunity({ is_deleted: true, created_at: IN_2026 })
    makeOpportunity({ is_scratch: true, created_at: IN_2026 })
    db.seed("crm_lead_sources", { value: "REPEAT_CLIENT", label: "Repeat Client" })
    makeOpportunity({ client_name: "Client D", lead_source: "REPEAT_CLIENT", created_at: IN_2026 })

    const rows = await read("sors")
    expect(rows.map((r) => r.Client).sort()).toEqual(["Client A", "Client B", "Client C", "Client D"])
    expect(rows.find((r) => r.Client === "Client A")).toMatchObject({ "Deal owner": "Person A", Stage: "Awarded", Retail: "No" })
    expect(rows.find((r) => r.Client === "Client D")["Lead source"]).toBe("Repeat Client")
    expect(await read("sors", "Items")).toMatchObject([{ Product: "Item A", Quantity: 3 }])
  })

  it("holds S0 Evaluations with their lines and components", async () => {
    const sor = makeOpportunity({ sales_reference: "S00001", created_at: IN_2025 })
    const matrix = db.seed("costing_matrices", { opportunity_id: sor.id, created_at: IN_2026 })
    const line = db.seed("costing_tender_lines", { matrix_id: matrix.id, position: 1, tender_specification: "Spec A", quantity: 2 })
    db.seed("costing_tender_line_prices", { tender_line_id: line.id, abc_unit: 100 })
    const part = db.seed("costing_components", {
      tender_line_id: line.id, position: 1, name: "Part A", status: "source_out", availability: "for_order", source: "import",
    })
    db.seed("costing_component_costs", { component_id: part.id, acquire_unit: 40 })
    const scratch = makeOpportunity({ is_scratch: true })
    db.seed("costing_matrices", { opportunity_id: scratch.id, created_at: IN_2026 })

    expect(await read("s0_evaluations")).toMatchObject([{ S0: "S00001" }])
    expect(await read("s0_evaluations", "Lines")).toMatchObject([{ "Tender specification": "Spec A", "ABC unit price": 100 }])
    expect(await read("s0_evaluations", "Components")).toMatchObject([
      { Component: "Part A", "Acquire unit cost": 40, Status: "Source Out", Availability: "For Order", Source: "Import" },
    ])
  })

  it("holds Purchase Requests and Canvasses, without deleted requests", async () => {
    const buyer = person()
    const type = db.seed("purchase_request_types", { label: "Direct", sort: 1 })
    const request = db.seed("purchase_requests", { type_id: type.id, pr_number: "PR-1", title: "Gear", buyer_id: buyer.id, created_at: IN_2026 })
    const item = db.seed("purchase_request_items", { request_id: request.id, name: "Rope", source: "new", quantity: 5, requested_by: buyer.id, status: "to_purchase" })
    const gone = db.seed("purchase_requests", { type_id: type.id, pr_number: "PR-2", title: "Old", deleted_at: IN_2026, created_at: IN_2026 })
    const canvass = db.seed("request_canvasses", { request_id: request.id, number: "CV-1", canvasser_id: buyer.id, created_at: IN_2026 })
    db.seed("request_canvasses", { request_id: gone.id, number: "CV-2", created_at: IN_2026 })
    const supplier = db.seed("request_canvass_suppliers", { canvass_id: canvass.id, supplier_name: "Supplier A", currency: "PHP" })
    const quote = db.seed("request_canvass_quotes", { canvass_id: canvass.id, supplier_id: supplier.id, item_id: item.id })
    db.seed("request_canvass_quote_prices", { quote_id: quote.id, unit_price: 12 })
    db.seed("request_canvass_winners", { item_id: item.id, supplier_id: supplier.id })

    expect(await read("purchase_requests")).toMatchObject([{ Request: "PR-1", Type: "Direct", Buyer: "Person A" }])
    expect(await read("purchase_requests", "Items")).toMatchObject([{ Product: "Rope", Quantity: 5, Status: "To purchase" }])
    expect(await read("canvasses")).toMatchObject([{ Canvass: canvass.number, Request: "PR-1", Canvasser: "Person A", Suppliers: 1 }])
    expect(await read("canvasses", "Prices")).toMatchObject([{ Supplier: "Supplier A", Product: "Rope", "Unit price": 12, Winner: "Yes" }])
  })

  it("holds IPAS with their payments and charges, whenever those were recorded", async () => {
    const author = person()
    const method = db.seed("ipas_options", { list: "payment_method", label: "Bank transfer", sort: 1 })
    const kind = db.seed("ipas_options", { list: "charge_kind", label: "Duties", sort: 1 })
    const ipas = db.seed("ipas", {
      number: "IPAS-1", po_number: "P00001", source: "local", purpose: "supplies", priority: "high", created_by: author.id, created_at: IN_2026,
      odoo_copy: { po: { currency: "PHP", amount_total: 500, company: "Company A" }, supplier: { name: "Supplier A" } },
      odoo_fetched_at: IN_2026,
    })
    db.seed("ipas_payments", { ipas_id: ipas.id, kind: "down_payment", paid_on: "2027-01-05", amount: 200, method_id: method.id })
    db.seed("ipas_charges", { ipas_id: ipas.id, kind_id: kind.id, amount_php: 30 })

    expect(await read("ipas")).toMatchObject([{ "IPAS No.": "IPAS-1", Supplier: "Supplier A", Amount: 500, Source: "Local", State: "Open" }])
    expect(await read("ipas", "Payments")).toMatchObject([{ "IPAS No.": "IPAS-1", Kind: "Down payment", Amount: 200, Method: "Bank transfer" }])
    expect(await read("ipas", "Charges")).toMatchObject([{ Charge: "Duties", "Amount (PHP)": 30 }])
  })

  it("holds Transmittals with their lines", async () => {
    const author = person()
    const slip = db.seed("transmittals", { number: "TG03-1", origin: "other", origin_other: "Depot", priority: "high", entity: "Company A", prepared_by: author.id, created_at: IN_2026 })
    db.seed("transmittal_lines", { transmittal_id: slip.id, position: 1, kind: "typed", description: "Box", quantity: 4, wh_rating: "gc" })

    expect(await read("transmittals")).toMatchObject([{ TG03: "TG03-1", Origin: "Depot", State: "Draft", Lines: 1, "Prepared by": "Person A" }])
    expect(await read("transmittals", "Lines")).toMatchObject([{ Description: "Box", Quantity: 4, "Warehouse rating": "GC" }])
  })

  it("holds Group Tasks with their members", async () => {
    const author = person()
    const task = db.seed("committee_tasks", { title: "Fair", created_by: author.id, status: "HR_VERIFIED", created_at: IN_2026 })
    db.seed("committee_task_members", { committee_task_id: task.id, employee_id: author.id, task_description: "Booth", status: "DONE" })

    expect(await read("group_tasks")).toMatchObject([{ Title: "Fair", "Created by": "Person A", Status: "HR verified" }])
    expect(await read("group_tasks", "Members")).toMatchObject([{ "Group Task": "Fair", Member: "Person A", "Task description": "Booth" }])
  })

  it("puts every kind of time off and overtime in one list", async () => {
    const who = person()
    const company = makeCompany({ name: "Company A" })
    const category = makeLeaveCategory({ label: "Sick Leave" })
    const base = { employee_id: who.id, date: "2026-05-11", hours: 8, reason: "r", created_at: IN_2026 }
    db.seed("sil_leaves", { ...base, category_id: category.id, company_id: company.id, status: "REJECTED" })
    db.seed("offset_leaves", base)
    db.seed("lwop_leaves", base)
    db.seed("overtime_requests", base)
    db.seed("undertime_requests", { ...base, actual_start_time: "08:00:00", actual_end_time: "15:00:00" })

    const rows = await read("time_off_overtime")
    expect(rows.map((r) => r.Type).sort()).toEqual(["LWOP", "Offset", "Overtime", "SIL", "Undertime"])
    expect(rows.find((r) => r.Type === "SIL")).toMatchObject({
      Employee: "Person A", Company: "Company A", Category: "Sick Leave", Status: "Declined", Date: "2026-05-11", Hours: 8,
    })
    expect(rows.find((r) => r.Type === "Undertime")).toMatchObject({ "Start time": "08:00", "End time": "15:00" })
  })

  it("holds Activities under the names HR gave their types, without replaced series dates", async () => {
    const lead = person()
    const base = { applicant_id: lead.id, facilitator_id: lead.id, starts_at: IN_2026, ends_at: "2026-05-10T03:00:00Z", created_at: IN_2026 }
    const series = db.seed("activity_series", { filed_by: lead.id, unit: "week", starts_on: "2026-05-10" })
    const activity = db.seed("meeting_requests", { ...base, purpose: "Planning", activity_type: "EVENT", status: "APPROVED" })
    db.seed("meeting_request_participants", { request_id: activity.id, employee_id: lead.id })
    db.seed("meeting_requests", {
      ...base, purpose: "Old date", activity_type: "EVENT", status: "CANCELLED",
      series_id: series.id, cancel_reason: "Replaced when the series was changed",
    })
    db.seed("activity_type_settings", { activity_type: "EVENT", name: "Company Event", color: "plum", who_files: "HEADS" })

    expect(await read("activities")).toMatchObject([
      { Type: "Company Event", Purpose: "Planning", Lead: "Person A", Participants: "Person A", Approval: "Approved", Starts: "2026-05-10 10:00" },
    ])
  })
})
