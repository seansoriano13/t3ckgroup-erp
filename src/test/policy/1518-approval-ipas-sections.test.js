/**
 * IPAS Order, Payments, Costs and Delivery through the approval engine (#1518, spec #1508, ADR 0057): the shared
 * contract suite for each of the four types, plus the checks only they have. The same answer leaves the same
 * sign-offs, history and Filing gate through the engine as through the old functions.
 * 20270102114000_1518_approval_ipas_sections.sql
 *
 * `outsider` holds Purchasing access and submits; `ipasSigner` is a plain employee the file puts on the lists;
 * `ordinary` is on no list and cannot read an IPAS; `superAdmin` is on no list until a test adds them.
 */
import { describe, it, expect, afterAll, beforeAll, beforeEach } from "vitest"
import { CAST_KEYS, clientFor, ensureCastLoaded, ids } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { purgeEngine, runApprovalContract, setMode } from "./support/approvalContract.js"
import { purgeIpas, raiseAsPurchaser, readyToSign } from "./support/ipas.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const CAST_IDS = () => CAST_KEYS.map((k) => ids[k])

// The four types: the type key, the stored section, its approval list and the step the engine asks.
const TYPES = {
    ipas_order: { section: 1, list: "s1_approved", step: "approve", base: "IPAS_ORDER_APPROVAL" },
    ipas_payments: { section: 3, list: "s3_approved", step: "approve", base: "IPAS_PAYMENTS_APPROVAL" },
    ipas_costs: { section: 6, list: "s6_approved", step: "approve", base: "IPAS_COSTS_APPROVAL" },
    ipas_delivery: { section: 8, list: "logistics_signed", step: "sign", base: "IPAS_DELIVERY_APPROVAL" },
}

let poSeq = 0
const copyFor = (po) => ({
    po: { id: 1_180_000 + poSeq, name: po, state: "purchase", company: "T3ck Trading", company_id: 1, currency: "Php", origin: null, partner_ref: null },
    supplier: { id: 9_180_000 + poSeq, name: "IPAS Engine Supplier", contact: null },
    lines: [{ line_id: 1_181_000 + poSeq * 10, product_id: 7800, name: "Item 1", quantity: 2, unit: "Unit", price_unit: 100, price_subtotal: 200, taxes: [], analytic: [], brand: null }],
    receipts: { status: "pending", done: 0, total: 1 },
    bills: { count: 0, draft: 0 },
})

const created = []
const breakers = []

/** A raised IPAS. */
async function raise() {
    const po = `P8${String(18000 + (poSeq += 1)).padStart(6, "0")}`
    const { data, error } = await raiseAsPurchaser({
        p_po_number: po,
        p_priority: "high",
        p_source: "local",
        p_purpose: "inventory",
        p_sor_ids: [],
        p_remarks: null,
        p_odoo_copy: copyFor(po),
    })
    if (error) throw new Error(`ipas_create ${po}: ${error.message}`)
    created.push(data.id)
    return data.id
}

const sign = async (who, ipasId, section, role, over = {}) => {
    await readyToSign(ipasId, section, role)
    return rpc(who, "ipas_sign", { p_ipas_id: ipasId, p_section: section, p_role: role, ...over })
}

/** An IPAS whose section is submitted and waits for approval (Delivery: ready to be signed). */
async function openSection(type) {
    const t = TYPES[type]
    const id = await raise()
    if (t.section === 6) await sql().query(`update public.ipas set computation_status = 'lc_odoo_done' where id = $1`, [id])
    if (t.section === 8) {
        await readyToSign(id, 8, "approved")
        return id
    }
    const { error } = await sign("outsider", id, t.section, "prepared")
    if (error) throw new Error(`submit ${type}: ${error.message}`)
    return id
}

const live = async (ipasId, section) =>
    (await svc().from("ipas_signoffs").select("*").eq("ipas_id", ipasId).eq("section", section).is("cleared_at", null)).data ?? []
const cleared = async (ipasId, section) =>
    (await svc().from("ipas_signoffs").select("*").eq("ipas_id", ipasId).eq("section", section).not("cleared_at", "is", null).order("cleared_at")).data ?? []
