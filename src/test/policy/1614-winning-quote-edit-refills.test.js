/**
 * P3: a winner filled the request line's price and the Component's Acquire
 * and Offer Specification only at the pick. Editing the winning quote, or the
 * winning supplier's rate or currency, left the old figures behind. Those
 * edits now fill again; a losing quote's edit and a Purchased line do not.
 * 20270115120100_winning_quote_edit_refills.sql
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"
import { purgeCostingForSors } from "./support/costing.js"

const svc = () => serviceClient()
let sorId, request, comp, item, winner, loser, usd

const asSvc = async (query, what) => {
    const { data, error } = await query
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}
const addSupplier = async (supplier, price = {}) => {
    const { data, error } = await (await clientFor("outsider")).rpc("canvass_add_supplier", { p_request_id: request, p_supplier: supplier, p_price: price })
    if (error) throw new Error(`canvass_add_supplier: ${error.message}`)
    return data.supplier.id
}
const saveQuote = async (supplier, quote, price) =>
    (await clientFor("outsider")).rpc("canvass_save_quote", { p_supplier_id: supplier, p_item_id: item, p_quote: quote, p_price: price })
const pick = async (supplier) =>
    (await clientFor("outsider")).from("request_canvass_winners").upsert({ item_id: item, supplier_id: supplier, reason: "Best price" }, { onConflict: "item_id" })
const linePrice = async () => asSvc(svc().from("purchase_request_item_prices").select("*").eq("item_id", item).single(), "line price")
const acquire = async () => Number((await asSvc(svc().from("costing_component_costs").select("acquire_unit").eq("component_id", comp).single(), "costs")).acquire_unit)
const spec = async () => (await asSvc(svc().from("costing_components").select("offer_specification").eq("id", comp).single(), "component")).offer_specification

beforeAll(async () => {
    await ensureCastLoaded()
    await asSvc(svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider), "purchasing flag")
    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
    const matrixId = (await svc().rpc("costing_open_matrix", { p_opportunity_id: sorId })).data
    const lineId = (await asSvc(svc().from("costing_tender_lines").insert({ matrix_id: matrixId, position: 1, tender_specification: "Stretcher", quantity: 1 }).select("id").single(), "Tender Line")).id
    comp = (await asSvc(svc().from("costing_components").insert({ tender_line_id: lineId, position: 1, name: "Component 1", quantity: 1 }).select("id").single(), "Component")).id
    request = (await asSvc(svc().from("purchase_requests").insert({ opportunity_id: sorId, created_by: ids.dealOwner }).select("id").single(), "request")).id
    for (const [employee, side] of [[ids.outsider, "purchasing"], [ids.dealOwner, "sales"]]) {
        await asSvc(svc().from("purchase_request_members").upsert({ request_id: request, employee_id: employee, side }, { onConflict: "request_id,employee_id" }), "member")
    }
    item = (await asSvc(svc().from("purchase_request_items").insert({ request_id: request, source: "component", component_id: comp, name: "Stretcher", quantity: 1, requested_by: ids.dealOwner }).select("id").single(), "item")).id
    winner = await addSupplier({ supplier_name: `${MARKER} Refill A` })
    loser = await addSupplier({ supplier_name: `${MARKER} Refill B` })
    usd = await addSupplier({ supplier_name: `${MARKER} Refill C`, currency: "USD" }, { comparison_rate: 60 })
    for (const [s, desc, price] of [[winner, "Folding stretcher", 1000], [loser, "Rigid stretcher", 1200], [usd, "Imported stretcher", 20]]) {
        const saved = await saveQuote(s, { description: desc }, { unit_price: price })
        if (saved.error) throw new Error(`canvass_save_quote: ${saved.error.message}`)
    }
    const picked = await pick(winner)
    if (picked.error) throw new Error(`pick: ${picked.error.message}`)
})

afterAll(async () => {
    await svc().from("request_canvasses").delete().eq("request_id", request)
    await svc().from("purchase_request_item_prices").delete().eq("item_id", item)
    await svc().from("purchase_request_items").delete().eq("request_id", request)
    await svc().from("purchase_request_messages").delete().eq("request_id", request)
    await svc().from("purchase_request_members").delete().eq("request_id", request)
    await svc().from("purchase_requests").delete().eq("id", request)
    await purgeCostingForSors([sorId])
    await svc().from("sales_opportunities").delete().eq("id", sorId)
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
})

describe("editing the winning quote (P3)", () => {
    it("starts from what the pick filled", async () => {
        expect(Number((await linePrice()).unit_price)).toBe(1000)
        expect(await acquire()).toBe(1000)
        expect(await spec()).toBe("Folding stretcher")
    })

    it("fills the new price into the request line and the Acquire", async () => {
        expect((await saveQuote(winner, {}, { unit_price: 950 })).error).toBeNull()
        expect(Number((await linePrice()).unit_price)).toBe(950)
        expect(await acquire()).toBe(950)
    })

    it("fills the new description into the Offer Specification", async () => {
        expect((await saveQuote(winner, { description: "Folding stretcher, aluminium" }, {})).error).toBeNull()
        expect(await spec()).toBe("Folding stretcher, aluminium")
    })

    it("leaves the figures alone when a losing quote changes", async () => {
        expect((await saveQuote(loser, { description: "Cheaper now" }, { unit_price: 900 })).error).toBeNull()
        expect(Number((await linePrice()).unit_price)).toBe(950)
        expect(await spec()).toBe("Folding stretcher, aluminium")
    })
})

describe("a foreign winner's rate (P3)", () => {
    beforeAll(async () => {
        const picked = await pick(usd)
        if (picked.error) throw new Error(`pick: ${picked.error.message}`)
    })

    it("turns the price into pesos again at the new rate", async () => {
        expect(await acquire()).toBe(1200)
        const { error } = await (await clientFor("outsider")).from("request_canvass_supplier_prices").update({ comparison_rate: 58 }).eq("supplier_id", usd)
        expect(error).toBeNull()
        expect(await acquire()).toBe(1160)
        expect(Number((await linePrice()).comparison_rate)).toBe(58)
    })
})
