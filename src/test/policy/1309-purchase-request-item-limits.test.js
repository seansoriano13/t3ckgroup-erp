/**
 * #1309: a Purchase Request item's quantity, name, unit and details, and the delete reason, are
 * capped in SQL with plain messages, not "numeric field overflow".
 * 20261230140000_purchase_request_item_limits.sql
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const item = { name: `${MARKER} Cable`, quantity: 1, unit: "pcs", description: "" }
const TOO_BIG = /^(Product 2: )?The quantity is too big\./
const created = []
let requestId, itemId

beforeAll(async () => {
    await ensureCastLoaded()
    const { data, error } = await rpc("ordinary", "purchase_request_open", { p_title: `${MARKER} Limits`, p_items: [item] })
    if (error) throw new Error(`purchase_request_open: ${error.message}`)
    requestId = data
    created.push(requestId)
    const { data: rows } = await svc().from("purchase_request_items").select("id").eq("request_id", requestId)
    itemId = rows[0].id
})
afterAll(async () => {
    await svc().from("purchase_requests").delete().in("id", created)
})

describe("Purchase Request item limits", () => {
    it("opening refuses a too-big quantity with a plain message", async () => {
        const { error } = await rpc("ordinary", "purchase_request_open", { p_title: `${MARKER} Huge`, p_items: [{ ...item, quantity: 99999999999 }] })
        expect(error?.message).toMatch(TOO_BIG)
    })

    it("adding several names the row and refuses a too-big quantity", async () => {
        const { error } = await rpc("ordinary", "purchase_request_add_items", { p_request_id: requestId, p_items: [item, { ...item, quantity: 1e15 }] })
        expect(error?.message).toMatch(/^Product 2: The quantity is too big\./)
    })

    it("accepts the largest quantity the column holds", async () => {
        const { error } = await rpc("ordinary", "purchase_request_add_items", { p_request_id: requestId, p_items: [{ ...item, quantity: 9999999999.99 }] })
        expect(error).toBeNull()
    })

    it("refuses a too-long name, unit and details", async () => {
        const name = await rpc("ordinary", "purchase_request_add_items", { p_request_id: requestId, p_items: [{ ...item, name: "x".repeat(201) }] })
        expect(name.error?.message).toBe("The product name must be 200 characters or fewer.")
        const unit = await rpc("ordinary", "purchase_request_add_items", { p_request_id: requestId, p_items: [{ ...item, unit: "x".repeat(31) }] })
        expect(unit.error?.message).toBe("The unit must be 30 characters or fewer.")
        const details = await rpc("ordinary", "purchase_request_add_items", { p_request_id: requestId, p_items: [{ ...item, description: "x".repeat(2001) }] })
        expect(details.error?.message).toBe("The details must be 2,000 characters or fewer.")
    })

    it("editing refuses a too-big quantity", async () => {
        const { error } = await rpc("superAdmin", "purchase_request_edit_item", { p_item_id: itemId, p_item: { ...item, quantity: 99999999999 } })
        expect(error?.message).toMatch(TOO_BIG)
    })

    it("refuses a delete reason over 500 characters", async () => {
        const { error } = await rpc("ordinary", "purchase_request_delete", { p_request_id: requestId, p_reason: "x".repeat(501) })
        expect(error?.message).toBe("The reason must be 500 characters or fewer.")
        const { data } = await svc().from("purchase_requests").select("deleted_at").eq("id", requestId).single()
        expect(data.deleted_at).toBeNull()
    })
})
