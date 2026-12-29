/**
 * Paid but not here (#2005, spec #2002): paid_not_here_rows, the open IPAS with a payment whose goods
 * aren't all here.
 *
 * `outsider` holds Purchasing access and raises; `finance` holds Finance access; `superAdmin` reads all.
 * `ordinary` is nobody to it; `technical` can open an IPAS (a signer) but has no Dashboard.
 * Payments and Transmittals are written with triggers off: their own rules are tested elsewhere.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { FIXTURE_DOMAIN, ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { purgeFixtureIpas, raiseAsPurchaser } from "./support/ipas.js"
import { purgeFixtureTransmittals } from "./support/transmittals.js"
import { makeSor } from "./support/rows.js"

const svc = () => serviceClient()
const manilaDay = (offset = 0) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date(Date.now() + offset * 86_400_000))

let poSeq = 0
let listRow
let sorId
let sorRef
const flagged = []

const line = (id, name, quantity, subtotal) => ({
    line_id: id, product_id: 7000 + id, name, quantity, unit: "Unit", price_unit: subtotal / (quantity || 1),
    price_subtotal: subtotal, taxes: [], analytic: [], brand: null,
})

/** Writes rows the way the database holds them, without the triggers that guard the screens. */
async function raw(work) {
    const client = await sql().connect()
    try {
        await client.query("begin")
        await client.query("set local session_replication_role = replica")
        const out = await work(client)
        await client.query("commit")
        return out
    } catch (error) {
        await client.query("rollback").catch(() => {})
        throw error
    } finally {
        client.release()
    }
}

async function raise({ lines = [line(1, "Pump", 10, 1000)], paid = [], sorIds = [], supplier = "Faraway Supplier" } = {}) {
    const po = `P9${String(200500 + (poSeq += 1)).padStart(6, "0")}`
    const { data, error } = await raiseAsPurchaser({
        p_po_number: po,
        p_priority: "high",
        p_source: "import",
        p_purpose: sorIds.length ? "project" : "inventory",
        p_sor_ids: sorIds,
        p_remarks: null,
        p_odoo_copy: {
            po: { id: 2005000 + poSeq, name: po, state: "purchase", company: "T3ck Trading", company_id: 1, currency: "USD", origin: null, partner_ref: null, amount_total: 1234 },
            supplier: { id: 9_300_000 + poSeq, name: supplier, contact: null },
            lines,
            receipts: { status: "pending", done: 0, total: 1 },
            bills: { count: 0, draft: 0 },
        },
    })
    if (error) throw new Error(`ipas_create ${po}: ${error.message}`)
    for (const [amount, daysAgo] of paid) await pay(data.id, amount, daysAgo)
    return data
}

const pay = (ipasId, amount, daysAgo) =>
    raw((db) =>
        db.query(
            `insert into public.ipas_payments (ipas_id, kind, paid_on, amount, method_id)
             select $1, 'down_payment', $2, $3, id from public.ipas_options where list = 'payment_method' limit 1`,
            [ipasId, manilaDay(-daysAgo), amount],
        ),
    )

const setIpas = (ipasId, patch) =>
    raw((db) => {
        const keys = Object.keys(patch)
        return db.query(
            `update public.ipas set ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")} where id = $1`,
            [ipasId, ...Object.values(patch)],
        )
    })

