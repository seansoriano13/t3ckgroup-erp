/**
 * #1308: a deleted Purchase Request takes no more item writes. Adding,
 * editing, removing, replacing and moving the status of a line (one or in
 * bulk) are refused with "That request was deleted."
 * 20261230110000_purchase_request_deleted_no_writes.sql
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const item = { name: `${MARKER} Cable`, quantity: 1, unit: "pcs", description: "" }
const DELETED = "That request was deleted."
const created = []
let requestId, itemId

beforeAll(async () => {
    await ensureCastLoaded()
    const { data, error } = await rpc("ordinary", "purchase_request_open", { p_title: `${MARKER} Deleted, no writes`, p_items: [item] })
    if (error) throw new Error(`purchase_request_open: ${error.message}`)
    requestId = data
    created.push(requestId)
    const { data: rows } = await svc().from("purchase_request_items").select("id").eq("request_id", requestId)
    itemId = rows[0].id
    const del = await rpc("ordinary", "purchase_request_delete", { p_request_id: requestId, p_reason: "Made twice" })
    if (del.error) throw new Error(`purchase_request_delete: ${del.error.message}`)
})
afterAll(async () => {
    await svc().from("purchase_requests").delete().in("id", created)
})

describe("a deleted Purchase Request refuses item writes", () => {
    it("refuses adding items", async () => {
        const { error } = await rpc("ordinary", "purchase_request_add_items", { p_request_id: requestId, p_items: [item] })
        expect(error?.message).toBe(DELETED)
    })

    it("refuses editing an item", async () => {
        const { error } = await rpc("superAdmin", "purchase_request_edit_item", { p_item_id: itemId, p_item: { ...item, quantity: 2 } })
        expect(error?.message).toBe(DELETED)
    })

    it("refuses removing an item", async () => {
        const { error } = await rpc("superAdmin", "purchase_request_remove_item", { p_item_id: itemId })
        expect(error?.message).toBe(DELETED)
    })

    it("refuses replacing an item", async () => {
        const { error } = await rpc("superAdmin", "purchase_request_replace_item", { p_item_id: itemId, p_name: `${MARKER} Other`, p_reason: "Out of stock" })
        expect(error?.message).toBe(DELETED)
    })

    it("refuses setting an item's status", async () => {
        const { error } = await rpc("superAdmin", "purchase_request_set_item_status", { p_item_id: itemId, p_status: "cancelled" })
        expect(error?.message).toBe(DELETED)
    })

    it("refuses a bulk status change", async () => {
        const { error } = await rpc("superAdmin", "purchase_request_bulk_set_item_status", { p_item_ids: [itemId], p_status: "cancelled", p_reason: "Not needed" })
        expect(error?.message).toBe(DELETED)
    })

    it("left the item as it was", async () => {
        const { data } = await svc().from("purchase_request_items").select("id, quantity, status").eq("request_id", requestId)
        expect(data).toHaveLength(1)
        expect(Number(data[0].quantity)).toBe(1)
    })
})
