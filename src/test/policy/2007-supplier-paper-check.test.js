/**
 * #2007 (spec #2002): the supplier checks the papers before anything ships.
 *
 * Purchasing picks the facts and types our value; the supplier opens a link without signing in and
 * only ever hears Matches or Different. `outsider` holds Purchasing at Full here, `ordinary` at View
 * only and `technical` nothing.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest"
import { createHash } from "node:crypto"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { raiseAsPurchaser, purgeIpas } from "./support/ipas.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const anon = () => anonymousClient()
const ok = async (promise, label = "rpc") => {
    const { data, error } = await promise
    if (error) throw new Error(`${label}: ${error.message}`)
    return data
}
const rows = async (text, values) => (await sql().query(text, values)).rows

const GROUP = "2007 purchasing view"
const made = []
let seq = 0

const PRICE = 987.65
const CLIENT = "Secret Client Cooperative"

async function raise() {
    const po = `P20070${String(++seq).padStart(3, "0")}`
    const raised = await ok(
        raiseAsPurchaser({
            p_po_number: po, p_priority: "high", p_source: "local", p_purpose: "inventory", p_sor_ids: [], p_remarks: CLIENT,
            p_odoo_copy: {
                po: { id: 2_007_000 + seq, name: po, state: "purchase", company: "T3ck Trading", company_id: 1, currency: "USD", origin: "S099999", partner_ref: null, amount_total: PRICE * 4 },
                supplier: { id: 5007, name: "Policy Supplier", contact: null },
                lines: [{ line_id: 9_200_700, product_id: 1, name: "Water Pump 1.5 HP", quantity: 4, unit: "Unit", price_unit: PRICE, price_subtotal: PRICE * 4, taxes: [], analytic: [] }],
                receipts: { status: "pending", done: 0, total: 1 },
                bills: { count: 0, draft: 0 },
            },
        }),
        "raise",
    )
    made.push(raised.id)
    return { id: raised.id, po }
}

const FACTS = [
    { key: "consignee_name", expected: "T3ck Trading" },
    { key: "product:1", expected: "Water Pump 1.5 HP" },
    { key: "quantity:1", expected: "1,000" },
    { key: "weight", expected: "250" },
    { key: "invoice_no", expected: "INV-2026/001" },
]
const RIGHT = {
    consignee_name: "  t3ck   TRADING. ",
    "product:1": "water pump, 1.5 hp",
    "quantity:1": "1000.0 pcs",
    weight: "250.00 kg",
    invoice_no: "inv 2026 001",
}

const create = async (ipasId, facts = FACTS) => ok(rpc("outsider", "ipas_paper_check_create", { p_ipas_id: ipasId, p_facts: facts }), "create")
const open = async (token) => ok(anon().rpc("supplier_paper_check_open", { p_token: token }), "open")
const submit = async (token, answers) => ok(anon().rpc("supplier_paper_check_submit", { p_token: token, p_answers: answers }), "submit")
const resetLimits = () => sql().query("delete from public.ipas_paper_check_limits")
const events = (ipasId) =>
    rows("select kind, actor_id, detail from public.ipas_events where ipas_id = $1 and kind like 'paper_check%' order by created_at, id", [ipasId])
const CLOSED = { ok: false, reason: "closed" }

beforeAll(async () => {
    await ensureCastLoaded()
    await ok(svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider), "purchaser")
    await sql().query("delete from public.access_groups where name = $1", [GROUP])
    const [{ id }] = await rows("insert into public.access_groups (name) values ($1) returning id", [GROUP])
    await sql().query("insert into public.access_group_rights (group_id, right_key, level) values ($1, 'purchasing', 'view')", [id])
    await sql().query("insert into public.access_group_members (group_id, employee_id) values ($1, $2)", [id, ids.ordinary])
})
beforeEach(resetLimits)
afterAll(async () => {
    await resetLimits()
    await sql().query("delete from public.notifications where type = 'IPAS_PAPERS_ANSWERED'")
    await purgeIpas(made)
    await sql().query("delete from public.access_groups where name = $1", [GROUP])
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
})

describe("making a link", () => {
    it("returns a long token once and keeps only its hash, for 14 days", async () => {
        const { id } = await raise()
        const link = await create(id)
        expect(link.token).toMatch(/^[0-9a-f]{64}$/)
        const [row] = await rows("select *, expires_at - created_at as life from public.ipas_paper_checks where ipas_id = $1", [id])
        expect(row.token_hash).toBe(createHash("sha256").update(link.token).digest("hex"))
        expect(JSON.stringify(row)).not.toContain(link.token)
        expect(row.life.days).toBe(14)
        expect(row).toMatchObject({ state: "sent", tries_used: 0, version: 1, created_by: ids.outsider })
        expect(await events(id)).toEqual([
            expect.objectContaining({ kind: "paper_check_sent", actor_id: ids.outsider, detail: expect.objectContaining({ version: 1 }) }),
        ])
    })

    it("lets readers of the IPAS see it, never the token hash, and nobody else", async () => {
        const { id } = await raise()
        await create(id)
        for (const who of ["outsider", "ordinary"]) {
            const { data } = await (await clientFor(who)).from("ipas_paper_checks").select("state, facts").eq("ipas_id", id)
            expect(data, who).toHaveLength(1)
            const hash = await (await clientFor(who)).from("ipas_paper_checks").select("token_hash").eq("ipas_id", id)
            expect(hash.error, who).not.toBeNull()
        }
        const stranger = await (await clientFor("technical")).from("ipas_paper_checks").select("state").eq("ipas_id", id)
        expect(stranger.data).toEqual([])
    })

    it("refuses View only, a person with no Purchasing, and someone signed out", async () => {
        const { id } = await raise()
        const { check_id } = await create(id)
        for (const client of [await clientFor("ordinary"), await clientFor("technical"), anon()]) {
            for (const [name, args] of [
                ["ipas_paper_check_create", { p_ipas_id: id, p_facts: FACTS }],
                ["ipas_paper_check_cancel", { p_check_id: check_id }],
                ["ipas_paper_check_set_correction", { p_answer_id: check_id, p_correct_by: "us" }],
            ]) {
                const { error } = await client.rpc(name, args)
                expect(error?.code, name).toBe("42501")
            }
        }
        const write = await (await clientFor("outsider")).from("ipas_paper_checks").update({ state: "cancelled" }).eq("id", check_id)
        expect(write.error).not.toBeNull()
    })

    it("refuses no facts, an unknown fact, a blank value and a repeat", async () => {
        const { id } = await raise()
        for (const facts of [
            [],
            [{ key: "price", expected: "1" }],
            [{ key: "weight", expected: " - " }],
            [{ key: "weight", expected: "1" }, { key: "weight", expected: "2" }],
        ]) {
            const { error } = await rpc("outsider", "ipas_paper_check_create", { p_ipas_id: id, p_facts: facts })
            expect(error?.code).toBe("22023")
        }
    })

    it("ends the open link when a new version is made, and refuses a filed IPAS", async () => {
        const { id } = await raise()
        const first = await create(id)
        const second = await create(id)
        expect(await open(first.token)).toEqual(CLOSED)
        expect((await open(second.token)).ok).toBe(true)
        expect(await rows("select version, state from public.ipas_paper_checks where ipas_id = $1 order by version", [id])).toEqual([
            { version: 1, state: "cancelled" },
            { version: 2, state: "sent" },
        ])
        // The cancel and the new link are one moment, so their order is not fixed.
        expect((await events(id)).map((e) => e.kind).sort()).toEqual(["paper_check_cancelled", "paper_check_sent", "paper_check_sent"])

        await sql().query("begin")
        await sql().query("set local session_replication_role = replica")
        await sql().query("update public.ipas set state = 'filed' where id = $1", [id])
        await sql().query("commit")
        expect(await open(second.token)).toEqual(CLOSED)
        const { error } = await rpc("outsider", "ipas_paper_check_create", { p_ipas_id: id, p_facts: FACTS })
        expect(error?.code).toBe("22023")
    })
})

describe("the supplier's side", () => {
    it("opens with our company, the PO number and the names to fill in, and nothing else", async () => {
        const { id, po } = await raise()
        const { token } = await create(id)
        const view = await open(token)
        expect(view).toEqual({
            ok: true,
            company: "T3ck Trading",
            po_number: po,
            tries_left: 3,
            facts: [
                { key: "consignee_name", label: "Consignee name", result: null },
                { key: "product:1", label: "Product 1", result: null },
                { key: "quantity:1", label: "Quantity of product 1", result: null },
                { key: "weight", label: "Total weight (kg)", result: null },
                { key: "invoice_no", label: "Invoice number", result: null },
            ],
        })
    })

    it("answers Matches or Different and never sends a value, a price, a client or an order", async () => {
        const { id } = await raise()
        const { token } = await create(id)
        const answer = await submit(token, { ...RIGHT, weight: "260", invoice_no: "INV-9" })
        expect(answer).toMatchObject({ ok: true, done: false, tries_left: 2 })
        expect(answer.facts.map((f) => f.result)).toEqual(["match", "match", "match", "different", "different"])
        for (const reply of [answer, await open(token)]) {
            const text = JSON.stringify(reply)
            for (const secret of ["Water Pump", "INV-2026", "1,000", "250", String(PRICE), "USD", CLIENT, "S099999", "Policy Supplier", "TGIPAS", id]) {
                expect(text).not.toContain(secret)
            }
        }
    })

    it("lets a logged-out visitor read no table and run no helper", async () => {
        const { id } = await raise()
        await create(id)
        for (const table of ["ipas_paper_checks", "ipas_paper_check_answers", "ipas_paper_check_limits", "ipas"]) {
            const { data } = await anon().from(table).select("*")
            expect(data ?? [], table).toHaveLength(0)
        }
        for (const [name, args] of [["_ipas_paper_gate", { p_token: "x" }], ["_ipas_paper_public_facts", { p_check_id: id }]]) {
            expect((await anon().rpc(name, args)).error, name).not.toBeNull()
        }
    })

    it("closes at once when everything matches, ignoring case, spacing, punctuation and number formatting", async () => {
        const { id } = await raise()
        const { token } = await create(id)
        const answer = await submit(token, RIGHT)
        expect(answer).toMatchObject({ ok: true, done: true, tries_left: 0 })
        expect(answer.facts.every((f) => f.result === "match")).toBe(true)
        expect(await open(token)).toEqual(CLOSED)
        expect(await submit(token, RIGHT)).toEqual(CLOSED)
    })

    it("does not ignore a decimal point", async () => {
        const { id } = await raise()
        const { token } = await create(id, [{ key: "product:1", expected: "Pipe 1.5 inch" }, { key: "weight", expected: "1.5" }])
        const answer = await submit(token, { "product:1": "Pipe 15 inch", weight: "15" })
        expect(answer.facts.map((f) => f.result)).toEqual(["different", "different"])
    })

    it("closes after the third try with something Different, keeping every try", async () => {
        const { id } = await raise()
        const { token } = await create(id)
        for (const left of [2, 1]) expect(await submit(token, { ...RIGHT, weight: "1" })).toMatchObject({ done: false, tries_left: left })
        expect(await submit(token, { ...RIGHT, weight: "2" })).toMatchObject({ ok: true, done: true, tries_left: 0 })
        expect(await submit(token, RIGHT)).toEqual(CLOSED)
        expect(await open(token)).toEqual(CLOSED)
        const kept = await rows(
            "select try_no, their_value, result from public.ipas_paper_check_answers where ipas_id = $1 and fact_key = 'weight' order by try_no",
            [id],
        )
        expect(kept).toEqual([
            { try_no: 1, their_value: "1", result: "different" },
            { try_no: 2, their_value: "1", result: "different" },
            { try_no: 3, their_value: "2", result: "different" },
        ])
        expect((await rows("select state, tries_used from public.ipas_paper_checks where ipas_id = $1", [id]))[0]).toEqual({ state: "answered", tries_used: 3 })
    })

    it("uses up no try on a blank box", async () => {
        const { id } = await raise()
        const { token } = await create(id)
        expect(await submit(token, { ...RIGHT, weight: " " })).toEqual({ ok: false, reason: "incomplete" })
        expect((await open(token)).tries_left).toBe(3)
    })

    it("gives an expired, cancelled and unknown link the same quiet answer", async () => {
        const expired = await raise()
        const old = await create(expired.id)
        await sql().query("update public.ipas_paper_checks set expires_at = now() - interval '1 minute' where ipas_id = $1", [expired.id])
        const cancelled = await raise()
        const gone = await create(cancelled.id)
        await ok(rpc("outsider", "ipas_paper_check_cancel", { p_check_id: gone.check_id }), "cancel")
        for (const token of [old.token, gone.token, "0".repeat(64), "", null]) {
            expect(await open(token)).toEqual(CLOSED)
            expect(await submit(token, RIGHT)).toEqual(CLOSED)
        }
        expect((await events(cancelled.id)).at(-1)).toMatchObject({ kind: "paper_check_cancelled", actor_id: ids.outsider })
        const again = await rpc("outsider", "ipas_paper_check_cancel", { p_check_id: gone.check_id })
        expect(again.error?.code).toBe("22023")
    })

    it("stops answering an address after ten unknown tokens a minute", async () => {
        const { id } = await raise()
        const { token } = await create(id)
        for (let i = 0; i < 10; i++) expect(await open("f".repeat(64))).toEqual(CLOSED)
        expect(await open("f".repeat(64))).toEqual({ ok: false, reason: "rate_limited" })
        expect(await open(token)).toEqual({ ok: false, reason: "rate_limited" })
        await resetLimits()
        expect((await open(token)).ok).toBe(true)
    })

    it("writes 'answered' with no actor and tells the person who made the link", async () => {
        const { id } = await raise()
        const { token } = await create(id)
        await submit(token, { ...RIGHT, weight: "9" })
        expect((await events(id)).at(-1)).toMatchObject({
            kind: "paper_check_answered",
            actor_id: null,
            detail: { version: 1, try: 1, total: 5, different: 1 },
        })
        const notices = await rows("select recipient_id, sender_id, message from public.notifications where type = 'IPAS_PAPERS_ANSWERED' and reference_id = $1", [id])
        expect(notices).toEqual([expect.objectContaining({ recipient_id: ids.outsider, sender_id: null })])
        expect(notices[0].message).toContain("1 of 5 is different")
    })
})

describe("who has to correct it", () => {
    it("is set on the latest try's Different answers, with a note and a history line", async () => {
        const { id } = await raise()
        const { token } = await create(id)
        await submit(token, { ...RIGHT, weight: "9" })
        const { data } = await (await clientFor("outsider")).from("ipas_paper_check_answers").select("id, fact_key, result").eq("ipas_id", id)
        const wrong = data.find((a) => a.fact_key === "weight")
        const right = data.find((a) => a.fact_key === "invoice_no")
        const set = (args) => rpc("outsider", "ipas_paper_check_set_correction", args)

        expect((await set({ p_answer_id: right.id, p_correct_by: "us" })).error?.code).toBe("22023")
        expect((await set({ p_answer_id: wrong.id, p_correct_by: "them" })).error?.code).toBe("22023")
        await ok(set({ p_answer_id: wrong.id, p_correct_by: "supplier", p_note: " Ask for a new packing list " }), "correct")

        const [row] = await rows("select correct_by, note, set_by from public.ipas_paper_check_answers where id = $1", [wrong.id])
        expect(row).toEqual({ correct_by: "supplier", note: "Ask for a new packing list", set_by: ids.outsider })
        expect((await events(id)).at(-1)).toMatchObject({
            kind: "paper_check_correction_set",
            actor_id: ids.outsider,
            detail: { label: "Total weight (kg)", from: null, to: "supplier", note: "Ask for a new packing list" },
        })

        await submit(token, { ...RIGHT, weight: "8" })
        expect((await set({ p_answer_id: wrong.id, p_correct_by: "us" })).error?.code).toBe("22023")
    })
})