/** A Transmittal carrying PO lines: `lines` is [{ lineId, quantity, received?, rating? }]. */
const slip = (ipasId, lines, { state = "awaiting_check", technical = false, checked = true } = {}) =>
    raw(async (db) => {
        const { rows } = await db.query(
            `insert into public.transmittals (origin, priority, entity, check_warehouse, check_technical, prepared_by, state,
                                             submitted_at, cancelled_at, cancel_reason)
             values ('warehouse', 'low', 'T3ck Trading', true, $1, $2, $3,
                     case when $3 <> 'draft' then now() end,
                     case when $3 = 'cancelled' then now() end, case when $3 = 'cancelled' then 'wrong slip' end)
             returning id`,
            [technical, ids.outsider, state],
        )
        const id = rows[0].id
        for (const [position, l] of lines.entries()) {
            await db.query(
                `insert into public.transmittal_lines (transmittal_id, position, kind, ipas_id, odoo_po_line_id, description, quantity, quantity_received, wh_rating, wh_remark)
                 values ($1, $2, 'po_line', $3, $4, 'Goods', $5, $6, $7, case when $7 = 'na' then 'broken' end)`,
                [id, position + 1, ipasId, l.lineId, l.quantity, l.received ?? null, l.rating ?? null],
            )
        }
        await db.query(
            `insert into public.transmittal_stages (transmittal_id, stage, completed_at, completed_by)
             values ($1, 'warehouse_checking', case when $2 then now() end, case when $2 then $3::uuid end)`,
            [id, checked, ids.outsider],
        )
        return id
    })

const read = async (who) => (await clientFor(who)).rpc("paid_not_here_rows")
const rowOf = async (ipas, who = "finance") => {
    const { data, error } = await read(who)
    if (error) throw new Error(error.message)
    return data.find((r) => r.ipas_id === ipas.id) ?? null
}

beforeAll(async () => {
    await ensureCastLoaded()
    for (const [who, flag] of [["outsider", "has_purchasing_flow"], ["finance", "has_finance_flow"]]) {
        const { data: had } = await svc().from("employees").select(flag).eq("id", ids[who]).single()
        if (had?.[flag]) continue
        const { error } = await svc().from("employees").update({ [flag]: true }).eq("id", ids[who])
        if (error) throw error
        flagged.push([who, flag])
    }
    const { data, error } = await svc().from("ipas_signer_lists").insert({ list_key: "s1_approved", employee_id: ids.technical }).select("id").single()
    if (error) throw error
    listRow = data.id
    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
    sorRef = (await svc().from("sales_opportunities").select("sales_reference, sor_code").eq("id", sorId).single()).data
})

afterAll(async () => {
    await purgeFixtureTransmittals(`%@${FIXTURE_DOMAIN}`)
    await purgeFixtureIpas(`%@${FIXTURE_DOMAIN}`)
    await svc().from("ipas_signer_lists").delete().eq("id", listRow)
    await svc().from("sales_opportunities").delete().eq("id", sorId)
    for (const [who, flag] of flagged) await svc().from("employees").update({ [flag]: false }).eq("id", ids[who])
})

