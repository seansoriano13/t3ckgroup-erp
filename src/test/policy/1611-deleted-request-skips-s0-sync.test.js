/**
 * P1: a deleted Purchase Request no longer stops the deal team from saving
 * the SOR's Product List. The S0 line sync wrote into the deleted request and
 * #1308's guard refused it, so every Product List save on that SOR (and the
 * Odoo auto-sync on open) failed with "That request was deleted." Removing a
 * line only unlinks the request's item, which the guard now lets through.
 * Restoring the request brings its lines up to date with the Product List.
 * 20270115110500_deleted_request_skips_s0_sync.sql
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { clientFor, ensureCastLoaded, ids } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const line = (name, quantity, id = null) => ({ id, odoo_line_id: null, removed_from_s0: false, product_name: name, unit: "pcs", quantity, unit_price: 100, odoo_product_id: null })
const save = (items) => rpc("dealOwner", "sor_replace_items", { p_opportunity_id: sorId, p_items: items })
let sorId, requestId, cableId

beforeAll(async () => {
    await ensureCastLoaded()
    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
    const first = await save([line(`${MARKER} Cable`, 2), line(`${MARKER} Old`, 1)])
    if (first.error) throw new Error(`sor_replace_items: ${first.error.message}`)
    const { data: lines } = await svc().from("sales_opportunity_items").select("id, product_name").eq("opportunity_id", sorId)
    cableId = lines.find((l) => l.product_name.endsWith("Cable")).id
    const { data, error } = await svc().from("purchase_requests").insert({ opportunity_id: sorId, created_by: ids.dealOwner }).select("id").single()
    if (error) throw new Error(`insert request: ${error.message}`)
    requestId = data.id
    await svc().rpc("_purchase_request_sync_sor_items", { p_request_id: requestId })
    const del = await rpc("superAdmin", "purchase_request_delete", { p_request_id: requestId, p_reason: "Made by mistake" })
    if (del.error) throw new Error(`purchase_request_delete: ${del.error.message}`)
})
afterAll(async () => {
    if (requestId) await svc().from("purchase_requests").delete().eq("id", requestId)
    if (sorId) await svc().from("sales_opportunities").delete().eq("id", sorId)
})

const items = async () =>
    (await svc().from("purchase_request_items").select("name, quantity, sor_item_id").eq("request_id", requestId).order("name")).data

describe("a deleted Purchase Request and the SOR's Product List (P1)", () => {
    it("lets the deal team edit a line, add one and remove one", async () => {
        const { error } = await save([line(`${MARKER} Cable`, 5, cableId), line(`${MARKER} Switch`, 1)])
        expect(error).toBeNull()
    })

    it("leaves the deleted request's quantities as they were", async () => {
        const rows = await items()
        expect(rows.map((r) => [r.name, Number(r.quantity)])).toEqual([
            [`${MARKER} Cable`, 2],
            [`${MARKER} Old`, 1],
        ])
        expect(rows.find((r) => r.name.endsWith("Old")).sor_item_id).toBeNull()
    })

    it("brings the lines up to date when the request is restored", async () => {
        const { error } = await rpc("superAdmin", "purchase_request_restore", { p_request_id: requestId })
        expect(error).toBeNull()
        const rows = await items()
        expect(rows.map((r) => [r.name, Number(r.quantity)])).toEqual([
            [`${MARKER} Cable`, 5],
            [`${MARKER} Old`, 1],
            [`${MARKER} Switch`, 1],
        ])
    })

    it("still refuses a person's own edit of the deleted request's item", async () => {
        const del = await rpc("superAdmin", "purchase_request_delete", { p_request_id: requestId, p_reason: "Again" })
        expect(del.error).toBeNull()
        const { data } = await svc().from("purchase_request_items").select("id").eq("request_id", requestId).limit(1)
        const { error } = await rpc("superAdmin", "purchase_request_set_item_status", { p_item_id: data[0].id, p_status: "cancelled" })
        expect(error?.message).toBe("That request was deleted.")
    })
})
