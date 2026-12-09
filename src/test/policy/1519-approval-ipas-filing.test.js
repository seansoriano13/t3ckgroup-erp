/**
 * IPAS Filing (Check, then Approve and file) through the approval engine (#1519, spec #1508, ADR 0057): the shared
 * contract suite for the type, plus the checks only Filing has. The same answer leaves the same sign-offs, history, lock
 * and refusals through the engine as through the old functions.
 * 20270102115000_1519_approval_ipas_filing.sql
 *
 * `outsider` holds Purchasing access and raises; `ipasSigner` approves sections 1, 2, 3 and Logistics and is on the Filing
 * approvers list (the one asked to Approve and file); `finance` is on the Received, Noted and Checked lists (the one asked
 * to Check); `ordinary` is on no list and cannot read an IPAS; `superAdmin` is on no list.
 *
 * The sign-offs of sections 1, 2, 3 and Logistics are written straight to the table (the way an old copy of the app
 * would): their own gates are the subject of other files. Filing's own rules run through the real functions.
 */
import { describe, it, expect, afterAll, beforeAll, beforeEach } from "vitest"
import { CAST_KEYS, clientFor, ensureCastLoaded, ids } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { purgeEngine, runApprovalContract, setMode } from "./support/approvalContract.js"
import { purgeIpas, raiseAsPurchaser, readyToSign } from "./support/ipas.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const CAST_IDS = () => CAST_KEYS.map((k) => ids[k])
const TYPE = "ipas_filing"

let poSeq = 0
const copyFor = (po) => ({
    po: { id: 1_190_000 + poSeq, name: po, state: "purchase", company: "T3ck Trading", company_id: 1, currency: "Php", origin: null, partner_ref: null },
    supplier: { id: 9_190_000 + poSeq, name: "IPAS Filing Supplier", contact: null },
    lines: [{ line_id: 1_191_000 + poSeq * 10, product_id: 7900, name: "Item 1", quantity: 2, unit: "Unit", price_unit: 100, price_subtotal: 200, taxes: [], analytic: [], brand: null }],
    receipts: { status: "pending", done: 0, total: 1 },
    bills: { count: 0, draft: 0 },
})

const created = []
const breakers = []