const fieldsOf = async (ipasId, section) => {
    const rows = await live(ipasId, section)
    const a = rows.find((r) => r.role === "approved")
    if (a) return { state: "approved", by: a.signed_by, reason: null }
    if (rows.some((r) => r.role === "prepared") || section === 8) return { state: "waiting", by: null, reason: null }
    const last = (await cleared(ipasId, section)).filter((r) => r.role === "prepared").at(-1)
    return { state: "returned", by: last?.cleared_by ?? null, reason: last?.cleared_reason?.replace(/^Returned: /, "") ?? null }
}
const engineRows = async (type, id) => {
    const { data: approvals } = await svc().from("approvals").select("*").eq("type_key", type).eq("record_id", id).order("round")
    const ap = approvals ?? []
    const { data: answers } = ap.length
        ? await svc().from("approval_answers").select("*").in("approval_id", ap.map((a) => a.id)).order("answered_at")
        : { data: [] }
    return { approvals: ap, answers: answers ?? [] }
}
const notices = async (id, type) =>
    (await svc().from("notifications").select("recipient_id, type, message").eq("reference_id", id).eq("type", type)).data ?? []
const answer = (type, who, id, a, reason = null, extra = {}) =>
    rpc(who, "approval_answer", { p_type: type, p_record: id, p_step: TYPES[type].step, p_answer: a, p_reason: reason, ...extra })
const waitingFor = async (type, who, id) =>
    ((await rpc(who, "approval_waiting_for_me", { p_type: type })).data ?? []).some((r) => r.record_id === id)

const setLists = async () => {
    await svc().from("ipas_signer_lists").delete().in("employee_id", CAST_IDS())
    const rows = Object.values(TYPES).map((t) => ({ list_key: t.list, employee_id: ids.ipasSigner }))
    const { error } = await svc().from("ipas_signer_lists").insert(rows)
    if (error) throw error
}

const cleanUp = async () => {
    for (const name of breakers.splice(0)) {
        await sql().query(`drop trigger if exists ${name} on public.ipas_signoffs`)
    }
    await sql().query(`drop function if exists public._approval_break_ipas_for_test()`)
    const ours = created.splice(0)
    if (ours.length) {
        await svc().from("notifications").delete().in("reference_id", ours)
        await purgeIpas(ours)
    }
    await svc().from("ipas_signer_lists").delete().in("employee_id", CAST_IDS())
    for (const type of Object.keys(TYPES)) await purgeEngine(type)
}

const setup = async () => {
    await ensureCastLoaded()
    const flag = await svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider)
    if (flag.error) throw flag.error
    await setLists()
}

for (const [type, t] of Object.entries(TYPES)) {
    runApprovalContract({
        typeKey: type,
        stepKey: t.step,
        yes: "approved",
        no: null, // the only no is a Return, which Return-checks below cover (a returned section is sent again, not answered again)
        asked: "ipasSigner",
        notAsked: "ordinary",
        cannotRead: "ordinary",
        canChange: t.section !== 8,
        silentBells: 0, // the old way tells people from the app, not from the database
        oldBell: false,
        openBell: t.section !== 8,
        setup,
        teardown: cleanUp,
        open: () => openSection(type),
        fields: (id) => fieldsOf(id, t.section),
        breakApply: async (id) => {
            // The module refuses the next sign-off on this IPAS only, so no other record is affected.
            const name = `approval_break_ipas_${breakers.length}`
            await sql().query(`
                create or replace function public._approval_break_ipas_for_test() returns trigger language plpgsql as
                $$ begin raise exception 'the module refuses on purpose'; end $$;
                create trigger ${name} before insert on public.ipas_signoffs
                  for each row when (new.ipas_id = '${id}') execute function public._approval_break_ipas_for_test();`)
            breakers.push(name)
        },
        bells: (id, who) => notices(id, `${t.base}_NEEDED`).then((rows) => rows.filter((r) => r.recipient_id === ids[who])),
        oldPath: async (id, who) => {
            if (t.section === 8) await readyToSign(id, 8, "approved")
            return rpc(who, "ipas_sign", { p_ipas_id: id, p_section: t.section, p_role: "approved" })
        },
        oldFieldWrite: async (id) => {
            const { error } = await svc()
                .from("ipas_signoffs")
                .insert({ ipas_id: id, section: t.section, role: "approved", signed_by: ids.ipasSigner })
            if (error) throw error
        },
    })
}

