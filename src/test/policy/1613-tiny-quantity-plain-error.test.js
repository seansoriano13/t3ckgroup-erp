/**
 * P6: a quantity below 0.005 passed the "more than zero" check, was stored
 * as 0, and failed the table's own check with a raw database error. Every
 * way in now says plainly that 0.01 is the smallest quantity.
 * 20270115120000_tiny_quantity_plain_error.sql
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const item = { name: `${MARKER} Wire`, quantity: 1, unit: "m", description: "" }
const TOO_SMALL = /The quantity must be at least 0\.01\.$/
const created = []
let requestId, itemId

beforeAll(async () => {
    await ensureCastLoaded()
    const { data, error } = await rpc("ordinary", "purchase_request_open", { p_title: `${MARKER} Tiny`, p_items: [item] })
    if (error) throw new Error(`purchase_request_open: ${error.message}`)
    requestId = data
    created.push(requestId)
    itemId = (await svc().from("purchase_request_items").select("id").eq("request_id", requestId).single()).data.id
})
afterAll(async () => {
    await svc().from("purchase_requests").delete().in("id", created)
})

describe("a quantity that would be stored as zero (P6)", () => {
    it("is refused with a plain message when opening a request", async () => {
        const { error } = await rpc("ordinary", "purchase_request_open", { p_title: `${MARKER} Tiny 2`, p_items: [{ ...item, quantity: 0.004 }] })
        expect(error?.message).toMatch(TOO_SMALL)
        expect(error?.message).not.toMatch(/violates/)
    })

    it("is refused when adding several, naming the row", async () => {
        const { error } = await rpc("ordinary", "purchase_request_add_items", { p_request_id: requestId, p_items: [item, { ...item, quantity: 0.001 }] })
        expect(error?.message).toMatch(/^Product 2: The quantity must be at least 0\.01\./)
    })

    it("is refused when editing an item", async () => {
        const { error } = await rpc("superAdmin", "purchase_request_edit_item", { p_item_id: itemId, p_item: { ...item, quantity: 0.0049 } })
        expect(error?.message).toMatch(TOO_SMALL)
    })

    it("still accepts the smallest quantity the column keeps", async () => {
        const { error } = await rpc("ordinary", "purchase_request_add_items", { p_request_id: requestId, p_items: [{ ...item, quantity: 0.005 }] })
        expect(error).toBeNull()
    })
})
