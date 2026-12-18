/**
 * P5: removing the third supplier left the other suppliers' winners on a Canvass with two
 * suppliers and no "No other supplier" note. That removal is now refused; it goes through once
 * a note covers the missing slot, when no other winner depends on it, or when the Canvass goes.
 * 20270115120300_remove_supplier_keeps_winners_covered.sql
 */
import { readFileSync } from "node:fs"
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"

const svc = () => serviceClient()
let sorId, request, item, a, b, c

const asSvc = async (query, what) => {
    const { data, error } = await query
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}
const buyer = () => clientFor("outsider")
const addSupplier = async (name) => {
    const { data, error } = await (await buyer()).rpc("canvass_add_supplier", { p_request_id: request, p_supplier: { supplier_name: `${MARKER} ${name}` }, p_price: {} })
    if (error) throw new Error(`canvass_add_supplier: ${error.message}`)
    return data.supplier.id
}
const quote = async (supplier, price) => {
    const { error } = await (await buyer()).rpc("canvass_save_quote", { p_supplier_id: supplier, p_item_id: item, p_quote: { description: "Helmet" }, p_price: { unit_price: price } })
    if (error) throw new Error(`canvass_save_quote: ${error.message}`)
}
const pick = async (supplier) => {
    const { error } = await (await buyer()).from("request_canvass_winners").upsert({ item_id: item, supplier_id: supplier, reason: "Best price" }, { onConflict: "item_id" })
    if (error) throw new Error(`pick: ${error.message}`)
}
const remove = async (supplier) => (await buyer()).from("request_canvass_suppliers").delete().eq("id", supplier).select("id")
const canvassId = async () => (await asSvc(svc().from("request_canvasses").select("id").eq("request_id", request).single(), "canvass")).id

beforeAll(async () => {
    await sql().query(readFileSync("supabase/migrations/20270115120300_remove_supplier_keeps_winners_covered.sql", "utf8"))
    await ensureCastLoaded()
    await asSvc(svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider), "purchasing flag")
    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
    request = (await asSvc(svc().from("purchase_requests").insert({ opportunity_id: sorId, created_by: ids.dealOwner }).select("id").single(), "request")).id
    for (const [employee, side] of [[ids.outsider, "purchasing"], [ids.dealOwner, "sales"]]) {
        await asSvc(svc().from("purchase_request_members").upsert({ request_id: request, employee_id: employee, side }, { onConflict: "request_id,employee_id" }), "member")
    }
    item = (await asSvc(svc().from("purchase_request_items").insert({ request_id: request, source: "new", name: `${MARKER} Helmet`, unit: "pc", quantity: 1, requested_by: ids.dealOwner }).select("id").single(), "item")).id
    a = await addSupplier("Keep A")
    b = await addSupplier("Keep B")
    c = await addSupplier("Keep C")
    for (const [s, price] of [[a, 100], [b, 110], [c, 120]]) await quote(s, price)
    await pick(a)
})

afterAll(async () => {
    await svc().from("request_canvasses").delete().eq("request_id", request)
    await svc().from("purchase_request_item_prices").delete().eq("item_id", item)
    await svc().from("purchase_request_items").delete().eq("request_id", request)
    await svc().from("purchase_request_messages").delete().eq("request_id", request)
    await svc().from("purchase_request_members").delete().eq("request_id", request)
    await svc().from("purchase_requests").delete().eq("id", request)
    await svc().from("sales_opportunities").delete().eq("id", sorId)
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
})

describe("removing a supplier under a winner (P5)", () => {
    it("is refused when it would leave a winner with two suppliers and no note", async () => {
        const { error } = await remove(c)
        expect(error?.message).toMatch(/A winner needs three suppliers/)
        expect(await asSvc(svc().from("request_canvass_suppliers").select("id").eq("id", c), "supplier")).toHaveLength(1)
        expect(await asSvc(svc().from("request_canvass_winners").select("supplier_id").eq("item_id", item), "winner")).toEqual([{ supplier_id: a }])
    })

    it("goes through once a No other supplier note covers the missing slot", async () => {
        const removed = await remove(c)
        expect(removed.error?.message).toMatch(/A winner needs three suppliers/)
        // The note is refused on three suppliers, so add it after taking the winner off and back.
        await asSvc((await buyer()).from("request_canvass_winners").delete().eq("item_id", item), "un-pick")
        expect((await remove(c)).error).toBeNull()
        const id = await canvassId()
        await asSvc((await buyer()).from("request_canvass_no_other_supplier").insert({ canvass_id: id, reason: "Only two sell this" }), "note")
        await pick(a)
        expect((await remove(b)).error).toBeNull()
    })

    it("lets the winning supplier itself go, taking its winner with it", async () => {
        expect((await remove(a)).error).toBeNull()
        expect(await asSvc(svc().from("request_canvass_winners").select("item_id").eq("item_id", item), "winner")).toEqual([])
    })
})