/** A raised IPAS. */
async function raise() {
    const po = `P8${String(19000 + (poSeq += 1)).padStart(6, "0")}`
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

const insertSignoff = async (ipasId, section, role, signedBy) => {
    const { error } = await svc().from("ipas_signoffs").insert({ ipas_id: ipasId, section, role, signed_by: signedBy })
    if (error) throw new Error(`signoff ${section}/${role}: ${error.message}`)
}

/** Sections 1, 2, 3 (stored 1, 3, 6) and Logistics (8) approved, one sign-off at a time. */
async function approveSections(ipasId) {
    for (const section of [1, 3, 6, 8]) {
        // A sign-off asks for what it needs first (documents, proofs, goods placed): give it that, then write it.
        if (section !== 8) {
            await readyToSign(ipasId, section, "prepared")
            await insertSignoff(ipasId, section, "prepared", ids.outsider)
        }
        await readyToSign(ipasId, section, "approved")
        await insertSignoff(ipasId, section, "approved", ids.ipasSigner)
    }
}

/** An IPAS whose sections are approved, at LC Odoo Done, with the document the Check asks for: waiting for the Check. */
async function openUnchecked({ lcDone = true } = {}) {
    const id = await raise()
    if (lcDone) await sql().query(`update public.ipas set computation_status = 'lc_odoo_done' where id = $1`, [id])
    await approveSections(id)
    await readyToSign(id, 7, "received")
    return id
}

/** The same, with the Check given by `finance`: waiting for Approve and file. */
async function openChecked() {
    const id = await openUnchecked()
    for (const role of ["received", "noted", "checked"]) await insertSignoff(id, 7, role, ids.finance)
    return id
}

const live = async (ipasId, section = 7) =>
    (await svc().from("ipas_signoffs").select("*").eq("ipas_id", ipasId).eq("section", section).is("cleared_at", null)).data ?? []
const cleared = async (ipasId, section = 7) =>
    (await svc().from("ipas_signoffs").select("*").eq("ipas_id", ipasId).eq("section", section).not("cleared_at", "is", null).order("cleared_at")).data ?? []
const fieldsOf = async (ipasId) => {
    const a = (await live(ipasId)).find((r) => r.role === "approved")
    return a ? { state: "approved", by: a.signed_by, reason: null } : { state: "waiting", by: null, reason: null }
}
const engineRows = async (id, type = TYPE) => {
    const { data: approvals } = await svc().from("approvals").select("*").eq("type_key", type).eq("record_id", id).order("round")
    const ap = approvals ?? []
    const { data: answers } = ap.length
        ? await svc().from("approval_answers").select("*").in("approval_id", ap.map((a) => a.id)).order("answered_at")
        : { data: [] }
    return { approvals: ap, answers: answers ?? [] }
}
const notices = async (id, type) =>
    (await svc().from("notifications").select("recipient_id, type, message").eq("reference_id", id).eq("type", type)).data ?? []
const answer = (step, who, id, a, reason = null, extra = {}) =>
    rpc(who, "approval_answer", { p_type: TYPE, p_record: id, p_step: step, p_answer: a, p_reason: reason, ...extra })
const waitingFor = async (who, id) => ((await rpc(who, "approval_waiting_for_me", { p_type: TYPE })).data ?? []).some((r) => r.record_id === id)
const ipasRow = async (id) => (await svc().from("ipas").select("*").eq("id", id).single()).data

const setLists = async () => {
    await svc().from("ipas_signer_lists").delete().in("employee_id", CAST_IDS())
    const rows = [
        ...["s1_approved", "s3_approved", "s6_approved", "s7_approved", "logistics_signed"].map((list_key) => ({ list_key, employee_id: ids.ipasSigner })),
        ...["s7_received", "s7_noted", "s7_checked"].map((list_key) => ({ list_key, employee_id: ids.finance })),
    ]
    const { error } = await svc().from("ipas_signer_lists").insert(rows)
    if (error) throw error
}

const cleanUp = async () => {
    for (const name of breakers.splice(0)) {
        await sql().query(`drop trigger if exists ${name} on public.ipas_signoffs`)
    }
    await sql().query(`drop function if exists public._approval_break_ipas_filing_for_test()`)
    const ours = created.splice(0)
    if (ours.length) {
        await svc().from("notifications").delete().in("reference_id", ours)
        await purgeIpas(ours)
    }
    await svc().from("ipas_signer_lists").delete().in("employee_id", CAST_IDS())
    await purgeEngine(TYPE)
}

const setup = async () => {
    await ensureCastLoaded()
    const flag = await svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider)
    if (flag.error) throw flag.error
    await setLists()
}

runApprovalContract({
    typeKey: TYPE,
    stepKey: "file", // the contract answers one step; the Check, and a Return, have their own tests below
    yes: "approved",
    no: null, // the only no is a Return, which sends Filing back to the Check; the Return checks below cover it
    asked: "ipasSigner",
    notAsked: "ordinary",
    cannotRead: "ordinary",
    canChange: false, // a filed IPAS is reopened (a Super Admin, with a reason), not answered again
    silentBells: 0, // the old way tells people from the app, not from the database
    oldBell: false,
    openBell: false, // Filing opens when the IPAS is raised and tells the Check list once sections are signed
    setup,
    teardown: cleanUp,
    open: () => openChecked(),
    fields: (id) => fieldsOf(id),
    breakApply: async (id) => {
        // The module refuses the next sign-off on this IPAS only, so no other record is affected.
        const name = `approval_break_ipas_filing_${breakers.length}`
        await sql().query(`
            create or replace function public._approval_break_ipas_filing_for_test() returns trigger language plpgsql as
            $$ begin raise exception 'the module refuses on purpose'; end $$;
            create trigger ${name} before insert on public.ipas_signoffs
              for each row when (new.ipas_id = '${id}') execute function public._approval_break_ipas_filing_for_test();`)
        breakers.push(name)
    },
    bells: (id, who) => notices(id, "IPAS_FILING_APPROVAL_NEEDED").then((rows) => rows.filter((r) => r.recipient_id === ids[who])),
    oldPath: async (id, who) => rpc(who, "ipas_sign", { p_ipas_id: id, p_section: 7, p_role: "approved" }),
    oldFieldWrite: async (id) => insertSignoff(id, 7, "approved", ids.ipasSigner),
    twoStep: {
        steps: ["check", "file"],
        open: () => openUnchecked(),
        answerFirst: async (id) => {
            const { error } = await rpc("finance", "ipas_sign_check", { p_ipas_id: id })
            if (error) throw error
        },
        answerLast: async (id) => {
            const { error } = await rpc("ipasSigner", "ipas_sign", { p_ipas_id: id, p_section: 7, p_role: "approved" })
            if (error) throw error
        },
    },
})