describe("what is on the list", () => {
    it("shows a paid order with the days since the first payment, its SOR and what is missing", async () => {
        const ipas = await raise({ paid: [[100, 9], [50, 2]], sorIds: [sorId] })
        const row = await rowOf(ipas)
        expect(row).toMatchObject({
            ipas_number: ipas.number,
            supplier: "Faraway Supplier",
            first_paid_on: manilaDay(-9),
            days_waited: 9,
            expected_on: null,
            sors: [{ id: sorId, reference: sorRef.sales_reference ?? sorRef.sor_code }],
            missing: [{ line_id: 1, name: "Pump", unit: "Unit", ordered: 10, received: 0, missing: 10 }],
        })
    })

    it("keeps a part delivery with what is still missing, and drops it once every line is here", async () => {
        const ipas = await raise({ lines: [line(1, "Pump", 10, 1000), line(2, "Hose", 4, 40)], paid: [[100, 3]] })
        await slip(ipas.id, [{ lineId: 1, quantity: 6 }, { lineId: 2, quantity: 4 }])
        expect((await rowOf(ipas)).missing).toEqual([{ line_id: 1, name: "Pump", unit: "Unit", ordered: 10, received: 6, missing: 4 }])
        await slip(ipas.id, [{ lineId: 1, quantity: 4 }])
        expect(await rowOf(ipas)).toBeNull()
    })

    it("counts a typed quantity at once, else the quantity once the slip is checked", async () => {
        const ipas = await raise({ paid: [[100, 1]] })
        const left = async () => (await rowOf(ipas)).missing[0].missing
        await slip(ipas.id, [{ lineId: 1, quantity: 5 }], { state: "warehouse_checking", checked: false })
        expect(await left()).toBe(10)
        await slip(ipas.id, [{ lineId: 1, quantity: 5, received: 2 }], { state: "warehouse_checking", checked: false })
        expect(await left()).toBe(8)
        // With Technical ticked, the Warehouse stage alone does not count it.
        await slip(ipas.id, [{ lineId: 1, quantity: 5 }], { state: "technical_inspection", technical: true })
        expect(await left()).toBe(8)
    })

    it("does not count a draft or cancelled slip, or goods rated NA", async () => {
        const ipas = await raise({ paid: [[100, 1]] })
        await slip(ipas.id, [{ lineId: 1, quantity: 10 }], { state: "draft" })
        await slip(ipas.id, [{ lineId: 1, quantity: 10 }], { state: "cancelled" })
        await slip(ipas.id, [{ lineId: 1, quantity: 10, rating: "na" }])
        expect((await rowOf(ipas)).missing[0].missing).toBe(10)
    })

    it("leaves out an unpaid, filed, cancelled, or Delivered order", async () => {
        const unpaid = await raise()
        const gone = []
        for (const patch of [
            { state: "filed", filed_at: new Date().toISOString() },
            { state: "cancelled", cancel_reason: "fixture", cancelled_at: new Date().toISOString() },
            { status: "delivered" },
            { status: "done" },
            { status: "for_payment", status_before_payment: "delivered" },
            { direct_delivery: true, status: "delivered" },
        ]) {
            const ipas = await raise({ paid: [[100, 1]] })
            expect(await rowOf(ipas)).not.toBeNull()
            await setIpas(ipas.id, patch)
            gone.push(await rowOf(ipas))
        }
        expect(await rowOf(unpaid)).toBeNull()
        expect(gone).toEqual([null, null, null, null, null, null])
    })

    it("keeps a paid Direct delivery until its Status says Delivered", async () => {
        const ipas = await raise({ paid: [[100, 1]] })
        await setIpas(ipas.id, { direct_delivery: true })
        expect(await rowOf(ipas)).not.toBeNull()
    })

    it("carries the expected day, and puts the longest wait on top", async () => {
        const newer = await raise({ paid: [[100, 20]] })
        const older = await raise({ paid: [[100, 40]] })
        await setIpas(older.id, { expected_on: manilaDay(-2) })
        const { data } = await read("finance")
        const order = data.map((r) => r.ipas_id)
        expect(order.indexOf(older.id)).toBeLessThan(order.indexOf(newer.id))
        expect(data.find((r) => r.ipas_id === older.id).expected_on).toBe(manilaDay(-2))
        expect(data.map((r) => r.days_waited)).toEqual([...data.map((r) => r.days_waited)].sort((a, b) => b - a))
    })
})

describe("who reads it", () => {
    let ipas
    beforeAll(async () => {
        ipas = await raise({ paid: [[100, 4], [50.5, 1]] })
    })

    it("gives Purchasing, Finance and a Super Admin the amounts", async () => {
        for (const who of ["outsider", "finance", "superAdmin"]) {
            const row = await rowOf(ipas, who)
            expect(row).toMatchObject({ paid_amount: 150.5, order_amount: 1234, currency: "USD" })
        }
    })

    it("takes the typed P.I/QT Amount as the order amount", async () => {
        await setIpas(ipas.id, { pi_qt_amount: 999 })
        expect((await rowOf(ipas)).order_amount).toBe(999)
    })

    it("gives nothing to someone without the Purchasing Dashboard, even one who can open an IPAS", async () => {
        for (const who of ["ordinary", "technical"]) {
            const { data, error } = await read(who)
            expect(error).toBeNull()
            expect(data).toEqual([])
        }
    })

    it("refuses someone not signed in", async () => {
        const { error } = await anonymousClient().rpc("paid_not_here_rows")
        expect(error?.code).toBe("42501")
    })
})
