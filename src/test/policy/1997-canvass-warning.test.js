/**
 * The Canvass's line about each supplier's past (#1997, spec #1994): canvass_supplier_history.
 *
 * `outsider` holds Purchasing access; `ordinary` raised the request and reads its Canvass but no IPAS;
 * `finance` has no part in the request. IPAS status days and Transmittals are written with triggers
 * off: their own rules are tested elsewhere.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { FIXTURE_DOMAIN, ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { purgeFixtureIpas, raiseAsPurchaser } from "./support/ipas.js"
import { purgeFixtureTransmittals } from "./support/transmittals.js"
import { setPurchaser } from "./support/accreditation.js"

const svc = () => serviceClient()
const TROUBLED = 9_199_701
const CLEAN = 9_199_702
const NEVER = 9_199_703
const OLD = 9_199_704
const flagged = []
let requestId
let canvassId
let poSeq = 0
const supplierIds = {}

const day = (offset) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date(Date.now() + offset * 86_400_000))

async function run(query, values) {
    const client = await sql().connect()
    try {
        await client.query("begin")
        await client.query("set local session_replication_role = replica")
        const out = await client.query(query, values)
        await client.query("commit")
        return out
    } catch (error) {
        await client.query("rollback").catch(() => {})
        throw error
    } finally {
        client.release()
    }
}

const call = async (who, name, args) => {
    const { data, error } = await (await clientFor(who)).rpc(name, args)
    if (error) throw new Error(`${name}: ${error.message}`)
    return data
}
const history = async (who) =>
    Object.fromEntries((await call(who, "canvass_supplier_history", { p_canvass_id: canvassId })).map((r) => [r.supplier_id, r]))

/** An IPAS of `supplier`, with one slip line per item, found `slipDay` days from today. */
async function order(supplier, items = [], slipDay = -5) {
    const po = `P9${String(199700 + (poSeq += 1)).padStart(6, "0")}`
    const { data, error } = await raiseAsPurchaser({
        p_po_number: po,
        p_priority: "high",
        p_source: "import",
        p_purpose: "inventory",
        p_sor_ids: [],
        p_remarks: null,
        p_odoo_copy: {
            po: { id: 1997000 + poSeq, name: po, state: "purchase", company: "T3ck Trading", company_id: 1, currency: "USD", origin: null, partner_ref: null, amount_total: 10 },
            supplier: { id: supplier, name: "[policy-tier] Vantor Supply", contact: null },
            lines: [{ line_id: 1, product_id: 1, name: "Valve", quantity: 10, unit: "pc", price_unit: 1, price_subtotal: 10, taxes: [], analytic: [], brand: null }],
            receipts: { status: "pending", done: 0, total: 1 },
            bills: { count: 0, draft: 0 },
        },
    })
    if (error) throw new Error(`ipas_create ${po}: ${error.message}`)
    if (items.length === 0) return data
    const { rows } = await run(
        `insert into public.transmittals (origin, priority, entity, check_warehouse, prepared_by, state, submitted_at)
         values ('warehouse', 'low', 'T3ck Trading', true, $1, 'awaiting_check', $2) returning id`,
        [ids.outsider, `${day(slipDay)}T12:00:00+08:00`],
    )
    for (const [position, l] of items.entries()) {
        await run(
            `insert into public.transmittal_lines (transmittal_id, position, kind, ipas_id, odoo_po_line_id, description, quantity, quantity_received, wh_rating, wh_remark)
             values ($1, $2, 'po_line', $3, 1, $4, 6, $5, $6, case when $6 = 'na' then 'cracked' end)`,
            [rows[0].id, position + 1, data.id, `Item ${position}`, l.received ?? null, l.rating ?? null],
        )
    }
    return data
}

