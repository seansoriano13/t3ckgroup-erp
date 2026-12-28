/**
 * Payment waits until a new or changed bank account is checked (#2003, spec #2002): the database rules.
 *
 * `outsider` holds Purchasing access for the file; `finance` holds Finance access alone; `superAdmin`
 * holds neither; `dealOwner` holds nothing and, for one test, call sign 101.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { FIXTURE_DOMAIN, ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { purgeFixtureIpas, raiseAsPurchaser } from "./support/ipas.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const STOPPED = /Payment is stopped until this account is checked/

let seq = 0
const nextPo = () => `P9${String(20300 + (seq += 1)).padStart(6, "0")}`
let supplierSeq = 0
const nextSupplier = () => 9_203_000 + (supplierSeq += 1) + Math.floor(Math.random() * 1e6) * 100

async function raise(supplierId = nextSupplier(), over = {}) {
    const po = nextPo()
    const { data, error } = await raiseAsPurchaser({
        p_po_number: po,
        p_priority: "high",
        p_source: "local",
        p_purpose: "inventory",
        p_sor_ids: [],
        p_remarks: null,
        p_odoo_copy: {
            po: { id: 2_030_000 + seq, name: po, state: "purchase", company: "T3ck Trading", company_id: 1, currency: "Php", origin: null, partner_ref: null, amount_total: 1000 },
            supplier: supplierId === null ? { name: "No id supplier", contact: null } : { id: supplierId, name: "Check Supplier", contact: null },
            lines: [{ line_id: 2_030_000 + seq, product_id: 7, name: "Item", quantity: 1, unit: "Unit", price_unit: 1000, price_subtotal: 1000, taxes: [], analytic: [], brand: null }],
            receipts: { status: "pending", done: 0, total: 1 },
            bills: { count: 0, draft: 0 },
        },
        ...over,
    })
    if (error) throw new Error(`ipas_create ${po}: ${error.message}`)
    return data
}

async function type(ipasId, number) {
    const { error } = await rpc("outsider", "ipas_set_bank_details", { p_ipas_id: ipasId, p_bank_name: "BDO", p_account_name: "Check Supplier Inc.", p_account_number: number })
    if (error) throw new Error(`ipas_set_bank_details: ${error.message}`)
}

const call = (who, ipasId, over = {}) =>
    rpc(who, "ipas_account_record_call", { p_ipas_id: ipasId, p_spoke_to: "Ana at sales", p_called_on: "2026-01-05", p_number_source: "Last year's quotation", ...over })
const state = async (ipasId, who = "outsider") => (await rpc(who, "ipas_account_check_state", { p_ipas_id: ipasId })).data
const confirm = async (who, ipasId) => rpc(who, "ipas_account_confirm", { p_check_id: (await state(ipasId, "finance")).check.id })
const reject = (who, ipasId) => rpc(who, "ipas_account_reject", { p_ipas_id: ipasId })
async function check(ipasId) {
    expect((await call("outsider", ipasId)).error).toBeNull()
    expect((await confirm("finance", ipasId)).error).toBeNull()
}

const methodId = async () => (await svc().from("ipas_options").select("id").eq("list", "payment_method").limit(1).single()).data.id
const save = async (ipasId, amount = 100, over = {}) =>
    rpc("outsider", "ipas_save_payment", {
        p_ipas_id: ipasId, p_payment_id: null, p_kind: "payment", p_paid_on: "2026-01-06", p_amount: amount, p_forex_rate: null,
        p_doc_stamp_php: 0, p_misc_fee_php: 0, p_charge_fee_php: 0, p_method_id: await methodId(), p_check_no: null, p_proof_url: null, ...over,
    })
const ask = (ipasId, over = {}) =>
    rpc("outsider", "ipas_ask_for_payment", { p_ipas_id: ipasId, p_amount: 100, p_purpose: "down_payment", ...over })

const events = async (ipasId) => (await svc().from("ipas_events").select("*").eq("ipas_id", ipasId).like("kind", "account_check%").order("created_at")).data
const notices = async (ipasId, type_) => (await svc().from("notifications").select("*").eq("reference_id", ipasId).eq("type", type_)).data

beforeAll(async () => {
    await ensureCastLoaded()
    const flag = await svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider)
    if (flag.error) throw flag.error
})

afterAll(async () => {
    await svc().from("employees").update({ has_purchasing_flow: false, has_finance_flow: false }).eq("id", ids.outsider)
    await purgeFixtureIpas(`%@${FIXTURE_DOMAIN}`)
})

describe("payment waits for the check", () => {
    it("refuses asking and saving for a new supplier's account, in plain words", async () => {
        const ipas = await raise()
        await type(ipas.id, "0012 3456 7890")
        for (const result of [await ask(ipas.id), await save(ipas.id)]) {
            expect(result.error?.message).toMatch(STOPPED)
            expect(result.error.code).toBe("22023")
        }
        expect((await state(ipas.id)).reason).toBe("waiting")
    })

    it("leaves an IPAS with no account number ever typed alone", async () => {
        const ipas = await raise()
        expect((await ask(ipas.id)).error).toBeNull()
        expect((await save(ipas.id)).error).toBeNull()
    })

    it("opens after the call and a confirm by someone else, and stays open for that supplier and number", async () => {
        const supplier = nextSupplier()
        const ipas = await raise(supplier)
        await type(ipas.id, "0012 3456 7890")
        expect((await call("outsider", ipas.id)).error).toBeNull()
        expect((await save(ipas.id)).error?.message).toMatch(STOPPED)
        expect((await confirm("finance", ipas.id)).error).toBeNull()
        expect((await ask(ipas.id)).error).toBeNull()
        expect((await save(ipas.id)).error).toBeNull()

        const again = await raise(supplier)
        await type(again.id, "001234567890")
        expect((await state(again.id)).reason).toBeNull()
        expect((await save(again.id)).error).toBeNull()
    })

    it("does not trust a number only because it was typed on an earlier IPAS", async () => {
        const supplier = nextSupplier()
        const first = await raise(supplier)
        await type(first.id, "1111 2222 3333")
        const second = await raise(supplier)
        await type(second.id, "1111 2222 3333")
        expect((await save(second.id)).error?.message).toMatch(STOPPED)
    })

    it("counts a check for that IPAS only without an Odoo supplier id", async () => {
        const first = await raise(null)
        await type(first.id, "4444 5555 6666")
        await check(first.id)
        expect((await save(first.id)).error).toBeNull()
        const second = await raise(null)
        await type(second.id, "4444 5555 6666")
        expect((await save(second.id)).error?.message).toMatch(STOPPED)
    })
})

describe("who does what", () => {
    it("lets only Purchasing write down the call, and only Finance confirm", async () => {
        const ipas = await raise()
        await type(ipas.id, "0012 3456 7890")
        for (const who of ["finance", "superAdmin", "ordinary"]) {
            expect((await call(who, ipas.id)).error?.code, who).toBe("42501")
        }
        expect((await call("outsider", ipas.id)).error).toBeNull()
        for (const who of ["outsider", "superAdmin", "ordinary"]) {
            expect((await confirm(who, ipas.id)).error?.code, who).toBe("42501")
        }
    })

    it("refuses the confirm of the person who wrote down the call, even with Finance access", async () => {
        const ipas = await raise()
        await type(ipas.id, "0012 3456 7890")
        await svc().from("employees").update({ has_finance_flow: true }).eq("id", ids.outsider)
        try {
            expect((await call("outsider", ipas.id)).error).toBeNull()
            const own = await confirm("outsider", ipas.id)
            expect(own.error?.message).toMatch(/someone else in Finance/)
            expect((await confirm("finance", ipas.id)).error).toBeNull()
        } finally {
            await svc().from("employees").update({ has_finance_flow: false }).eq("id", ids.outsider)
        }
    })

    it("refuses a future day, a missing source and the account number in the boxes", async () => {
        const ipas = await raise()
        await type(ipas.id, "0012 3456 7890")
        expect((await call("outsider", ipas.id, { p_called_on: "2099-01-01" })).error).not.toBeNull()
        expect((await call("outsider", ipas.id, { p_number_source: " " })).error).not.toBeNull()
        expect((await call("outsider", ipas.id, { p_spoke_to: " " })).error).not.toBeNull()
        expect((await call("outsider", ipas.id, { p_number_source: "email about 0012-3456-7890" })).error).not.toBeNull()
        expect((await confirm("finance", ipas.id).catch(() => ({ error: true }))).error).toBeTruthy()
    })

    it("cannot write the table, and never reads the full account key", async () => {
        const ipas = await raise()
        await type(ipas.id, "0012 3456 7890")
        const client = await clientFor("outsider")
        const all = await client.from("ipas_account_checks").select("*").eq("ipas_id", ipas.id)
        expect(all.error).not.toBeNull()
        const some = await client.from("ipas_account_checks").select("account_last4, status").eq("ipas_id", ipas.id)
        expect(some.data).toEqual([{ account_last4: "7890", status: "waiting" }])
        expect((await client.from("ipas_account_checks").select("account_key")).error).not.toBeNull()
        expect((await client.from("ipas_account_checks").update({ status: "confirmed" }).eq("ipas_id", ipas.id)).error).not.toBeNull()
        const stranger = await (await clientFor("ordinary")).from("ipas_account_checks").select("status").eq("ipas_id", ipas.id)
        expect(stranger.data).toEqual([])
        expect(await state(ipas.id, "ordinary")).toBeNull()
    })
})

describe("getting round it", () => {
    it("starts over when the number changes, back to an earlier one too", async () => {
        const ipas = await raise()
        await type(ipas.id, "1000 2000 3000")
        expect((await call("outsider", ipas.id)).error).toBeNull()
        await type(ipas.id, "9999 8888 7777")
        expect((await state(ipas.id)).reason).toBe("waiting")
        await type(ipas.id, "1000 2000 3000")
        expect((await state(ipas.id)).reason).toBe("waiting")
        expect((await confirm("finance", ipas.id)).error).not.toBeNull()
    })

    it("stays stopped when the number is blanked while unresolved, and opens for a confirmed one", async () => {
        const supplier = nextSupplier()
        const good = await raise(supplier)
        await type(good.id, "1212 3434 5656")
        await check(good.id)
        const ipas = await raise(supplier)
        await type(ipas.id, "6666 7777 8888")
        await type(ipas.id, "")
        expect((await save(ipas.id)).error?.message).toMatch(STOPPED)
        expect((await ask(ipas.id)).error?.message).toMatch(STOPPED)
        await type(ipas.id, "1212 3434 5656")
        expect((await save(ipas.id)).error).toBeNull()
    })

    it("locks a rejected account for every IPAS of the supplier and tells 101 and Finance", async () => {
        const supplier = nextSupplier()
        const first = await raise(supplier)
        const other = await raise(supplier)
        await type(first.id, "3141 5926 5358")
        await type(other.id, "3141 5926 5358")
        await svc().from("employees").update({ call_sign: "101" }).eq("id", ids.dealOwner)
        try {
            expect((await reject("ordinary", first.id)).error?.code).toBe("42501")
            expect((await reject("outsider", first.id)).error).toBeNull()
        } finally {
            await svc().from("employees").update({ call_sign: null }).eq("id", ids.dealOwner)
        }
        const later = await raise(supplier)
        await type(later.id, "3141 5926 5358")
        for (const ipas of [first, other, later]) {
            expect((await state(ipas.id)).reason).toBe("rejected")
            expect((await save(ipas.id)).error?.message).toMatch(/not theirs/)
        }
        expect((await call("outsider", later.id)).error).not.toBeNull()
        await type(first.id, "")
        expect((await save(first.id)).error?.message).toMatch(STOPPED)

        const told = await notices(first.id, "IPAS_ACCOUNT_REJECTED")
        const recipients = told.map((n) => n.recipient_id)
        expect(recipients).toEqual(expect.arrayContaining([ids.finance, ids.dealOwner]))
        expect(recipients).not.toContain(ids.outsider)
        expect(told[0].message).toContain("5358")
        expect(told[0].message).not.toMatch(/314159265358/)
    })

    it("never stops an IPAS already paid in full, and still lets a stopped one be corrected", async () => {
        const supplier = nextSupplier()
        const paid = await raise(supplier)
        expect((await save(paid.id, 1000)).error).toBeNull()
        await type(paid.id, "7000 7000 7000")
        expect((await state(paid.id)).reason).toBeNull()
        expect((await ask(paid.id)).error).toBeNull()

        const part = await raise(supplier)
        const first = await save(part.id, 100)
        expect(first.error).toBeNull()
        await type(part.id, "8000 8000 8000")
        const update = (amount, kind = "payment") => save(part.id, amount, { p_payment_id: first.data.id, p_kind: kind, p_check_no: "77" })
        expect((await update(200)).error?.message).toMatch(STOPPED)
        expect((await update(100, "full_payment")).error?.message).toMatch(STOPPED)
        expect((await update(90)).error).toBeNull()
    })

    it("stops the asks only the supplier is paid for", async () => {
        const kind = (await svc().from("ipas_options").select("id").eq("list", "charge_kind").eq("label", "Freight").single()).data.id
        const ipas = await raise()
        await type(ipas.id, "2222 3333 4444")
        const charge = () => ask(ipas.id, { p_purpose: "charge", p_charge_kind_id: kind })
        expect((await charge()).error).toBeNull()
        await sql().query(`update public.ipas set freight_billed_by_supplier = true where id = $1`, [ipas.id])
        expect((await charge()).error?.message).toMatch(STOPPED)
    })
})

describe("history and notices", () => {
    it("leave a line for each step with the last four only, and tell Finance then the caller", async () => {
        const ipas = await raise()
        await type(ipas.id, "0012 3456 4321")
        await check(ipas.id)
        const lines = await events(ipas.id)
        expect(lines.map((e) => [e.kind, e.actor_id])).toEqual([
            ["account_check_called", ids.outsider],
            ["account_check_confirmed", ids.finance],
        ])
        expect(lines[0].detail).toMatchObject({ last4: "4321", spoke_to: "Ana at sales", called_on: "2026-01-05" })
        const waiting = await notices(ipas.id, "IPAS_ACCOUNT_CALLED")
        expect(waiting.map((n) => n.recipient_id)).toContain(ids.finance)
        const confirmed = await notices(ipas.id, "IPAS_ACCOUNT_CONFIRMED")
        expect(confirmed.map((n) => n.recipient_id)).toEqual([ids.outsider])
        expect(JSON.stringify([lines, waiting, confirmed])).not.toContain("001234564321")
        expect((await state(ipas.id)).check).toMatchObject({ status: "confirmed", spoke_to: "Ana at sales" })
    })
})
