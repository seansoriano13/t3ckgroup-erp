/**
 * Buy anyway (#1496, spec #1493): the Purchased event carries the request's approval state, and only
 * when that state is waiting or declined. The screen sends no flag.
 * 20261231100000_1496_buy_anyway.sql, 20261231110000_1496_buy_anyway_synced_events.sql
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { clientFor, ensureCastLoaded, ids, castEmail } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"

const svc = () => serviceClient()
let sorId, requestId

async function insert(table, row) {
    const { data, error } = await svc().from(table).insert(row).select("id").single()
    if (error) throw new Error(`Seeding ${table}: ${error.message}`)
    return data.id
}
const seedItem = () =>
    insert("purchase_request_items", {
        request_id: requestId, source: "new", name: `${MARKER} Harness`, unit: "pc", quantity: 10,
        status: "to_purchase", requested_by: ids.dealOwner,
    })
const setApproval = (approval_state, extra = {}) =>
    svc().from("purchase_requests").update({ approval_state, ...extra }).eq("id", requestId)
const attach = (itemId) =>
    svc().rpc("purchase_request_item_attach_po", {
        p_actor_email: castEmail("stageParticipant"), p_item_id: itemId, p_po_number: "P01234",
        p_facts: { state: "confirmed", ordered: 10, received: 0 },
    })
const purchasedEvents = async (itemId) =>
    (await svc().from("purchase_request_messages").select("metadata").eq("request_id", requestId).contains("metadata", { item_id: itemId, to: "purchased" })).data

beforeAll(async () => {
    await ensureCastLoaded()
    await svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.stageParticipant)
    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
    requestId = await insert("purchase_requests", { opportunity_id: sorId, created_by: ids.dealOwner, buyer_id: ids.stageParticipant })
    for (const [employee, side] of [["dealOwner", "sales"], ["stageParticipant", "purchasing"]]) {
        await insert("purchase_request_members", { request_id: requestId, employee_id: ids[employee], side })
    }
})
afterAll(async () => {
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.stageParticipant)
    if (requestId) await svc().from("purchase_requests").delete().eq("id", requestId)
    if (sorId) await svc().from("sales_opportunities").delete().eq("id", sorId)
})

describe("the Purchased event records the approval state", () => {
    it("carries 'waiting' when the request is waiting", async () => {
        await setApproval("waiting")
        const id = await seedItem()
        expect((await attach(id)).error).toBeNull()
        const events = await purchasedEvents(id)
        expect(events.length).toBeGreaterThan(0)
        for (const e of events) expect(e.metadata.approval_state).toBe("waiting")
    })

    it("carries 'declined' when the request is declined", async () => {
        await setApproval("declined", { approval_reason: "Too dear" })
        const id = await seedItem()
        await attach(id)
        for (const e of await purchasedEvents(id)) expect(e.metadata.approval_state).toBe("declined")
    })

    it("carries nothing when approved or when the state is null", async () => {
        for (const state of ["approved", null]) {
            await setApproval(state)
            const id = await seedItem()
            await attach(id)
            const events = await purchasedEvents(id)
            expect(events.length).toBeGreaterThan(0)
            for (const e of events) expect(e.metadata).not.toHaveProperty("approval_state")
        }
    })

    it("does not touch an event that is not about Purchased", async () => {
        await setApproval("waiting")
        const id = await seedItem()
        await svc().from("purchase_request_messages").insert({
            request_id: requestId, author_id: ids.stageParticipant, content: "x",
            metadata: { event: "item_status_changed", item_id: id, from: "to_purchase", to: "cancelled" },
        })
        const { data } = await svc().from("purchase_request_messages").select("metadata").eq("request_id", requestId).contains("metadata", { item_id: id, to: "cancelled" })
        expect(data[0].metadata).not.toHaveProperty("approval_state")
    })

    it("also tags a Purchased the PO sync or the SOR follow wrote", async () => {
        await setApproval("waiting")
        const id = await seedItem()
        for (const event of ["item_po_synced", "item_followed_sor"]) {
            await svc().from("purchase_request_messages").insert({
                request_id: requestId, author_id: ids.stageParticipant, content: "x",
                metadata: { event, item_id: id, from: "to_purchase", to: "purchased" },
            })
        }
        const events = await purchasedEvents(id)
        expect(events).toHaveLength(2)
        for (const e of events) expect(e.metadata.approval_state).toBe("waiting")
    })
})