beforeAll(async () => {
    await ensureCastLoaded()
    const { data: had } = await svc().from("employees").select("has_purchasing_flow").eq("id", ids.outsider).single()
    if (!had?.has_purchasing_flow) {
        const { error } = await svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider)
        if (error) throw error
        flagged.push(ids.outsider)
    }
    await setPurchaser(true)

    await order(TROUBLED, [{ rating: "na" }, { received: 5 }])
    await order(TROUBLED, [{ rating: "na" }])
    // Later than the 20 days promised on the Canvass below.
    const late = await order(TROUBLED)
    for (const [step, offset] of [["ordered", -40], ["delivered", -10]]) {
        await run("insert into public.ipas_status_steps (ipas_id, step, reached_on) values ($1, $2, $3)", [late.id, step, day(offset)])
    }
    await order(CLEAN, [{}])
    await order(OLD, [{ rating: "na" }], -400)

    requestId = await call("ordinary", "purchase_request_open", { p_title: "[policy-tier] Vantor", p_items: [{ name: "Vantor line", quantity: 10, unit: "pc" }] })
    const { data: item } = await svc().from("purchase_request_items").select("id").eq("request_id", requestId).single()
    for (const [key, odooId] of [["troubled", TROUBLED], ["clean", CLEAN], ["never", NEVER], ["old", OLD], ["typed", null]]) {
        const added = await call("outsider", "canvass_add_supplier", {
            p_request_id: requestId,
            p_supplier: { supplier_name: `[policy-tier] Vantor ${key}`, lead_time_days: 20, odoo_supplier_id: odooId },
            p_price: {},
        })
        supplierIds[key] = added.supplier.id
        canvassId = added.supplier.canvass_id
    }
    await run("insert into public.request_canvass_winners (item_id, supplier_id, reason) values ($1, $2, 'cheapest')", [item.id, supplierIds.troubled])
    await run("update public.purchase_request_items set po_number = $2 where id = $1", [item.id, late.po_number])
})

afterAll(async () => {
    await purgeFixtureTransmittals(`%@${FIXTURE_DOMAIN}`)
    await purgeFixtureIpas(`%@${FIXTURE_DOMAIN}`)
    await svc().from("request_canvasses").delete().eq("request_id", requestId)
    await svc().from("purchase_request_items").delete().eq("request_id", requestId)
    await svc().from("purchase_request_messages").delete().eq("request_id", requestId)
    await svc().from("purchase_request_members").delete().eq("request_id", requestId)
    await svc().from("purchase_requests").delete().eq("id", requestId)
    await setPurchaser(false)
    for (const id of flagged) await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", id)
})

describe("canvass_supplier_history", () => {
    it("counts each linked supplier's problems of the last 12 months", async () => {
        const by = await history("outsider")
        expect(by[supplierIds.troubled]).toMatchObject({ odoo_supplier_id: TROUBLED, no_orders: false, late: 1, damaged: 2, short: 1 })
        expect(by[supplierIds.clean]).toMatchObject({ no_orders: false, late: 0, damaged: 0, short: 0 })
        expect(by[supplierIds.old]).toMatchObject({ no_orders: false, damaged: 0 })
    })

    it("says which supplier has no order at all, and which name nobody linked", async () => {
        const by = await history("outsider")
        expect(by[supplierIds.never]).toMatchObject({ no_orders: true, late: 0, damaged: 0, short: 0 })
        expect(by[supplierIds.typed]).toMatchObject({ odoo_supplier_id: null, no_orders: true, late: 0, damaged: 0, short: 0 })
    })

    it("claims no history to a reader of the Canvass who reads no IPAS", async () => {
        const by = await history("ordinary")
        for (const row of Object.values(by)) expect(row).toMatchObject({ no_orders: false, late: 0, damaged: 0, short: 0 })
        expect(Object.keys(by).length).toBe(4)
    })

    it("answers nothing to who may not read the Canvass, and refuses a stranger", async () => {
        expect(await history("finance")).toEqual({})
        const { error } = await anonymousClient().rpc("canvass_supplier_history", { p_canvass_id: canvassId })
        expect(error?.code).toBe("42501")
    })
})

describe("canvass_supplier_history and someone who has left", () => {
    it("answers nothing to a former employee who used to read the Canvass", async () => {
        expect(Object.keys(await history("ordinary")).length).toBeGreaterThan(0)
        await run("update public.employees set is_deleted = true where id = $1", [ids.ordinary])
        try {
            expect(await history("ordinary")).toEqual({})
        } finally {
            await run("update public.employees set is_deleted = false where id = $1", [ids.ordinary])
        }
    })
})
