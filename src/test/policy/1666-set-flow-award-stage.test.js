/**
 * #1666: set_flow_award_stage sets a Sales Flow's Notice of Award Stage and moves the "tell Purchasing" entry
 * (#1401) in one call, against real Postgres. The old Stage stops telling Purchasing and keeps its other entries in
 * order; the new Stage starts.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"

const svc = () => serviceClient()
let saleTypeId, flowId, otherSaleTypeId, otherFlowId, firstId, secondId, otherStageId

const someone = { type: "role", id: "SALES DIRECTOR" }
const purchasing = { type: "purchasing" }

const stage = async (flow, name, sort, notify = []) => {
    const { data, error } = await svc()
        .from("flow_stages")
        .insert({ flow_id: flow, name: `${MARKER} ${name}`, sort_order: sort, notify_on_enter: notify })
        .select("id")
        .single()
    if (error) throw new Error(`Seeding a Stage: ${error.message}`)
    return data.id
}
const setAward = async (who, stageId, flow = flowId) =>
    (await clientFor(who)).rpc("set_flow_award_stage", { p_flow_id: flow, p_stage_id: stageId })
const listOf = async (stageId) => (await svc().from("flow_stages").select("notify_on_enter").eq("id", stageId).single()).data.notify_on_enter
const awardOf = async (flow = flowId) => (await svc().from("sales_flows").select("award_stage_id").eq("id", flow).single()).data.award_stage_id

beforeAll(async () => {
    await ensureCastLoaded()
    saleTypeId = (await svc().from("sale_types").insert({ name: `${MARKER} Award stage` }).select("id").single()).data.id
    flowId = (await svc().from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single()).data.id
    firstId = await stage(flowId, "First award", 10, [someone, purchasing])
    secondId = await stage(flowId, "Second award", 20, [someone])
    await svc().from("sales_flows").update({ award_stage_id: firstId }).eq("id", flowId)

    otherSaleTypeId = (await svc().from("sale_types").insert({ name: `${MARKER} Award stage other` }).select("id").single()).data.id
    otherFlowId = (await svc().from("sales_flows").insert({ sale_type_id: otherSaleTypeId }).select("id").single()).data.id
    otherStageId = await stage(otherFlowId, "Elsewhere", 10)
})

afterAll(async () => {
    for (const f of [flowId, otherFlowId]) {
        await svc().from("sales_flows").update({ award_stage_id: null, state: "draft", locked_at: null, locked_by: null }).eq("id", f)
        await svc().from("flow_stages").delete().eq("flow_id", f)
        await svc().from("sales_flows").delete().eq("id", f)
    }
    await svc().from("sale_types").delete().in("id", [saleTypeId, otherSaleTypeId])
})

describe("setting the Notice of Award Stage", () => {
    it("moves Purchasing from the old Stage to the new one in the same call", async () => {
        const { data, error } = await setAward("superAdmin", secondId)
        expect(error, error?.message).toBeNull()
        expect(data.flow.award_stage_id).toBe(secondId)
        expect(data.removed_from.id).toBe(firstId)
        expect(data.added_to.id).toBe(secondId)
        expect(await awardOf()).toBe(secondId)
        expect(await listOf(firstId)).toEqual([someone])
        expect(await listOf(secondId)).toEqual([someone, purchasing])
    })

    it("does not add Purchasing twice, and changes no list when the Stage stays the same", async () => {
        const { data, error } = await setAward("superAdmin", secondId)
        expect(error, error?.message).toBeNull()
        expect(data.removed_from).toBeNull()
        expect(data.added_to).toBeNull()
        expect(await listOf(secondId)).toEqual([someone, purchasing])
    })

    it("clears it, and the old Stage stops telling Purchasing", async () => {
        const { data, error } = await setAward("superAdmin", null)
        expect(error, error?.message).toBeNull()
        expect(data.flow.award_stage_id).toBeNull()
        expect(data.removed_from.id).toBe(secondId)
        expect(data.added_to).toBeNull()
        expect(await listOf(secondId)).toEqual([someone])
    })

    it("refuses a Stage of another flow and changes nothing", async () => {
        const { error } = await setAward("superAdmin", otherStageId)
        expect(error).not.toBeNull()
        expect(error.code).toBe("22023")
        expect(await awardOf()).toBeNull()
        expect(await listOf(otherStageId)).toEqual([])
    })

    it("refuses a locked flow", async () => {
        await svc().from("sales_flows").update({ state: "locked", locked_at: new Date().toISOString() }).eq("id", otherFlowId)
        const { error } = await setAward("superAdmin", otherStageId, otherFlowId)
        expect(error).not.toBeNull()
        expect(error.code).toBe("55000")
        expect(await awardOf(otherFlowId)).toBeNull()
        await svc().from("sales_flows").update({ state: "draft", locked_at: null }).eq("id", otherFlowId)
    })

    it("refuses someone who cannot edit Sales Flows", async () => {
        const { error } = await setAward("ordinary", firstId)
        expect(error).not.toBeNull()
        expect(error.code).toBe("42501")
        expect(await awardOf()).toBeNull()
        expect(await listOf(firstId)).toEqual([someone])
    })
})
