/**
 * What a P0 line has left counts what arrived (migration 20270118100000, Idea batch 3 item 1).
 *   - A short delivery: the Warehouse records fewer received than the slip carries, and the rest
 *     is still left to deliver. A slip for the rest fits, with no over-claim warning.
 *   - A line the Warehouse rated NA and Technical then passed GC counts as delivered.
 *   - A line whose latest rating is NA still counts as not delivered.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded, castEmail } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { raiseAsPurchaser } from "./support/ipas.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)

let poSeq = 0
const nextPo = () => `P8${String(20000 + (poSeq += 1)).padStart(6, "0")}`

const line = (id, name, quantity, unit = "Unit") => ({
    line_id: id, product_id: 5350, name, quantity, unit, price_unit: 100, price_subtotal: 100 * quantity,
    taxes: [], analytic: [], brand: "SCORPE",
})

async function raiseIpas(quantity) {
    const po = nextPo()
    const lineId = 982000 + poSeq * 10 + 1
    const { data, error } = await raiseAsPurchaser({
        p_po_number: po,
        p_priority: "high",
        p_source: "local",
        p_purpose: "inventory",
        p_sor_ids: [],
        p_remarks: null,
        p_odoo_copy: {
            po: { id: lineId, name: po, state: "purchase", company: "T3ck Trading", company_id: 1, currency: "Php", origin: null, partner_ref: null },
            supplier: { id: 553, name: "Scorpe Technologies", contact: null },
            lines: [line(lineId, "Cable", quantity)],
            receipts: { status: "pending", done: 0, total: 1 },
            bills: { count: 0, draft: 0 },
        },
    })
    if (error) throw new Error(`ipas_create ${po}: ${error.message}`)
    return { ...data, lineId }
}

const WAREHOUSE_ONLY = { origin: "purchasing", check_warehouse: true, check_technical: false, priority: "high", entity: "T3ck Trading" }
const BOTH = { ...WAREHOUSE_ONLY, check_technical: true }

const slip = (ipas, quantity, header = WAREHOUSE_ONLY) =>
    rpc("warehouse", "transmittal_create", {
        p_fields: header,
        p_product_ids: [],
        p_reference_ids: [],
        p_lines: [{ kind: "po_line", ipas_id: ipas.id, odoo_po_line_id: ipas.lineId, quantity }],
    })

const leftOf = async (ipas) => {
    const { data, error } = await rpc("warehouse", "transmittal_ipas_po_lines", { p_ipas_number: ipas.number })
    expect(error).toBeNull()
    return Number(data.find((r) => r.odoo_po_line_id === ipas.lineId).left)
}

const lineOf = async (transmittalId) => {
    const { data, error } = await svc().from("transmittal_lines").select("id").eq("transmittal_id", transmittalId)
    expect(error).toBeNull()
    return data[0].id
}

beforeAll(async () => {
    await ensureCastLoaded()
    const flag = await svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider)
    if (flag.error) throw flag.error
    const { error } = await svc()
        .from("ipas_signer_lists")
        .upsert({ list_key: "transmittal_warehouse", employee_id: ids.warehouse }, { onConflict: "list_key,employee_id" })
    if (error) throw new Error(`Seeding the warehouse list for ${castEmail("warehouse")}: ${error.message}`)
})

afterAll(async () => {
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
    await svc().from("ipas_signer_lists").delete().eq("employee_id", ids.warehouse).eq("list_key", "transmittal_warehouse")
})

describe("a short delivery", () => {
    it("leaves the missing quantity to deliver, and a slip for it fits", async () => {
        const ipas = await raiseIpas(512)
        const first = await slip(ipas, 512)
        expect(first.error).toBeNull()
        expect(await leftOf(ipas)).toBe(0)

        const submitted = await rpc("warehouse", "transmittal_submit", { p_transmittal_id: first.data.id })
        expect(submitted.error).toBeNull()
        const rated = await rpc("warehouse", "transmittal_rate", {
            p_transmittal_id: first.data.id,
            p_line_ratings: [{ line_id: await lineOf(first.data.id), rating: "gc", quantity_received: 1 }],
        })
        expect(rated.error).toBeNull()
        expect(await leftOf(ipas)).toBe(511)

        const picked = await rpc("warehouse", "transmittal_pickable_po_lines", { p_search: ipas.po_number })
        expect(picked.error).toBeNull()
        expect(Number(picked.data[0].left)).toBe(511)

        const rest = await slip(ipas, 511)
        expect(rest.error).toBeNull()
        expect(rest.data.warnings).toEqual([])
        expect(await leftOf(ipas)).toBe(0)
    })

    it("never shows less than zero left when more arrived than the slip carried", async () => {
        const ipas = await raiseIpas(2)
        const first = await slip(ipas, 2)
        await rpc("warehouse", "transmittal_submit", { p_transmittal_id: first.data.id })
        const rated = await rpc("warehouse", "transmittal_rate", {
            p_transmittal_id: first.data.id,
            p_line_ratings: [{ line_id: await lineOf(first.data.id), rating: "gc", quantity_received: 5 }],
        })
        expect(rated.error).toBeNull()
        expect(await leftOf(ipas)).toBe(0)
    })
})

describe("the latest rating decides an NA", () => {
    it("counts a Warehouse NA that Technical passed GC as delivered", async () => {
        const ipas = await raiseIpas(5)
        const first = await slip(ipas, 5, BOTH)
        expect(first.error).toBeNull()

        const na = await svc().from("transmittal_lines").update({ wh_rating: "na", wh_remark: "Box dented" }).eq("transmittal_id", first.data.id)
        expect(na.error).toBeNull()
        expect(await leftOf(ipas)).toBe(5)

        const gc = await svc().from("transmittal_lines").update({ tech_rating: "gc" }).eq("transmittal_id", first.data.id)
        expect(gc.error).toBeNull()
        expect(await leftOf(ipas)).toBe(0)
    })

    it("counts a line Technical rated NA as not delivered, whatever the Warehouse said", async () => {
        const ipas = await raiseIpas(5)
        const first = await slip(ipas, 5, BOTH)
        const rated = await svc()
            .from("transmittal_lines")
            .update({ wh_rating: "gc", tech_rating: "na", tech_remark: "Fails power-on test" })
            .eq("transmittal_id", first.data.id)
        expect(rated.error).toBeNull()
        expect(await leftOf(ipas)).toBe(5)
    })
})
