/**
 * P2: a deleted Purchase Request was still counted as live work. Its open
 * lines kept "Purchasing settled" unmet, so the SOR could not move on, and
 * they stayed on the Purchasing dashboard. A deleted request now counts as
 * no request; restoring it brings it back.
 * 20270115110600_deleted_request_leaves_gate_and_dashboard.sql
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { readFileSync } from "node:fs"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"

const svc = () => serviceClient()
// Other test files re-apply older guards, so this file applies the one it checks.
const MIGRATION = readFileSync("supabase/migrations/20270115110600_deleted_request_leaves_gate_and_dashboard.sql", "utf8")
const sorIds = []
let saleTypeId, flowId, snapshotId, requestId, sorId
const stages = {}

async function ok(promise, what) {
    const { data, error } = await promise
    if (error) throw new Error(`Seeding ${what}: ${error.message}`)
    return data
}

beforeAll(async () => {
    await ensureCastLoaded()
    await sql().query(MIGRATION)
    saleTypeId = (await ok(svc().from("sale_types").insert({ name: `${MARKER} Deleted PR gate` }).select("id").single(), "sale type")).id
    flowId = (await ok(svc().from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single(), "flow")).id
    const snapStages = []
    for (const [key, order] of [["buying", 10], ["delivery", 20]]) {
        const row = await ok(svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} ${key}`, sort_order: order }).select("id, name").single(), key)
        stages[key] = row.id
        snapStages.push({ id: row.id, name: row.name, sort_order: order, is_terminal: false, terminal_outcome: null })
    }
    snapshotId = (
        await ok(
            svc()
                .from("flow_snapshots")
                .insert({
                    flow_id: flowId,
                    version: 1,
                    snapshot_data: {
                        stages: snapStages,
                        edges: [{ from_stage_id: stages.buying, to_stage_id: stages.delivery }],
                        conditions: [
                            { id: "00000000-0000-4000-8000-000000001612", stage_id: stages.buying, label: "Purchasing settled", kind: "purchasing_settled", is_required: true, sort_order: 1 },
                        ],
                    },
                    created_by: ids.dealOwner,
                })
                .select("id")
                .single(),
            "snapshot",
        )
    ).id
    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, saleTypeId, flowStageId: stages.buying })
    sorIds.push(sorId)
    await ok(svc().from("sales_opportunities").update({ flow_snapshot_id: snapshotId }).eq("id", sorId), "snapshot link")
    requestId = (await ok(svc().from("purchase_requests").insert({ opportunity_id: sorId, created_by: ids.dealOwner, title: `${MARKER} Deleted PR gate` }).select("id").single(), "request")).id
    await ok(
        svc().from("purchase_request_items").insert({ request_id: requestId, source: "new", name: `${MARKER} Harness`, quantity: 1, requested_by: ids.dealOwner }).select("id").single(),
        "item",
    )
})

afterAll(async () => {
    const s = svc()
    if (requestId) await s.from("purchase_requests").delete().eq("id", requestId)
    await s.from("sales_opportunity_logs").delete().in("opportunity_id", sorIds)
    await s.from("sales_opportunities").delete().in("id", sorIds)
    await s.from("flow_snapshots").delete().eq("flow_id", flowId)
    await s.from("flow_stages").delete().eq("flow_id", flowId)
    await s.from("sales_flows").delete().eq("id", flowId)
    await s.from("sale_types").delete().eq("id", saleTypeId)
})

const dashboardHas = async () => {
    // Filtered on the server: a busy local copy has more than 1,000 rows.
    const { data, error } = await (await clientFor("superAdmin")).rpc("purchasing_dashboard_rows").eq("request_id", requestId)
    if (error) throw error
    return data.length > 0
}
const move = async () => (await clientFor("dealOwner")).from("sales_opportunities").update({ flow_stage_id: stages.delivery }).eq("id", sorId)

describe("a live request with an open line", () => {
    it("keeps Purchasing settled unmet and shows on the dashboard", async () => {
        const { error } = await move()
        expect(error?.message).toMatch(/Purchasing settled/)
        expect(await dashboardHas()).toBe(true)
    })
})

describe("the same request once deleted (P2)", () => {
    beforeAll(async () => {
        const del = await (await clientFor("superAdmin")).rpc("purchase_request_delete", { p_request_id: requestId, p_reason: "Made by mistake" })
        if (del.error) throw del.error
    })

    it("leaves the Purchasing dashboard", async () => {
        expect(await dashboardHas()).toBe(false)
    })

    it("gives the gate no request to wait on", async () => {
        const { data, error } = await (await clientFor("dealOwner")).rpc("sor_purchase_request_item_states", { p_opportunity_id: sorId })
        expect(error).toBeNull()
        expect(data).toBeNull()
    })

    it("lets the deal team move the SOR on", async () => {
        const { error } = await move()
        expect(error).toBeNull()
        const { data } = await svc().from("sales_opportunities").select("flow_stage_id").eq("id", sorId).single()
        expect(data.flow_stage_id).toBe(stages.delivery)
    })

    it("comes back on the dashboard when restored", async () => {
        const { error } = await (await clientFor("superAdmin")).rpc("purchase_request_restore", { p_request_id: requestId })
        expect(error).toBeNull()
        expect(await dashboardHas()).toBe(true)
    })
})
