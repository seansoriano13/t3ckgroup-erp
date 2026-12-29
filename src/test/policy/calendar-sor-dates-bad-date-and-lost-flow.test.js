/**
 * The Calendar's SOR_DATE entries (ADR 0037): an impossible date on one SOR must not break the Calendar for the
 * others, and an SOR on a Sales Flow gives no dates once it is Lost, though its status never changes.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"

const svc = () => serviceClient()
const DAY = "2033-05-12"
const AWARD = "2033-05-18"
const stages = {}
const sorIds = []
let saleTypeId, flowId, snapshotId, fieldId

const ok = async (query, what) => {
    const { data, error } = await query
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}
const insert = async (table, row) => (await ok(svc().from(table).insert(row).select("id").single(), table)).id

/** An SOR on the published flow's first Stage, with `value` typed in its date Stage Field. */
const flowSor = async (value) => {
    const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, saleTypeId, flowStageId: stages.open })
    sorIds.push(id)
    await ok(svc().from("sales_opportunities").update({ flow_snapshot_id: snapshotId }).eq("id", id), "snapshot link")
    const visit = await ok(svc().from("sor_stage_visits").select("id").eq("opportunity_id", id).single(), "visit")
    await ok(svc().from("sor_stage_field_values").insert({ opportunity_id: id, stage_visit_id: visit.id, field_id: fieldId, value }), "field value")
    return id
}

/** [label, day] of each SOR_DATE entry of one SOR, as the Deal Owner sees the month. */
const datesOf = async (sorId) => {
    const client = await clientFor("dealOwner")
    const rows = await ok(client.rpc("calendar_entries", { p_from: "2033-05-01", p_to: "2033-05-31", p_include_pending: false }), "calendar_entries")
    return rows.filter((r) => r.kind === "SOR_DATE" && r.group_id === sorId).map((r) => [r.details.field_label, r.manila_date]).sort()
}

beforeAll(async () => {
    await ensureCastLoaded()
    saleTypeId = await insert("sale_types", { name: `${MARKER} Calendar Dates` })
    flowId = await insert("sales_flows", { sale_type_id: saleTypeId })
    const defs = [
        { key: "open", name: `${MARKER} Open`, sort_order: 10, is_terminal: false, terminal_outcome: null },
        { key: "lost", name: `${MARKER} Lost`, sort_order: 20, is_terminal: true, terminal_outcome: "lost" },
    ]
    for (const { key, ...stage } of defs) stages[key] = await insert("flow_stages", { flow_id: flowId, ...stage })
    fieldId = await insert("flow_stage_fields", {
        stage_id: stages.open, label: "Release day", source: "custom", field_type: "date", is_required: false, show_on_calendar: true,
    })
    snapshotId = await insert("flow_snapshots", {
        flow_id: flowId,
        version: 1,
        snapshot_data: { stages: defs.map(({ key, ...stage }) => ({ id: stages[key], ...stage })), edges: [], stageFields: [] },
        created_by: ids.dealOwner,
    })
})

afterAll(async () => {
    await svc().from("sor_stage_field_values").delete().in("opportunity_id", sorIds)
    await svc().from("sales_opportunity_logs").delete().in("opportunity_id", sorIds)
    await svc().from("sales_opportunities").delete().in("id", sorIds)
    await svc().from("flow_snapshots").delete().eq("flow_id", flowId)
    await svc().from("flow_stage_fields").delete().eq("id", fieldId)
    await svc().from("flow_stages").delete().eq("flow_id", flowId)
    await svc().from("sales_flows").delete().eq("id", flowId)
    await svc().from("sale_types").delete().eq("id", saleTypeId)
})

describe("calendar_entries() SOR_DATE entries", () => {
    it("reads an impossible date as no date and still shows the good one on another SOR", async () => {
        const good = await flowSor(DAY)
        for (const value of ["2033-02-31", "2033-13-01", "0000-05-12"]) {
            const bad = await flowSor(value)
            expect(await datesOf(bad)).toEqual([])
            expect(await datesOf(good)).toEqual([["Release day", DAY]])
        }
    })

    it("shows none for an SOR marked Lost on its Sales Flow, whose status stays the same", async () => {
        const sorId = await flowSor(DAY)
        await ok(svc().from("sales_opportunities").update({ date_of_award: AWARD }).eq("id", sorId), "award date")
        expect(await datesOf(sorId)).toEqual([["Date of Award", AWARD], ["Release day", DAY]])

        await ok((await clientFor("dealOwner")).rpc("mark_opportunity_lost", { p_opportunity_id: sorId, p_reason_code: "NO_BUDGET", p_note: null }), "marking Lost")
        const after = await ok(svc().from("sales_opportunities").select("status, flow_stage_id").eq("id", sorId).single(), "SOR")
        expect(after).toEqual({ status: "LEAD", flow_stage_id: stages.lost })
        expect(await datesOf(sorId)).toEqual([])
    })
})
