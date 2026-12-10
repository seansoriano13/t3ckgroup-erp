/**
 * An IPAS starts with the S0 Evaluation's Compliance Requirements (#1591, spec #1579): `ipas_compliance_from_s0`
 * reads the kinds through the Requested Items bought on the IPAS's PO, writes nothing, and says nothing for an
 * answered, filed or older IPAS.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"
import { purgeCostingForSors } from "./support/costing.js"
import { purgeFixtureIpas, raiseAsPurchaser } from "./support/ipas.js"

const svc = () => serviceClient()
const asSvc = async (query, what) => {
    const { data, error } = await query
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}
const from = async (who, ipasId) => (await (await clientFor(who)).rpc("ipas_compliance_from_s0", { p_ipas_id: ipasId })).data

let sor, requestId, productA, productB, kindA, kindB, seq = 0
const sorIds = []

async function raise(po) {
    const { data, error } = await raiseAsPurchaser({
        p_po_number: po, p_priority: "high", p_source: "local", p_purpose: "inventory", p_sor_ids: [], p_remarks: null,
        p_odoo_copy: {
            po: { id: 1591000 + (seq += 1), name: po, state: "purchase", company: "T3ck Trading", company_id: 1, currency: "Php", origin: null, partner_ref: null },
            supplier: { id: 9_591_000 + seq, name: "Supplier", contact: null },
            lines: [{ line_id: 1591500 + seq * 10, product_id: 7720, name: "Item 1", quantity: 1, unit: "Unit", price_unit: 100, price_subtotal: 100, taxes: [], analytic: [], brand: null }],
            receipts: { status: "pending", done: 0, total: 1 }, bills: { count: 0, draft: 0 },
        },
    })
    if (error) throw new Error(`raise ${po}: ${error.message}`)
    return data
}
const buy = (component, po) =>
    asSvc(svc().from("purchase_request_items").insert({ request_id: requestId, source: "component", component_id: component, name: "x", quantity: 1, status: "purchased", po_number: po, requested_by: ids.dealOwner }), "item")
const setAnswer = (component, fields) => asSvc(svc().from("costing_components").update(fields).eq("id", component), "answer")

beforeAll(async () => {
    await ensureCastLoaded()
    await asSvc(svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider), "purchasing flag")
    sor = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
    sorIds.push(sor)
    const matrix = (await svc().rpc("costing_open_matrix", { p_opportunity_id: sor })).data
    const line = (await asSvc(svc().from("costing_tender_lines").insert({ matrix_id: matrix, position: 1, tender_specification: "L", quantity: 1, created_by: ids.dealOwner }).select("id").single(), "line")).id
    const products = await asSvc(svc().from("costing_components").insert([{ tender_line_id: line, position: 1, name: "Hose", quantity: 1 }, { tender_line_id: line, position: 2, name: "Gauge", quantity: 1 }]).select("id").order("position"), "products")
    ;[productA, productB] = products.map((p) => p.id)
    requestId = (await asSvc(svc().from("purchase_requests").insert({ opportunity_id: sor, created_by: ids.dealOwner }).select("id").single(), "request")).id
    kindA = (await asSvc(svc().from("ipas_options").insert({ list: "compliance_kind", label: `${MARKER} DENR 1591` }).select("id").single(), "kind A")).id
    kindB = (await asSvc(svc().from("ipas_options").insert({ list: "compliance_kind", label: `${MARKER} FDA 1591`, active: false }).select("id").single(), "kind B")).id
})

afterAll(async () => {
    await purgeFixtureIpas("%@test.t3ck%").catch(() => {})
    await svc().from("purchase_request_items").delete().eq("request_id", requestId)
    await svc().from("purchase_requests").delete().eq("id", requestId)
    await purgeCostingForSors(sorIds)
    await svc().from("sales_opportunities").delete().in("id", sorIds)
    await svc().from("ipas_options").delete().in("id", [kindA, kindB])
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
})

describe("ipas_compliance_from_s0", () => {
    it("returns the union of the kinds its products need, retired ones included, and writes nothing", async () => {
        const ipas = await raise("P9159100001")
        await buy(productA, "P9159100001")
        await buy(productB, "P9159100001")
        await setAnswer(productA, { cr_answer: "kinds", cr_kind_ids: [kindA] })
        await setAnswer(productB, { cr_answer: "kinds", cr_kind_ids: [kindA, kindB] })
        const start = await from("outsider", ipas.id)
        expect(start.state).toBe("kinds")
        expect(start.kinds.map((k) => k.kind_id).sort()).toEqual([kindA, kindB].sort())
        const row = await asSvc(svc().from("ipas").select("compliance_needed, compliance_answered_by").eq("id", ipas.id).single(), "ipas")
        expect(row).toEqual({ compliance_needed: null, compliance_answered_by: null })
    })

    it("starts as none only when every linked product is None needed", async () => {
        const ipas = await raise("P9159100002")
        await buy(productA, "P9159100002")
        await buy(productB, "P9159100002")
        await setAnswer(productA, { cr_answer: "none", cr_kind_ids: [] })
        await setAnswer(productB, { cr_answer: null, cr_kind_ids: [] })
        expect(await from("outsider", ipas.id)).toBeNull()
        await setAnswer(productB, { cr_answer: "none", cr_kind_ids: [] })
        expect(await from("outsider", ipas.id)).toEqual({ state: "none", kinds: [] })
    })

    it("is null with no linked product, for an answered IPAS and for someone who cannot read IPAS", async () => {
        const unlinked = await raise("P9159100003")
        expect(await from("outsider", unlinked.id)).toBeNull()
        const answered = await raise("P9159100004")
        await buy(productA, "P9159100004")
        await setAnswer(productA, { cr_answer: "kinds", cr_kind_ids: [kindA] })
        expect(await from("dealOwner", answered.id)).toBeNull()
        expect((await from("outsider", answered.id)).state).toBe("kinds")
        await asSvc(svc().from("ipas").update({ compliance_needed: false }).eq("id", answered.id), "answer")
        expect(await from("outsider", answered.id)).toBeNull()
    })
})
