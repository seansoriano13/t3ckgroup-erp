/**
 * One Landed Cost calculation (#283). The database's `_ipas_landed_cost` is the real one: the IPAS
 * page reads it through `ipas_landed_cost`, the Costing Matrix and the SOR summary through
 * `ipas_line_landed_costs`. The fake database answers with src/test/stubs/landedCostFake.js. This
 * runs #244's fixtures through both and holds them equal, so the fake can't drift from the truth.
 *
 * Also: `ipas_landed_cost` answers whoever may read the IPAS's payments (ipas_can_read) and gives
 * null to anyone else; `ipas_line_landed_costs` agrees with it line for line.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { purgeIpas } from "./support/ipas.js"
import { computeLandedCost } from "../stubs/landedCostFake.js"

const svc = () => serviceClient()
const RUN = Date.now() % 100000
let seq = 0
const made = []
let method, kind, kindLabel

const line = (id, quantity, price_unit, over = {}) => ({ line_id: id, name: `Item ${id}`, quantity, unit: "Unit", price_unit, brand: null, ...over })

async function makeIpas({ currency = "Php", lines, split = "value", status = "encoding", payments = [], charges = [], filed = false, freight = null, asks = [] }) {
    seq += 1
    const po = `P96${RUN}${String(seq).padStart(2, "0")}`
    const copy = { po: { name: po, currency }, supplier: { id: 1, name: "Supplier" }, lines }
    const client = await sql().connect()
    try {
        await client.query("begin")
        await client.query("set local session_replication_role = replica")
        const { rows } = await client.query(
            `insert into public.ipas (po_number, priority, source, purpose, odoo_copy, created_by, landed_cost_split, computation_status, state)
             values ($1, 'high', 'local', 'supplies', $2, $3, $4, $5, $6) returning id`,
            [po, copy, ids.outsider, split, status, filed ? "filed" : "open"],
        )
        const id = rows[0].id
        if (freight) {
            await client.query(
                `update public.ipas set freight_amount = $2, freight_currency = $3, freight_billed_by_supplier = $4 where id = $1`,
                [id, freight.amount, freight.currency, Boolean(freight.billedBySupplier)],
            )
        }
        for (const p of payments) {
            await client.query(
                `insert into public.ipas_payments (ipas_id, kind, paid_on, amount, php_debited, charge_fee_php, method_id, created_by)
                 values ($1, $2, current_date, $3, $4, $5, $6, $7)`,
                [id, p.kind, p.amount, p.php_debited ?? null, p.charge_fee_php ?? 0, method, ids.outsider],
            )
        }
        for (const amount of charges) {
            await client.query(`insert into public.ipas_charges (ipas_id, kind_id, charged_on, amount_php, created_by) values ($1, $2, current_date, $3, $4)`, [
                id,
                kind,
                amount,
                ids.outsider,
            ])
        }
        // #1642: asks. `kind` is the charge kind (or none: a supplier ask); `closed` marks one already paid or withdrawn.
        for (const a of asks) {
            const isCharge = a.purpose === "charge"
            await client.query(
                `insert into public.ipas_payment_asks (ipas_id, amount, purpose, priority, asked_by, charge_kind_id, currency, closed_at, closed_reason)
                 values ($1, $2, $3, 'high', $4, $5, $6, $7, $8)`,
                [id, a.amount, a.purpose, ids.outsider, isCharge ? kind : null, a.currency ?? null, a.closed ? new Date() : null, a.closed ? "withdrawn" : null],
            )
        }
        await client.query("commit")
        made.push(id)
        return { id, copy }
    } catch (error) {
        await client.query("rollback").catch(() => {})
        throw error
    } finally {
        client.release()
    }
}

const fromDb = async (id) => (await sql().query(`select public._ipas_landed_cost($1) as r`, [id])).rows[0].r

// Numbers to six places, so a float and an exact decimal of the same value compare equal.
const norm = (value) => {
    if (typeof value === "number") return Math.round(value * 1e6) / 1e6
    if (Array.isArray(value)) return value.map(norm)
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, norm(v)]))
    return value
}

// The estimated payments' row ids are the database's, and payments paid on one day come in no fixed
// order there: compare them by kind, without the ids.
const sameOrder = (result) => ({
    ...result,
    reasons: result.reasons && {
        ...result.reasons,
        openAsks: {
            ...result.reasons.openAsks,
            // Asks open in one go share a timestamp, so the database has no fixed order for them; and the ask ids are its own.
            items: result.reasons.openAsks.items.map(({ askId: _askId, ...rest }) => rest).sort((a, b) => a.amount - b.amount || a.currency.localeCompare(b.currency)),
        },
        // ADR 0060: blank charges share a created_at in a fixture, and their ids are the database's.
        blankCharges: result.reasons.blankCharges && {
            ...result.reasons.blankCharges,
            items: result.reasons.blankCharges.items.map(({ chargeId: _chargeId, ...rest }) => rest),
        },
    },
    estimates: (result.estimates ?? []).map(({ paymentId: _paymentId, ...rest }) => rest).sort((a, b) => a.kind.localeCompare(b.kind)),
})

beforeAll(async () => {
    await ensureCastLoaded()
    const option = async (list) => (await sql().query(`select id from public.ipas_options where list = $1 order by sort limit 1`, [list])).rows[0].id
    method = await option("payment_method")
    kind = await option("charge_kind")
    kindLabel = (await sql().query(`select label from public.ipas_options where id = $1`, [kind])).rows[0].label
    // A currency of this test's own, for the estimate fixtures (#604); "YYY" is left without any rate.
    await svc().from("currency_rates").delete().eq("currency", "ZZZ")
    await svc().from("currency_rate_currencies").delete().eq("currency", "ZZZ")
    await sql().query(`insert into public.currency_rate_currencies (currency) values ('ZZZ')`)
    await sql().query(`insert into public.currency_rates (currency, rate_date, php_per_unit, source) values ('ZZZ', '2000-01-01', 55.5, 'test')`)
})

afterAll(async () => {
    await purgeIpas(made)
    await svc().from("currency_rates").delete().eq("currency", "ZZZ")
    await svc().from("currency_rate_currencies").delete().eq("currency", "ZZZ")
})

const REFERENCE_RATES = [{ currency: "ZZZ", rate_date: "2000-01-01", php_per_unit: 55.5 }]

const FIXTURES = {
    "P02552, a peso PO with no charges": { lines: [line(1, 6, 1250)] },
    "a peso PO spread by value": { lines: [line(1, 3, 1000), line(2, 1, 333.33), line(3, 7, 12.5)], charges: [1000, 2000], payments: [{ kind: "payment", amount: 500, charge_fee_php: 75 }] },
    "a peso PO spread by quantity": { split: "quantity", lines: [line(1, 3, 1000), line(2, 1, 333.33), line(3, 7, 12.5)], charges: [1000.01] },
    "a peso PO spread equally": { split: "equal", lines: [line(1, 3, 1000), line(2, 1, 333.33), line(3, 7, 12.5)], charges: [100] },
    "a peso PO with a shipping fee": { lines: [line(1, 2, 500)], payments: [{ kind: "shipping_fee", amount: 450 }] },
    // #1192: Freight the supplier billed joins the pool once; Freight it did not bill works as before.
    "a peso PO with supplier-billed Freight": { lines: [line(1, 2, 500)], freight: { amount: 300, currency: "PHP", billedBySupplier: true } },
    "a peso PO with Freight the supplier did not bill": { lines: [line(1, 2, 500)], freight: { amount: 300, currency: "PHP", billedBySupplier: false } },
    "a USD PO with supplier-billed Freight in USD": {
        currency: "USD",
        lines: [line(1, 4, 25)],
        payments: [{ kind: "payment", amount: 100, php_debited: 5600 }],
        freight: { amount: 20, currency: "USD", billedBySupplier: true },
    },
    "nothing priced falls back to equal": { lines: [line(1, 2, 0), line(2, 3, 0)], charges: [500] },
    "a line that buys nothing is skipped": { lines: [line(1, 0, 100), line(2, 2, 100)], charges: [10] },
    "no lines at all": { lines: [] },
    "a USD PO at the rate paid": {
        currency: "USD",
        lines: [line(1, 10, 20), line(2, 5, 40)],
        payments: [
            { kind: "down_payment", amount: 150, php_debited: 8400, charge_fee_php: 300 },
            { kind: "full_payment", amount: 250, php_debited: 14350, charge_fee_php: 200 },
        ],
        charges: [1000, 2000],
    },
    "a USD PO with no payment": { currency: "USD", lines: [line(1, 1, 100)] },
    "a USD shipping fee in PHP debited": { currency: "USD", lines: [line(1, 4, 25)], payments: [{ kind: "payment", amount: 100, php_debited: 5600 }, { kind: "shipping_fee", amount: 20, php_debited: 1150 }] },
    // #604: a payment whose pesos taken from the bank are blank is taken at the Reference Rate.
    "an estimate: a payment with the pesos blank": { currency: "ZZZ", lines: [line(1, 10, 20)], payments: [{ kind: "payment", amount: 100 }, { kind: "shipping_fee", amount: 10 }], charges: [100] },
    "an estimate mixed with a payment actually paid": { currency: "ZZZ", lines: [line(1, 10, 20), line(2, 3, 7)], payments: [{ kind: "down_payment", amount: 100, php_debited: 5000 }, { kind: "payment", amount: 50 }] },
    "an estimate is never final, even at LC Odoo Done": { currency: "ZZZ", status: "lc_odoo_done", lines: [line(1, 1, 10)], payments: [{ kind: "payment", amount: 10 }] },
    "a blank payment with no Reference Rate": { currency: "YYY", lines: [line(1, 1, 10)], payments: [{ kind: "payment", amount: 10 }] },
    // #1642: open Charge and Freight asks join the pool; supplier, closed and third-currency asks do not.
    "a peso PO with an open peso Charge ask": { lines: [line(1, 3, 1000), line(2, 1, 333.33)], asks: [{ purpose: "charge", amount: 700.55, currency: "PHP" }] },
    "a peso PO: a closed ask and supplier asks never count": {
        lines: [line(1, 2, 500)],
        asks: [
            { purpose: "charge", amount: 50, currency: "PHP", closed: true },
            { purpose: "down_payment", amount: 400 },
            { purpose: "balance", amount: 300, currency: "PHP" },
        ],
    },
    "a peso PO: an ask in another currency is left out": { lines: [line(1, 2, 500)], asks: [{ purpose: "charge", amount: 20, currency: "USD" }, { purpose: "charge", amount: 80, currency: "PHP" }] },
    "a USD PO with a USD ask and a peso ask": {
        currency: "USD",
        lines: [line(1, 4, 25)],
        payments: [{ kind: "payment", amount: 100, php_debited: 5600 }],
        asks: [{ purpose: "charge", amount: 20, currency: "USD" }, { purpose: "charge", amount: 150.5, currency: "PHP" }, { purpose: "charge", amount: 9, currency: "EUR" }],
    },
    "final at LC Odoo Done": { status: "lc_odoo_done", lines: [line(1, 1, 10)] },
    // #1643: Final needs LC Odoo Done, every payment with its pesos and no open ask.
    "a Draft at LC Odoo Done while a Charge ask is open": { status: "lc_odoo_done", lines: [line(1, 1, 10)], asks: [{ purpose: "charge", amount: 40, currency: "PHP" }] },
    "a Draft at LC Odoo Done while an ask is left out for its currency": { status: "lc_odoo_done", lines: [line(1, 1, 10)], asks: [{ purpose: "charge", amount: 40, currency: "USD" }] },
    "a Draft at LC Odoo Done while a Down payment ask is open": { status: "lc_odoo_done", lines: [line(1, 1, 10)], asks: [{ purpose: "down_payment", amount: 4 }] },
    "a Draft at LC Odoo Done while a peso Balance ask is open": { status: "lc_odoo_done", lines: [line(1, 1, 10)], asks: [{ purpose: "balance", amount: 6, currency: "PHP" }] },
    "final at LC Odoo Done once the ask is closed": { status: "lc_odoo_done", lines: [line(1, 1, 10)], asks: [{ purpose: "charge", amount: 40, currency: "PHP", closed: true }] },
    "final when filed, whatever the status": { filed: true, lines: [line(1, 1, 10)] },
    // ADR 0060: the Draft always has a figure. Nothing paid on a foreign PO takes the Reference Rate of the day the
    // IPAS was raised; a blank charge counts as zero and keeps it a Draft; a third-currency ask takes its day's rate.
    "nothing paid on a foreign PO: a Draft at the Reference Rate": {
        currency: "ZZZ",
        lines: [line(1, 4, 25), line(2, 1, 10)],
        freight: { amount: 3, currency: "ZZZ" },
        asks: [{ purpose: "charge", amount: 226906.96, currency: "PHP" }],
    },
    "nothing paid on a foreign PO stays a Draft at LC Odoo Done": { currency: "ZZZ", status: "lc_odoo_done", lines: [line(1, 1, 10)] },
    "blank charges count as zero and are named": { lines: [line(1, 2, 500)], charges: [1000, null, null] },
    "a Draft at LC Odoo Done while a charge is blank": { status: "lc_odoo_done", lines: [line(1, 1, 10)], charges: [50, null] },
    "a peso PO: an ask in a third currency takes its day's Reference Rate": {
        lines: [line(1, 2, 500)],
        asks: [{ purpose: "charge", amount: 20, currency: "ZZZ" }, { purpose: "charge", amount: 5, currency: "YYY" }],
    },
}

describe("the database and the fake give the same Landed Cost", () => {
    it.each(Object.entries(FIXTURES))("%s", async (_name, fixture) => {
        const { id, copy } = await makeIpas(fixture)
        const fake = computeLandedCost({
            copy,
            // The fixtures are paid `current_date` in the database (UTC in the local stack).
            payments: (fixture.payments ?? []).map((p) => ({ php_debited: null, charge_fee_php: 0, paid_on: new Date().toISOString().slice(0, 10), ...p })),
            charges: (fixture.charges ?? []).map((amount_php) => ({ amount_php, kindLabel })),
            raisedAt: new Date().toISOString(),
            split: fixture.split ?? "value",
            computationStatus: fixture.status ?? "encoding",
            filed: Boolean(fixture.filed),
            freight: fixture.freight ?? null,
            asks: (fixture.asks ?? []).map((a, i) => ({
                id: `ask${i}`,
                charge_kind_id: a.purpose === "charge" ? "kind" : null,
                kind: a.purpose === "charge" ? kindLabel : null,
                closed_at: a.closed ? "2026-01-01" : null,
                currency: a.currency ?? null,
                asked_at: new Date().toISOString(),
                ...a,
            })),
            referenceRates: REFERENCE_RATES,
        })
        expect(sameOrder(norm(await fromDb(id)))).toEqual(sameOrder(norm(fake)))
    })
})

describe("who reads it", () => {
    let ipas
    beforeAll(async () => {
        await svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider)
        ipas = await makeIpas({ lines: [line(7, 6, 1250), line(8, 1, 80)], charges: [700] })
    })
    afterAll(async () => {
        await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
    })

    it("answers Purchasing through ipas_landed_cost, and nobody else", async () => {
        const purchasing = await (await clientFor("outsider")).rpc("ipas_landed_cost", { p_ipas_id: ipas.id })
        expect(purchasing.error).toBeNull()
        expect(purchasing.data.totals.landedPhp).toBe(8280)
        const plain = await (await clientFor("ordinary")).rpc("ipas_landed_cost", { p_ipas_id: ipas.id })
        expect(plain.data).toBeNull()
    })

    it("agrees line for line with ipas_line_landed_costs", async () => {
        const full = await fromDb(ipas.id)
        const { rows } = await sql().query(`select * from public.ipas_line_landed_costs($1)`, [ipas.id])
        expect(rows.map((r) => [r.odoo_line_id, Number(r.total_php), Number(r.unit_php), r.mark])).toEqual(
            full.lines.map((l) => [l.lineId, l.landedPhp, l.landedPerUnitPhp, full.status]),
        )
    })
})
