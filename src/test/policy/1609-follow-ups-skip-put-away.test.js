/**
 * SA12 — follow-up reminders stop for a deleted or archived SOR.
 *
 * Deleting or archiving an SOR leaves its Stage Visit open, and
 * sor_due_follow_ups looked only at open visits, so the hourly sweep kept
 * posting "Follow-up due" on put-away SORs. Three SORs sit on the same Stage
 * with a one-day cadence, entered ten days ago: one live, one deleted, one
 * archived. Only the live one is due.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { makeSor, MARKER } from "./support/rows.js"

let saleTypeId, flowId, stageId, snapshotId
let liveSor, deletedSor, archivedSor

const one = async (q, what) => {
    const { data, error } = await q
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}

beforeAll(async () => {
    await ensureCastLoaded()
    const svc = serviceClient()
    saleTypeId = (await one(svc.from("sale_types").insert({ name: `${MARKER} SA12 Sale Type` }).select("id").single(), "sale type")).id
    flowId = (await one(svc.from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single(), "flow")).id
    stageId = (await one(svc.from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} SA12 Stage`, sort_order: 10 }).select("id").single(), "stage")).id
    const snapshotData = {
        stages: [{ id: stageId, name: `${MARKER} SA12 Stage`, sort_order: 10 }],
        edges: [],
        followUps: [{ id: stageId, stageId, enabled: true, everyDays: 1, recipients: [{ type: "employee", id: ids.dealOwner }], proofRequired: false }],
    }
    snapshotId = (await one(
        svc.from("flow_snapshots").insert({ flow_id: flowId, version: 9001, snapshot_data: snapshotData, created_by: ids.superAdmin }).select("id").single(),
        "snapshot",
    )).id

    liveSor = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, saleTypeId, flowStageId: stageId })
    deletedSor = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, saleTypeId, flowStageId: stageId })
    archivedSor = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, saleTypeId, flowStageId: stageId })
    const all = [liveSor, deletedSor, archivedSor]
    await one(svc.from("sales_opportunities").update({ flow_snapshot_id: snapshotId }).in("id", all).select("id"), "pinning the snapshot")
    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 3600 * 1000).toISOString()
    const visits = await one(svc.from("sor_stage_visits").update({ entered_at: tenDaysAgo }).in("opportunity_id", all).is("left_at", null).select("id"), "aging the visits")
    if (visits.length !== 3) throw new Error(`fixture: expected 3 open visits, got ${visits.length}`)
    await one(svc.from("sales_opportunities").update({ is_deleted: true, deleted_at: new Date().toISOString() }).eq("id", deletedSor).select("id"), "deleting")
    await one(svc.from("sales_opportunities").update({ archived_at: new Date().toISOString() }).eq("id", archivedSor).select("id"), "archiving")
})

afterAll(async () => {
    const svc = serviceClient()
    const all = [liveSor, deletedSor, archivedSor]
    await svc.from("sales_opportunity_logs").delete().in("opportunity_id", all)
    await svc.from("sor_stage_visits").delete().in("opportunity_id", all)
    await svc.from("sales_opportunities").delete().in("id", all)
    await svc.from("flow_snapshots").delete().eq("id", snapshotId)
    await svc.from("flow_stages").delete().eq("id", stageId)
    await svc.from("sales_flows").delete().eq("id", flowId)
    await svc.from("sale_types").delete().eq("id", saleTypeId)
})

describe("SA12: follow-up reminders and put-away SORs", () => {
    it("is due on the live SOR only, not on the deleted or the archived one", async () => {
        const rows = await one(serviceClient().rpc("sor_due_follow_ups", { p_now: new Date().toISOString() }), "due follow-ups")
        const mine = rows.map((r) => r.opportunity_id).filter((id) => [liveSor, deletedSor, archivedSor].includes(id))
        expect(mine).toEqual([liveSor])
    })
})