describe("IPAS Filing through the engine", () => {
    beforeAll(async () => {
        await setup()
        await setMode(TYPE, "live")
    })
    afterAll(async () => {
        await setMode(TYPE, "off")
        await cleanUp()
    })
    beforeEach(async () => {
        await setLists()
    })

    it("opens with the IPAS, waits at Check, and says what is missing until everything Filing waits for is signed", async () => {
        const id = await raise()
        const { approvals } = await engineRows(id)
        expect(approvals.map((a) => [a.round, a.state, a.current_step])).toEqual([[1, "waiting", 1]])
        expect(approvals[0].steps.map((s) => s.key)).toEqual(["check", "file"])
        // Not listed, and the Check is refused in the old words, until sections 1, 2, 3 and Logistics are approved.
        expect(await waitingFor("finance", id)).toBe(false)
        const early = await answer("check", "finance", id, "approved")
        expect(early.error?.code).toBe("22023")
        expect(early.error.message).toMatch(/can be checked once sections 1, 2, 3 and Logistics are signed/)
        expect(await live(id)).toHaveLength(0)
        await sql().query(`update public.ipas set computation_status = 'lc_odoo_done' where id = $1`, [id])
        // Three of the four is not enough.
        for (const section of [1, 3, 6]) {
            await readyToSign(id, section, "prepared")
            await insertSignoff(id, section, "prepared", ids.outsider)
            await readyToSign(id, section, "approved")
            await insertSignoff(id, section, "approved", ids.ipasSigner)
        }
        expect(await waitingFor("finance", id)).toBe(false)
        expect((await notices(id, "IPAS_FILING_APPROVAL_NEEDED")).length).toBe(0)
        // The last one opens it, and tells the Check list once.
        await readyToSign(id, 8, "approved")
        await insertSignoff(id, 8, "approved", ids.ipasSigner)
        expect(await waitingFor("finance", id)).toBe(true)
        expect(await waitingFor("ipasSigner", id)).toBe(false) // not on a Check list
        expect((await notices(id, "IPAS_FILING_APPROVAL_NEEDED")).map((n) => n.recipient_id)).toEqual([ids.finance])
    })

    it("asks anyone on the Received, Noted or Checked list to Check, and a Check gives all three at once", async () => {
        const id = await openUnchecked()
        await svc().from("ipas_signer_lists").insert({ list_key: "s7_noted", employee_id: ids.support })
        expect(await waitingFor("support", id)).toBe(true)
        expect((await answer("check", "ordinary", id, "approved")).error?.code).toBe("42501")
        expect((await answer("check", "ipasSigner", id, "approved")).error?.code).toBe("42501") // Approve and file's list only
        expect((await live(id)).map((r) => r.role)).toEqual([])

        const { error } = await answer("check", "finance", id, "approved")
        expect(error).toBeNull()
        expect((await live(id)).map((r) => [r.role, r.signed_by]).sort()).toEqual(
            [["checked", ids.finance], ["noted", ids.finance], ["received", ids.finance]],
        )
        const events = (await svc().from("ipas_events").select("kind, detail").eq("ipas_id", id).eq("kind", "signed")).data
        expect(events.filter((e) => e.detail.section === 7).map((e) => e.detail.role).sort()).toEqual(["checked", "noted", "received"])
        const { approvals, answers } = await engineRows(id)
        expect(approvals.map((a) => [a.state, a.current_step])).toEqual([["waiting", 2]])
        expect(answers.filter((a) => a.cleared_at === null).map((a) => [a.step_key, a.answer])).toEqual([["check", "approved"]])
        // The Filing approvers are asked next; the Check list no longer is.
        expect(await waitingFor("ipasSigner", id)).toBe(true)
        expect(await waitingFor("support", id)).toBe(false)
        expect((await notices(id, "IPAS_FILING_APPROVAL_NEEDED")).map((n) => n.recipient_id)).toContain(ids.ipasSigner)
        // A second Check is refused by the module.
        const again = await answer("check", "finance", id, "approved")
        expect(again.error?.code).toBe("22023")
        expect(again.error.message).toMatch(/already checked/)
    })

    it("never asks, and refuses in the old words, someone who gave the Check to also file", async () => {
        const id = await openChecked()
        await svc().from("ipas_signer_lists").insert({ list_key: "s7_approved", employee_id: ids.finance })
        expect(await waitingFor("finance", id)).toBe(false)
        expect(await waitingFor("ipasSigner", id)).toBe(true)
        const refused = await answer("file", "finance", id, "approved")
        expect(refused.error?.code).toBe("42501")
        expect(refused.error.message).toMatch(/you checked .*, so someone else on the Filing approvers list files it/)
        expect((await ipasRow(id)).state).toBe("open")
        expect((await live(id)).map((r) => r.role).sort()).toEqual(["checked", "noted", "received"])
    })

    it("refuses Approve and file before the Check is given, in the old words", async () => {
        const id = await openUnchecked()
        const { error } = await answer("file", "ipasSigner", id, "approved")
        expect(error?.code).toBe("22023")
        expect(error.message).toMatch(/Approved needs Received, Noted and Checked first/)
        expect((await ipasRow(id)).state).toBe("open")
    })

    it("refuses Approve and file until Landed Cost is LC Odoo Done, and says so", async () => {
        const id = await openUnchecked({ lcDone: false })
        await insertSignoff(id, 7, "received", ids.finance)
        await insertSignoff(id, 7, "noted", ids.finance)
        await insertSignoff(id, 7, "checked", ids.finance)
        const { error } = await answer("file", "ipasSigner", id, "approved")
        expect(error?.code).toBe("22023")
        expect(error.message).toMatch(/can't be filed until LC Odoo Done/)
        expect((await ipasRow(id)).state).toBe("open")
        await sql().query(`update public.ipas set computation_status = 'lc_odoo_done' where id = $1`, [id])
        expect((await answer("file", "ipasSigner", id, "approved")).error).toBeNull()
    })

    it("files the IPAS: it is locked and Done, the Approval is closed, and the people who checked hear it", async () => {
        const id = await openChecked()
        const { error } = await answer("file", "ipasSigner", id, "approved")
        expect(error).toBeNull()
        const row = await ipasRow(id)
        expect(row.state).toBe("filed")
        expect(row.filed_at).not.toBeNull()
        expect((await live(id)).find((r) => r.role === "approved")).toMatchObject({ signed_by: ids.ipasSigner, signature_declined: false })
        const events = (await svc().from("ipas_events").select("kind").eq("ipas_id", id)).data.map((e) => e.kind)
        expect(events).toContain("filed")
        const { approvals } = await engineRows(id)
        expect(approvals.map((a) => a.state)).toEqual(["approved"])
        expect((await notices(id, "IPAS_FILING_APPROVAL_ANSWERED")).map((n) => n.recipient_id)).toEqual([ids.finance])
        // Locked: a filed IPAS is not answered again.
        const again = await answer("file", "ipasSigner", id, "approved")
        expect(again.error?.code).toBe("AP409")
    })

    it("returns with a reason, clears the Check, and asks the Check list again", async () => {
        const id = await openChecked()
        const empty = await answer("file", "ipasSigner", id, "returned", "  ")
        expect(empty.error?.code).toBe("22023")
        expect(empty.error.message).toMatch(/needs a reason/)
        // Someone on no Filing list, and a Super Admin on none, cannot return it, as today.
        expect((await answer("file", "ordinary", id, "returned", "No")).error?.code).toBe("42501")
        expect((await answer("file", "superAdmin", id, "returned", "No")).error?.code).toBe("42501")
        expect((await live(id)).map((r) => r.role).sort()).toEqual(["checked", "noted", "received"])

        expect((await answer("file", "ipasSigner", id, "returned", "Attach the BIR 2307")).error).toBeNull()
        expect(await live(id)).toHaveLength(0)
        expect((await cleared(id)).map((r) => r.cleared_reason)).toEqual(["Returned: Attach the BIR 2307", "Returned: Attach the BIR 2307", "Returned: Attach the BIR 2307"])
        const { approvals, answers } = await engineRows(id)
        // The same Approval waits again at the Check; every answer is kept and marked cleared.
        expect(approvals.map((a) => [a.round, a.state, a.current_step])).toEqual([[1, "waiting", 1]])
        expect(answers.every((a) => a.cleared_at !== null)).toBe(true)
        expect(answers.find((a) => a.answer === "returned")).toMatchObject({ reason: "Attach the BIR 2307", answered_by: ids.ipasSigner })
        expect(await waitingFor("finance", id)).toBe(true)
        expect(await waitingFor("ipasSigner", id)).toBe(false)
        // Whoever gave the Check hears it, with the reason.
        expect((await notices(id, "IPAS_FILING_APPROVAL_ANSWERED")).map((n) => [n.recipient_id, /Attach the BIR 2307/.test(n.message)])).toEqual([[ids.finance, true]])
        // The sections stay approved, so Filing stays open: the Check is given again.
        expect((await answer("check", "finance", id, "approved")).error).toBeNull()
        expect((await engineRows(id)).approvals.map((a) => [a.state, a.current_step])).toEqual([["waiting", 2]])
    })

    it("hands the old functions' Check, Return and Approve and file to the engine once Live, and returns what they return today", async () => {
        const id = await openUnchecked()
        const checked = await rpc("finance", "ipas_sign_check", { p_ipas_id: id })
        expect(checked.error).toBeNull()
        expect(checked.data).toMatchObject({ section: 7, role: "checked", given: ["received", "noted", "checked"], stage: "approve_ready", filed: false, notify_ids: [] })
        expect((await engineRows(id)).answers.filter((a) => a.cleared_at === null && a.step_key === "check")).toHaveLength(1)

        const sent = await rpc("ipasSigner", "ipas_send_back", { p_ipas_id: id, p_section: 7, p_reason: "Wrong supplier" })
        expect(sent.error).toBeNull()
        expect(sent.data).toMatchObject({ section: 7, cleared_roles: ["checked", "noted", "received"], preparer_ids: [], notify_ids: [] })
        expect((await engineRows(id)).approvals.map((a) => [a.state, a.current_step])).toEqual([["waiting", 1]])
        const empty = await rpc("ipasSigner", "ipas_send_back", { p_ipas_id: id, p_section: 7, p_reason: "  " })
        expect(empty.error?.code).toBe("22023")
        expect(empty.error.message).toMatch(/give a reason/)

        expect((await rpc("finance", "ipas_sign_check", { p_ipas_id: id })).error).toBeNull()
        const done = await rpc("ipasSigner", "ipas_sign", { p_ipas_id: id, p_section: 7, p_role: "approved" })
        expect(done.error).toBeNull()
        expect(done.data).toMatchObject({ section: 7, role: "approved", filed: true, stage: "filed" })
        expect(done.data.signoff).toMatchObject({ signed_by: ids.ipasSigner })
        expect((await ipasRow(id)).state).toBe("filed")
        expect((await engineRows(id)).approvals.map((a) => a.state)).toEqual(["approved"])
    })

    it("keeps the old words when Approve and file is asked of the old function too early", async () => {
        const id = await openUnchecked()
        const { error } = await rpc("ipasSigner", "ipas_sign", { p_ipas_id: id, p_section: 7, p_role: "approved" })
        expect(error?.code).toBe("22023")
        expect(error.message).toMatch(/Approved needs Received, Noted and Checked first/)
    })

    it("is reopened by a Super Admin as today, and waits at the Check again", async () => {
        const id = await openChecked()
        expect((await answer("file", "ipasSigner", id, "approved")).error).toBeNull()
        expect((await rpc("ipasSigner", "ipas_reopen", { p_ipas_id: id, p_reason: "Wrong total" })).error?.code).toBe("42501")
        const reopened = await rpc("superAdmin", "ipas_reopen", { p_ipas_id: id, p_reason: "Wrong total" })
        expect(reopened.error).toBeNull()
        expect((await ipasRow(id)).state).toBe("open")
        expect(await live(id)).toHaveLength(0)
        const { approvals, answers } = await engineRows(id)
        expect(approvals.map((a) => [a.round, a.state, a.current_step])).toEqual([[1, "waiting", 1]])
        expect(answers.every((a) => a.cleared_at !== null)).toBe(true)
        expect(await waitingFor("finance", id)).toBe(true)
        // It can be checked and filed again.
        expect((await answer("check", "finance", id, "approved")).error).toBeNull()
        expect((await answer("file", "ipasSigner", id, "approved")).error).toBeNull()
        expect((await ipasRow(id)).state).toBe("filed")
    })

    it("catches a Check given one sign-off at a time on an old copy of the app", async () => {
        const id = await openUnchecked()
        await insertSignoff(id, 7, "received", ids.finance)
        await insertSignoff(id, 7, "noted", ids.finance)
        expect((await engineRows(id)).approvals.map((a) => [a.state, a.current_step])).toEqual([["waiting", 1]])
        await insertSignoff(id, 7, "checked", ids.finance)
        expect((await engineRows(id)).approvals.map((a) => [a.state, a.current_step])).toEqual([["waiting", 2]])
        expect(await waitingFor("ipasSigner", id)).toBe(true)
    })

    it("has no step that can be turned off or changed, in Settings or through the table", async () => {
        for (const step of ["check", "file"]) {
            const viaSettings = await rpc("superAdmin", "approval_set_step", { p_type: TYPE, p_step: step, p_enabled: false, p_people_needed: 1 })
            expect(viaSettings.error?.code, step).toBe("42501")
            expect(viaSettings.error.message).toMatch(/locked/)
            const needTwo = await rpc("superAdmin", "approval_set_step", { p_type: TYPE, p_step: step, p_enabled: true, p_people_needed: 2 })
            expect(needTwo.error?.code, step).toBe("42501")
            const direct = await svc().from("approval_steps").update({ enabled: false }).eq("type_key", TYPE).eq("key", step)
            expect(direct.error?.code, step).toBe("42501")
        }
        const { data } = await svc().from("approval_steps").select("key, enabled, locked, people_needed").eq("type_key", TYPE).order("position")
        expect(data).toEqual([
            { key: "check", enabled: true, locked: true, people_needed: 1 },
            { key: "file", enabled: true, locked: true, people_needed: 1 },
        ])
    })

    it("refuses a stale answer", async () => {
        const id = await openChecked()
        expect((await answer("file", "ipasSigner", id, "approved")).error).toBeNull()
        const stale = await answer("file", "ipasSigner", id, "approved", null, { p_seen_state: "waiting" })
        expect(stale.error?.code).toBe("AP409")
    })
})
