/**
 * "Yes, this is mine" moves the P0's delivery facts with it
 * (20270115120200_yours_moves_delivery_facts.sql).
 *
 * The P0's Expected Arrival, last read time, received count, IPAS number, "IPAS to create"
 * flag and "ordered early" reason move from the closed line onto the S0 line, and the closed
 * line lets go of them.
 */
import { readFileSync } from "node:fs"
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"

const svc = () => serviceClient()
let sorId, requestId
let lineSeq = 991500

async function insert(table, row) {
    const { data, error } = await svc().from(table).insert(row).select("id").single()
    if (error) throw new Error(`Seeding ${table}: ${error.message}`)
    return data.id
}

const itemOf = async (id) => (await svc().from("purchase_request_items").select("*").eq("id", id).single()).data

const seedOther = (productId, patch = {}) =>
    insert("purchase_request_items", {
        request_id: requestId,
        source: "new",
        name: `${MARKER} Rope ask`,
        unit: "pc",
        quantity: 4,
        status: "purchased",
        purpose: "client",
        po_number: "P05555",
        po_verification: "VERIFIED",
        po_state: "confirmed",
        po_ordered: 4,
        po_received: 1,
        bought_product_id: productId,
        requested_by: ids.dealOwner,
        ...patch,
    })

async function addS0Line(productId) {
    const odooLineId = lineSeq++
    const productName = `${MARKER} Rope ${odooLineId}`
    await insert("sales_opportunity_items", {
        opportunity_id: sorId,
        product_name: productName,
        unit: "pc",
        quantity: 4,
        unit_price: 100,
        odoo_product_id: productId,
        odoo_line_id: odooLineId,
    })
    const { data } = await svc().from("purchase_request_items").select("*").eq("request_id", requestId).eq("name", productName).single()
    return data
}

const answer = async (itemId) =>
    (await clientFor("stageParticipant")).rpc("purchase_request_answer_yours", { p_item_id: itemId, p_same: true })

beforeAll(async () => {
    await sql().query(readFileSync("supabase/migrations/20270115120200_yours_moves_delivery_facts.sql", "utf8"))
    await ensureCastLoaded()
    const flag = await svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.stageParticipant)
    if (flag.error) throw flag.error
    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
    requestId = await insert("purchase_requests", { opportunity_id: sorId, created_by: ids.dealOwner, buyer_id: ids.stageParticipant })
    for (const [employee, side] of [["dealOwner", "sales"], ["stageParticipant", "purchasing"]]) {
        await insert("purchase_request_members", { request_id: requestId, employee_id: ids[employee], side })
    }
})

afterAll(async () => {
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.stageParticipant)
    if (requestId) await svc().from("purchase_requests").delete().eq("id", requestId)
    if (sorId) {
        await svc().from("sales_opportunity_items").delete().eq("opportunity_id", sorId)
        await svc().from("sales_opportunities").delete().eq("id", sorId)
    }
})

describe("answering Yes", () => {
    it("moves the ETA, received count, IPAS and ordered-early reason onto the S0 line", async () => {
        const otherId = await seedOther(151, {
            po_eta: "2027-02-03",
            po_synced_at: "2027-01-10T02:00:00Z",
            odoo_received_qty: 1,
            ipas_number: "IPAS-0042",
            ordered_early_reason: "Long lead time",
        })
        const line = await addS0Line(151)
        expect(line.yours_item_id).toBe(otherId)

        const { error } = await answer(line.id)
        expect(error).toBeNull()

        const s0 = await itemOf(line.id)
        expect(s0).toMatchObject({
            po_number: "P05555",
            po_eta: "2027-02-03",
            odoo_received_qty: 1,
            ipas_pending: false,
            ipas_number: "IPAS-0042",
            ordered_early_reason: "Long lead time",
        })
        expect(s0.po_synced_at).not.toBeNull()

        const closed = await itemOf(otherId)
        expect(closed).toMatchObject({
            status: "cancelled",
            po_number: null,
            po_eta: null,
            po_synced_at: null,
            odoo_received_qty: null,
            ipas_pending: false,
            ipas_number: null,
            ordered_early_reason: null,
        })
    })

    it("keeps the IPAS to create retry on the S0 line", async () => {
        const otherId = await seedOther(152, { ipas_pending: true })
        const line = await addS0Line(152)
        expect(line.yours_item_id).toBe(otherId)

        const { error } = await answer(line.id)
        expect(error).toBeNull()
        expect((await itemOf(line.id)).ipas_pending).toBe(true)
        expect((await itemOf(otherId)).ipas_pending).toBe(false)
    })
})