describe("IPAS sections through the engine", () => {
    beforeAll(async () => {
        await setup()
        for (const type of Object.keys(TYPES)) await setMode(type, "live")
    })
    afterAll(async () => {
        for (const type of Object.keys(TYPES)) await setMode(type, "off")
        await cleanUp()
    })
    beforeEach(async () => {
        await setLists()
    })

    it("opens the Approval when the section is submitted, and asks the list, never the submitter", async () => {
        const id = await raise()
        await readyToSign(id, 1, "prepared")
        expect((await engineRows("ipas_order", id)).approvals).toHaveLength(0)
        // The submitter is on the list too; they are never asked about their own section.
        await svc().from("ipas_signer_lists").insert({ list_key: "s1_approved", employee_id: ids.outsider })
        const { error } = await rpc("outsider", "ipas_sign", { p_ipas_id: id, p_section: 1, p_role: "prepared" })
        expect(error).toBeNull()
        const { approvals } = await engineRows("ipas_order", id)
        expect(approvals.map((a) => [a.round, a.state, a.opened_by])).toEqual([[1, "waiting", ids.outsider]])
        expect(await waitingFor("ipas_order", "ipasSigner", id)).toBe(true)
        expect(await waitingFor("ipas_order", "outsider", id)).toBe(false)
        const refused = await answer("ipas_order", "outsider", id, "approved")
        expect(refused.error?.code).toBe("42501")
        expect((await notices(id, "IPAS_ORDER_APPROVAL_NEEDED")).map((n) => n.recipient_id)).toEqual([ids.ipasSigner])
    })

    it("refuses a Super Admin who is not on the list", async () => {
        const id = await openSection("ipas_order")
        const { error } = await answer("ipas_order", "superAdmin", id, "approved")
        expect(error?.code).toBe("42501")
        expect(await live(id, 1)).toHaveLength(1)
    })

    it("lets the submitter, when on the list, return their own section and undo its approval, but never approve it", async () => {
        const id = await openSection("ipas_order")
        // Today's functions ask only for the list when returning or undoing; only Approve refuses the submitter.
        await svc().from("ipas_signer_lists").insert({ list_key: "s1_approved", employee_id: ids.outsider })
        expect((await answer("ipas_order", "outsider", id, "approved")).error?.code).toBe("42501")
        // Someone on no list is refused a return, as today.
        expect((await answer("ipas_order", "ordinary", id, "returned", "Not mine")).error?.code).toBe("42501")
        expect((await live(id, 1)).map((r) => r.role)).toEqual(["prepared"])

        const returned = await answer("ipas_order", "outsider", id, "returned", "Mine to fix")
        expect(returned.error).toBeNull()
        expect(await live(id, 1)).toHaveLength(0)
        expect((await cleared(id, 1)).map((r) => r.cleared_reason)).toEqual(["Returned: Mine to fix"])

        // Submit again, someone else approves, and the submitter undoes the approval through the engine.
        expect((await sign("outsider", id, 1, "prepared")).error).toBeNull()
        expect((await answer("ipas_order", "ipasSigner", id, "approved")).error).toBeNull()
        const back = await rpc("outsider", "approval_take_back", { p_type: "ipas_order", p_record: id, p_step: "approve", p_reason: "Wrong total" })
        expect(back.error).toBeNull()
        expect((await live(id, 1)).map((r) => r.role)).toEqual(["prepared"])

        // And through the old functions, which hand the answer to the engine.
        expect((await answer("ipas_order", "ipasSigner", id, "approved")).error).toBeNull()
        const undone = await rpc("outsider", "ipas_undo_approval", { p_ipas_id: id, p_section: 1, p_reason: "Wrong again" })
        expect(undone.error).toBeNull()
        const sent = await rpc("outsider", "ipas_send_back", { p_ipas_id: id, p_section: 1, p_reason: "Send it back" })
        expect(sent.error).toBeNull()
        expect(await live(id, 1)).toHaveLength(0)
    })

    it("approves, with the signature as the sign-off holds it today", async () => {
        const id = await openSection("ipas_payments")
        const { error } = await answer("ipas_payments", "ipasSigner", id, "approved")
        expect(error).toBeNull()
        const a = (await live(id, 3)).find((r) => r.role === "approved")
        expect(a).toMatchObject({ signed_by: ids.ipasSigner, signature_declined: false })
        const events = (await svc().from("ipas_events").select("kind, detail").eq("ipas_id", id).eq("kind", "signed")).data
        expect(events.filter((e) => e.detail.role === "approved")).toHaveLength(1)
        // The submitter hears the answer.
        expect((await notices(id, "IPAS_PAYMENTS_APPROVAL_ANSWERED")).map((n) => n.recipient_id)).toEqual([ids.outsider])
    })

    it("returns with a reason, clears both sign-offs, and a new submit opens a new round", async () => {
        const id = await openSection("ipas_order")
        const empty = await answer("ipas_order", "ipasSigner", id, "returned", "  ")
        expect(empty.error?.code).toBe("22023")
        expect((await answer("ipas_order", "ipasSigner", id, "returned", "Attach the quotation")).error).toBeNull()
        expect(await live(id, 1)).toHaveLength(0)
        const gone = await cleared(id, 1)
        expect(gone.map((r) => r.cleared_reason)).toEqual(["Returned: Attach the quotation"])
        let rows = await engineRows("ipas_order", id)
        expect(rows.approvals.map((a) => [a.round, a.state])).toEqual([[1, "returned"]])
        expect((await notices(id, "IPAS_ORDER_APPROVAL_ANSWERED")).map((n) => n.message)[0]).toMatch(/Attach the quotation/)
        // Submit again.
        expect((await sign("outsider", id, 1, "prepared")).error).toBeNull()
        rows = await engineRows("ipas_order", id)
        expect(rows.approvals.map((a) => [a.round, a.state])).toEqual([[1, "returned"], [2, "waiting"]])
        expect(await waitingFor("ipas_order", "ipasSigner", id)).toBe(true)
    })

    it("takes an approval back (Undo approval) with a reason, and it waits again", async () => {
        const id = await openSection("ipas_costs")
        expect((await answer("ipas_costs", "ipasSigner", id, "approved")).error).toBeNull()
        const noReason = await rpc("ipasSigner", "approval_take_back", { p_type: "ipas_costs", p_record: id, p_step: "approve", p_reason: " " })
        expect(noReason.error?.code).toBe("22023")
        const back = await rpc("ipasSigner", "approval_take_back", { p_type: "ipas_costs", p_record: id, p_step: "approve", p_reason: "Wrong total" })
        expect(back.error).toBeNull()
        expect((await live(id, 6)).map((r) => r.role)).toEqual(["prepared"])
        expect((await cleared(id, 6)).find((r) => r.role === "approved").cleared_reason).toBe("Approval undone: Wrong total")
        const { approvals, answers } = await engineRows("ipas_costs", id)
        expect(approvals.map((a) => a.state)).toEqual(["waiting"])
        expect(answers.every((a) => a.cleared_at !== null)).toBe(true)
    })

    it("hands the old functions' answers to the engine once Live, and returns what they return today", async () => {
        const id = await openSection("ipas_order")
        const sent = await rpc("ipasSigner", "ipas_send_back", { p_ipas_id: id, p_section: 1, p_reason: "Wrong supplier" })
        expect(sent.error).toBeNull()
        expect(sent.data).toMatchObject({ section: 1, cleared_roles: ["prepared"], preparer_ids: [], notify_ids: [] })
        let rows = await engineRows("ipas_order", id)
        expect(rows.approvals.map((a) => a.state)).toEqual(["returned"])
        expect(rows.answers.at(-1)).toMatchObject({ answer: "returned", reason: "Wrong supplier", answered_by: ids.ipasSigner })
        // Submit, approve and undo again through the old functions.
        expect((await sign("outsider", id, 1, "prepared")).error).toBeNull()
        const ok = await rpc("ipasSigner", "ipas_sign", { p_ipas_id: id, p_section: 1, p_role: "approved" })
        expect(ok.error).toBeNull()
        expect(ok.data).toMatchObject({ section: 1, role: "approved", filed: false })
        expect(ok.data.signoff).toMatchObject({ signed_by: ids.ipasSigner })
        const undone = await rpc("ipasSigner", "ipas_undo_approval", { p_ipas_id: id, p_section: 1, p_reason: "Mistake" })
        expect(undone.error).toBeNull()
        expect(undone.data).toMatchObject({ section: 1, approver_id: ids.ipasSigner })
        rows = await engineRows("ipas_order", id)
        expect(rows.approvals.map((a) => [a.round, a.state])).toEqual([[1, "returned"], [2, "waiting"]])
    })

    it("keeps the old words when a reason is missing, whoever answers", async () => {
        const id = await openSection("ipas_order")
        const { error } = await rpc("ipasSigner", "ipas_send_back", { p_ipas_id: id, p_section: 1, p_reason: "  " })
        expect(error?.code).toBe("22023")
        expect(error.message).toMatch(/give a reason/)
    })

    it("clears the approval when a change in Odoo or in costs does, keeps the reason, and it waits again", async () => {
        const id = await openSection("ipas_order")
        expect((await answer("ipas_order", "ipasSigner", id, "approved")).error).toBeNull()
        // The way a change in Odoo clears an approval today: the sign-off is cleared with a reason.
        const { error } = await svc()
            .from("ipas_signoffs")
            .update({ cleared_at: new Date().toISOString(), cleared_by: ids.outsider, cleared_reason: "The Odoo purchase order changed" })
            .eq("ipas_id", id).eq("section", 1).eq("role", "approved").is("cleared_at", null)
        expect(error).toBeNull()
        const { approvals, answers } = await engineRows("ipas_order", id)
        expect(approvals.map((a) => a.state)).toEqual(["waiting"])
        expect(answers.filter((a) => a.cleared_at === null)).toHaveLength(0)
        expect((await cleared(id, 1)).find((r) => r.role === "approved").cleared_reason).toBe("The Odoo purchase order changed")
        expect(await waitingFor("ipas_order", "ipasSigner", id)).toBe(true)
    })

    it("refuses a stale answer", async () => {
        const id = await openSection("ipas_order")
        expect((await answer("ipas_order", "ipasSigner", id, "approved")).error).toBeNull()
        const stale = await answer("ipas_order", "ipasSigner", id, "approved", null, { p_seen_state: "waiting" })
        expect(stale.error?.code).toBe("AP409")
        const again = await answer("ipas_order", "ipasSigner", id, "approved")
        expect(again.error).not.toBeNull() // already approved: the core's own refusal
        expect((await live(id, 1)).filter((r) => r.role === "approved")).toHaveLength(1)
    })

    it("a section no one submitted has no Approval to answer", async () => {
        const id = await raise()
        const { error } = await answer("ipas_order", "ipasSigner", id, "approved")
        expect(error?.code).toBe("P0002")
    })

    it("Delivery is listed once Logistics can sign, and signs without a stored signature", async () => {
        const id = await raise()
        expect(await waitingFor("ipas_delivery", "ipasSigner", id)).toBe(false) // nothing placed yet
        await readyToSign(id, 8, "approved")
        expect(await waitingFor("ipas_delivery", "ipasSigner", id)).toBe(true)
        expect((await answer("ipas_delivery", "ordinary", id, "approved")).error?.code).toBe("42501")
        const { error } = await answer("ipas_delivery", "ipasSigner", id, "approved", null, { p_detail: { decline_signature: true } })
        expect(error).toBeNull()
        expect((await live(id, 8))[0]).toMatchObject({ role: "approved", signed_by: ids.ipasSigner, signature_declined: true, signature_version: null })
        // Nothing undoes a Logistics sign-off today, so nothing here does either.
        const back = await rpc("ipasSigner", "approval_take_back", { p_type: "ipas_delivery", p_record: id, p_step: "sign", p_reason: "x" })
        expect(back.error).not.toBeNull()
    })

    it("Delivery through the old function reaches the engine once", async () => {
        const id = await raise()
        await readyToSign(id, 8, "approved")
        const { error, data } = await rpc("ipasSigner", "ipas_sign", { p_ipas_id: id, p_section: 8, p_role: "approved" })
        expect(error).toBeNull()
        expect(data).toMatchObject({ section: 8, role: "approved" })
        const { approvals, answers } = await engineRows("ipas_delivery", id)
        expect(approvals.map((a) => a.state)).toEqual(["approved"])
        expect(answers.filter((a) => a.cleared_at === null)).toHaveLength(1)
    })
})
