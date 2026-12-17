/**
 * Issue #1401 (spec #1399): a Stage lists who is told when an SOR reaches it. Each SOR tells each Stage's list once,
 * ever; the mover is not told; the Date of Award notice (#746) is the Notice of Award Stage's list.
 * Notices are written by the database, so the rows are read back with the service role.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"

const svc = () => serviceClient()
let saleTypeId, flowId, leadId, midId, awardId, plainFlowSaleTypeId, plainFlowId, plainLeadId, plainLaterId
const sorIds = []

const stage = async (flow, name, sort, notify = []) => {
    const { data, error } = await svc()
        .from("flow_stages")
        .insert({ flow_id: flow, name: `${MARKER} ${name}`, sort_order: sort, notify_on_enter: notify })
        .select("id")
        .single()
    if (error) throw new Error(`Seeding a Stage: ${error.message}`)
    return data.id
}
const newSor = async (flowStageId, saleType = saleTypeId) => {
    const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, saleTypeId: saleType, flowStageId })
    sorIds.push(id)
    return id
}
const moveTo = async (sorId, stageId, who = null) => {
    const client = who ? await clientFor(who) : svc()
    const { error } = await client.from("sales_opportunities").update({ flow_stage_id: stageId }).eq("id", sorId)
    if (error) throw new Error(`Moving an SOR: ${error.message}`)
}
const noticesFor = async (employeeId, sorId, type) => {
    const { data, error } = await svc().from("notifications").select("type, title, message").eq("recipient_id", employeeId).eq("reference_id", sorId).eq("type", type)
    if (error) throw new Error(error.message)
    return data
}
const setList = (stageId, list) => svc().from("flow_stages").update({ notify_on_enter: list }).eq("id", stageId)

beforeAll(async () => {
    await ensureCastLoaded()
    saleTypeId = (await svc().from("sale_types").insert({ name: `${MARKER} Notify` }).select("id").single()).data.id
    flowId = (await svc().from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single()).data.id
    leadId = await stage(flowId, "Lead", 10)
    midId = await stage(flowId, "Mid", 20, [{ type: "employee", id: ids.ordinary }])
    awardId = await stage(flowId, "Award", 30, [{ type: "employee", id: ids.ordinary }, { type: "purchasing" }])
    await svc().from("sales_flows").update({ award_stage_id: awardId }).eq("id", flowId)

    plainFlowSaleTypeId = (await svc().from("sale_types").insert({ name: `${MARKER} Notify plain` }).select("id").single()).data.id
    plainFlowId = (await svc().from("sales_flows").insert({ sale_type_id: plainFlowSaleTypeId }).select("id").single()).data.id
    plainLeadId = await stage(plainFlowId, "Lead", 10)
    plainLaterId = await stage(plainFlowId, "Later", 20)
})

afterAll(async () => {
    await svc().from("notifications").delete().in("reference_id", sorIds)
    await svc().from("sales_opportunities").delete().in("id", sorIds)
    for (const f of [flowId, plainFlowId]) {
        await svc().from("sales_flows").update({ award_stage_id: null }).eq("id", f)
        await svc().from("flow_stages").delete().eq("flow_id", f)
        await svc().from("sales_flows").delete().eq("id", f)
    }
    await svc().from("sale_types").delete().in("id", [saleTypeId, plainFlowSaleTypeId])
})

describe("a Stage's tell-people list", () => {
    it("tells the list once when an SOR reaches the Stage", async () => {
        const sor = await newSor(leadId)
        await moveTo(sor, midId)
        const got = await noticesFor(ids.ordinary, sor, "SOR_STAGE_REACHED")
        expect(got).toHaveLength(1)
        expect(got[0].title).toContain("Mid")
        expect(await noticesFor(ids.outsider, sor, "SOR_STAGE_REACHED")).toHaveLength(0)
    })

    it("does not repeat when the SOR leaves and comes back", async () => {
        const sor = await newSor(leadId)
        await moveTo(sor, midId)
        await moveTo(sor, leadId)
        await moveTo(sor, midId)
        expect(await noticesFor(ids.ordinary, sor, "SOR_STAGE_REACHED")).toHaveLength(1)
    })

    it("does not tell the person who moved it", async () => {
        await setList(midId, [{ type: "employee", id: ids.ordinary }, { type: "employee", id: ids.dealOwner }])
        const sor = await newSor(leadId)
        await moveTo(sor, midId, "dealOwner")
        expect(await noticesFor(ids.dealOwner, sor, "SOR_STAGE_REACHED")).toHaveLength(0)
        expect(await noticesFor(ids.ordinary, sor, "SOR_STAGE_REACHED")).toHaveLength(1)
        await setList(midId, [{ type: "employee", id: ids.ordinary }])
    })

    it("sends nothing, and keeps the notice for later, when the list is empty", async () => {
        const sor = await newSor(plainLeadId, plainFlowSaleTypeId)
        await moveTo(sor, plainLaterId)
        const { data } = await svc().from("sor_stage_notices").select("flow_stage_id").eq("opportunity_id", sor)
        expect(data).toEqual([])
        await setList(plainLaterId, [{ type: "employee", id: ids.ordinary }])
        await moveTo(sor, plainLeadId)
        await moveTo(sor, plainLaterId)
        expect(await noticesFor(ids.ordinary, sor, "SOR_STAGE_REACHED")).toHaveLength(1)
        await setList(plainLaterId, [])
    })

    it("tells nobody about a deleted SOR", async () => {
        const sor = await newSor(leadId)
        await svc().from("sales_opportunities").update({ is_deleted: true }).eq("id", sor)
        await moveTo(sor, midId)
        expect(await noticesFor(ids.ordinary, sor, "SOR_STAGE_REACHED")).toHaveLength(0)
    })

    it("keeps the notices table closed to signed-in people", async () => {
        const { data } = await (await clientFor("superAdmin")).from("sor_stage_notices").select("*")
        expect(data ?? []).toEqual([])
    })
})

describe("the Date of Award notice, through the Notice of Award Stage", () => {
    it("tells the list once as SOR Awarded when the move to the award Stage stamps the date", async () => {
        const sor = await newSor(leadId)
        await svc().from("sales_opportunities").update({ flow_stage_id: awardId, date_of_award: "2031-06-12" }).eq("id", sor)
        const got = await noticesFor(ids.ordinary, sor, "SOR_AWARDED")
        expect(got).toHaveLength(1)
        expect(got[0].title).toBe("SOR Awarded")
        expect(await noticesFor(ids.ordinary, sor, "SOR_STAGE_REACHED")).toHaveLength(0)
    })

    it("is still one notice when the date was typed first and the SOR then reaches the award Stage", async () => {
        const sor = await newSor(leadId)
        await svc().from("sales_opportunities").update({ date_of_award: "2031-06-12" }).eq("id", sor)
        expect(await noticesFor(ids.ordinary, sor, "SOR_AWARDED")).toHaveLength(1)
        await moveTo(sor, awardId)
        expect(await noticesFor(ids.ordinary, sor, "SOR_AWARDED")).toHaveLength(1)
        expect(await noticesFor(ids.ordinary, sor, "SOR_STAGE_REACHED")).toHaveLength(0)
    })

    it("does not tell the person who typed the date", async () => {
        const sor = await newSor(leadId)
        const { error } = await (await clientFor("dealOwner")).from("sales_opportunities").update({ date_of_award: "2031-06-12" }).eq("id", sor)
        expect(error).toBeNull()
        expect(await noticesFor(ids.dealOwner, sor, "SOR_AWARDED")).toHaveLength(0)
        expect(await noticesFor(ids.ordinary, sor, "SOR_AWARDED")).toHaveLength(1)
    })

    it("still tells Purchasing when the flow names no Notice of Award Stage", async () => {
        const { data: before } = await svc().from("employees").select("id, has_purchasing_flow").eq("id", ids.head).single()
        await svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.head)
        const sor = await newSor(plainLeadId, plainFlowSaleTypeId)
        await svc().from("sales_opportunities").update({ date_of_award: "2031-06-12" }).eq("id", sor)
        const got = await noticesFor(ids.head, sor, "SOR_AWARDED")
        await svc().from("employees").update({ has_purchasing_flow: before.has_purchasing_flow }).eq("id", ids.head)
        expect(got).toHaveLength(1)
    })
})
