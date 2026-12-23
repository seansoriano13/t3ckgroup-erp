/**
 * Supplier Accreditation, approval and certificate (#1550): For Approval, the Approval type (shared
 * contract suite), certificate numbering and dates, the approver's narrow reading, and the freeze of
 * a cancelled invite. 20270126130000_1550_accreditation_approval.sql
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { purgeEngine, runApprovalContract } from "./support/approvalContract.js"
import {
    BUCKET, PURCHASER, setPurchaser, resetAccreditationLimiter, invite, openAsSupplier, sendPaper, purgeAccreditations,
} from "./support/accreditation.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const made = []
/** A cast member with neither Purchasing nor Finance access. */
const APPROVER = "hr"

const manilaDate = (addDays = 0) =>
    new Date(Date.now() + addDays * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Manila" })
const oneYearOn = () => {
    const [y, m, d] = manilaDate().split("-").map(Number)
    // 29 February plus a year is 28 February, as the database counts it.
    return `${y + 1}-${String(m).padStart(2, "0")}-${String(m === 2 && d === 29 ? 28 : d).padStart(2, "0")}`
}

const setApprovers = async (...people) => {
    await svc().from("ipas_signer_lists").delete().eq("list_key", "accreditation_approvers")
    if (!people.length) return
    const { error } = await svc().from("ipas_signer_lists").insert(people.map((p) => ({ list_key: "accreditation_approvers", employee_id: p })))
    if (error) throw error
}
const app = async (id) => (await svc().from("accreditations").select("*").eq("id", id).single()).data
const move = async (id, to) => {
    const { error } = await svc().rpc("_accreditation_move", { p_id: id, p_to: to, p_actor: null, p_by: "system" })
    if (error) throw new Error(error.message)
}
const papersOf = async (id) =>
    (await svc().from("accreditation_papers").select("id, label, group_no, required, expires, accreditation_paper_files(id, path, replaced_at)")
        .eq("accreditation_id", id)).data
const currentFile = (paper) => paper.accreditation_paper_files.find((f) => !f.replaced_at)

async function newInvite() {
    const invited = await invite()
    made.push(invited.accreditation_id)
    return invited
}

/** Submitted, every required paper attached. `expiry` maps a paper label to its date. */
async function submitted({ expiry = {}, optional = [] } = {}) {
    const invited = await newInvite()
    await resetAccreditationLimiter()
    const { papers } = await openAsSupplier(invited.token)
    for (const paper of papers.filter((p) => p.required || optional.includes(p.label))) {
        await sendPaper(invited.token, paper.id, { expiry: expiry[paper.label] ?? null })
        await resetAccreditationLimiter()
    }
    const { data, error } = await anonymousClient().rpc("accreditation_supplier_submit", { p_token: invited.token })
    if (error) throw error
    expect(data).toEqual({ ok: true })
    return { ...invited, id: invited.accreditation_id }
}

const reviewerOf = (group) => (group === 2 ? "finance" : PURCHASER)
const mark = (paper, verdict = "ok", note = null) =>
    rpc(reviewerOf(paper.group_no), "accreditation_set_verdict", { p_file_id: currentFile(paper).id, p_verdict: verdict, p_note: note })

/** Marks every required paper OK, so the application reaches For Approval. */
async function approveAllPapers(id) {
    for (const paper of (await papersOf(id)).filter((p) => p.required)) {
        const { error } = await mark(paper)
        if (error) throw new Error(error.message)
    }
}
async function forApproval(options) {
    const made_ = await submitted(options)
    await approveAllPapers(made_.id)
    expect((await app(made_.id)).status).toBe("for_approval")
    return made_
}
const answer = (id, a, reason = null) =>
    rpc(APPROVER, "approval_answer", { p_type: "accreditation", p_record: id, p_step: "approve", p_answer: a, p_reason: reason })

beforeAll(async () => {
    await ensureCastLoaded()
    await setPurchaser(true)
})
beforeEach(resetAccreditationLimiter)
afterAll(async () => {
    await purgeEngine("accreditation")
    if (made.length) await svc().from("notifications").delete().in("reference_id", made)
    await setApprovers()
    await purgeAccreditations()
    await setPurchaser(false)
})

/** For Approval without files, as an operator would write it: enough for the engine's own rules. */
const openForContract = async () => {
    await setPurchaser(true)
    const { accreditation_id: id } = await newInvite()
    const { error } = await svc().from("accreditations").update({ status: "for_approval" }).eq("id", id)
    if (error) throw error
    return id
}

runApprovalContract({
    typeKey: "accreditation",
    stepKey: "approve",
    yes: "approved",
    no: "declined",
    asked: APPROVER,
    notAsked: "ordinary",
    // Not `outsider`: earlier files give that cast member Purchasing access, which may read these.
    cannotRead: "ordinary",
    canChange: false,
    setup: async () => {
        await setPurchaser(true)
        await setApprovers(ids[APPROVER])
    },
    teardown: async () => {
        await setApprovers()
        await svc().from("notifications").delete().in("reference_id", made)
    },
    open: openForContract,
    fields: async (id) => {
        const r = await app(id)
        const state = { for_approval: "waiting", approved: "approved", rejected: "declined" }[r.status]
        return { state, by: r.decided_by, reason: r.decision_reason }
    },
    // An expired required paper: Apply refuses the certificate.
    breakApply: async (id) => {
        const paper = (await papersOf(id)).find((p) => p.required && p.expires)
        const { error } = await svc().from("accreditation_paper_files").insert({
            paper_id: paper.id, path: `${id}/expired.pdf`, file_name: "expired.pdf",
            mime_type: "application/pdf", size_bytes: 4, expiry_date: manilaDate(-1),
        })
        if (error) throw error
    },
    bells: async (id, who) =>
        (await svc().from("notifications").select("id").eq("reference_id", id)
            .eq("type", "ACCREDITATION_APPROVAL_NEEDED").eq("recipient_id", ids[who])).data,
    oldPath: async (id, who) =>
        (await clientFor(who)).from("accreditations").update({ status: "approved" }).eq("id", id).select(),
    oldPathRefused: true,
    oldFieldWrite: async (id, a) => {
        const { error } = await svc().from("accreditations").update({
            status: a === "approved" ? "approved" : "rejected", decided_by: ids[APPROVER], decided_at: new Date().toISOString(),
        }).eq("id", id)
        if (error) throw error
    },
})

describe("For Approval", () => {
    it("is reached by the last required paper marked OK, not before", async () => {
        const a = await submitted()
        const required = (await papersOf(a.id)).filter((p) => p.required)
        for (const paper of required.slice(0, -1)) expect((await mark(paper)).error).toBeNull()
        expect((await app(a.id)).status).toBe("under_review")
        expect((await mark(required.at(-1))).error).toBeNull()
        expect((await app(a.id)).status).toBe("for_approval")
    })

    it("waits while an optional paper is still marked Needs fix, and goes on once it is answered OK", async () => {
        const a = await submitted({ optional: ["List of major clients"] })
        const optional = (await papersOf(a.id)).find((p) => p.label === "List of major clients")
        expect((await mark(optional, "needs_fix", "Add the addresses")).error).toBeNull()
        await approveAllPapers(a.id)
        expect((await app(a.id)).status).toBe("under_review")
        expect((await mark(optional)).error).toBeNull()
        expect((await app(a.id)).status).toBe("for_approval")
    })

    it("waits while a required paper is expired, and goes on once its date is corrected", async () => {
        const a = await submitted({ expiry: { "Mayor's Permit": manilaDate(-1) } })
        await approveAllPapers(a.id)
        expect((await app(a.id)).status).toBe("under_review")
        const permit = (await papersOf(a.id)).find((p) => p.label === "Mayor's Permit")
        const { error } = await rpc(PURCHASER, "accreditation_set_expiry", { p_file_id: currentFile(permit).id, p_expiry_date: manilaDate(30) })
        expect(error).toBeNull()
        expect((await app(a.id)).status).toBe("for_approval")
    })
})

describe("approving", () => {
    beforeAll(() => setApprovers(ids[APPROVER]))

    it("numbers certificates in turn, losing none to a refused approval", async () => {
        const first = await forApproval()
        const second = await forApproval({ expiry: { "Mayor's Permit": manilaDate(40), "Valid ID of the authorized representative": manilaDate(900) } })
        const dead = await forApproval({ expiry: { "Mayor's Permit": manilaDate(5) } })
        const last = await forApproval({ expiry: { "Mayor's Permit": manilaDate(900) } })

        expect((await answer(first.id, "approved")).error).toBeNull()
        const permit = (await papersOf(dead.id)).find((p) => p.label === "Mayor's Permit")
        await svc().from("accreditation_paper_files").update({ expiry_date: manilaDate(-1) }).eq("id", currentFile(permit).id)
        const refused = await answer(dead.id, "approved")
        expect(refused.error?.message).toMatch(/Mayor's Permit expired on .*no certificate can be issued/)
        expect((await app(dead.id)).status).toBe("for_approval")
        expect((await answer(second.id, "approved")).error).toBeNull()
        expect((await answer(last.id, "approved")).error).toBeNull()

        const rows = [await app(first.id), await app(second.id), await app(last.id)]
        const year = manilaDate().slice(0, 4)
        for (const row of rows) expect(row.certificate_number).toMatch(new RegExp(`^SA-${year}-\\d{4}$`))
        const numbers = rows.map((r) => Number(r.certificate_number.slice(-4)))
        expect(numbers).toEqual([numbers[0], numbers[0] + 1, numbers[0] + 2])
        // Valid until: one year at most, else the earliest required paper.
        expect(rows.map((r) => r.valid_until)).toEqual([oneYearOn(), manilaDate(40), oneYearOn()])
        expect(rows[0]).toMatchObject({ status: "approved", approved_on: manilaDate(), decided_by: ids[APPROVER] })

        await resetAccreditationLimiter()
        const { data } = await anonymousClient().rpc("accreditation_supplier_certificate", { p_token: first.token })
        expect(data).toEqual({
            ok: true, company_name: "[policy-tier] Harbor Trading", kind: "supplier",
            certificate_number: rows[0].certificate_number, approved_on: manilaDate(), valid_until: oneYearOn(),
        })
        const other = await anonymousClient().rpc("accreditation_supplier_certificate", { p_token: dead.token })
        expect(other.data).toEqual({ ok: false, reason: "not_approved" })
    })

    it("records the reason on a rejection and tells the supplier", async () => {
        const a = await forApproval()
        expect((await answer(a.id, "declined", "Not needed now")).error).toBeNull()
        expect(await app(a.id)).toMatchObject({ status: "rejected", decision_reason: "Not needed now", certificate_number: null })
        await resetAccreditationLimiter()
        const { data } = await anonymousClient().rpc("accreditation_supplier_review", { p_token: a.token })
        expect(data.rejected_reason).toBe("Not needed now")
    })

    it("opens a new round on renewal, keeps the number and gives a new date", async () => {
        const a = await forApproval({ expiry: { "Mayor's Permit": manilaDate(10) } })
        expect((await answer(a.id, "approved")).error).toBeNull()
        const before = await app(a.id)
        await move(a.id, "expired")
        await move(a.id, "under_review")
        const permit = (await papersOf(a.id)).find((p) => p.label === "Mayor's Permit")
        await rpc(PURCHASER, "accreditation_set_verdict", { p_file_id: currentFile(permit).id, p_verdict: "needs_fix", p_note: "Renew it" })
        await svc().from("accreditation_paper_files").update({ expiry_date: manilaDate(200) }).eq("id", currentFile(permit).id)
        expect((await mark(permit)).error).toBeNull()
        expect((await app(a.id)).status).toBe("for_approval")
        const { data: rounds } = await svc().from("approvals").select("round, state").eq("record_id", a.id).order("round")
        expect(rounds).toEqual([{ round: 1, state: "approved" }, { round: 2, state: "waiting" }])
        const bells = await svc().from("notifications").select("id").eq("reference_id", a.id)
            .eq("type", "ACCREDITATION_APPROVAL_NEEDED").eq("recipient_id", ids[APPROVER])
        expect(bells.data).toHaveLength(2)

        expect((await answer(a.id, "approved")).error).toBeNull()
        expect(await app(a.id)).toMatchObject({ certificate_number: before.certificate_number, valid_until: manilaDate(200) })
        const { data: lines } = await svc().from("accreditation_events").select("note").eq("accreditation_id", a.id)
            .eq("to_status", "approved").order("created_at")
        expect(lines.map((l) => l.note.startsWith(`Certificate ${before.certificate_number}, valid until `))).toEqual([true, true])
    })
})

describe("the approver's reading", () => {
    it("covers an application waiting for them, its papers included, and no other", async () => {
        await setApprovers(ids[APPROVER])
        const waiting = await forApproval()
        const other = await submitted()
        const c = await clientFor(APPROVER)
        const readable = async (table, column, id) => (await c.from(table).select(column).eq(column, id)).data.length
        const bank = (await papersOf(waiting.id)).find((p) => p.label === "Bank certificate")
        const otherBank = (await papersOf(other.id)).find((p) => p.label === "Bank certificate")

        expect(await readable("accreditations", "id", waiting.id)).toBe(1)
        expect(await readable("accreditations", "id", other.id)).toBe(0)
        expect(await readable("accreditation_paper_files", "id", currentFile(bank).id)).toBe(1)
        expect(await readable("accreditation_paper_files", "id", currentFile(otherBank).id)).toBe(0)
        expect((await c.storage.from(BUCKET).createSignedUrl(currentFile(bank).path, 60)).error).toBeNull()
        expect((await c.storage.from(BUCKET).createSignedUrl(currentFile(otherBank).path, 60)).error).not.toBeNull()
        expect((await rpc(APPROVER, "accreditation_review_summary", { p_id: waiting.id })).data.length).toBeGreaterThan(0)
        expect((await rpc(APPROVER, "accreditation_review_summary", { p_id: other.id })).data).toEqual([])
        // The list gives no IPAS right.
        expect((await rpc(APPROVER, "ipas_can_read", {})).data).toBe(false)
        expect((await rpc(APPROVER, "ipas_can_post", {})).data).toBe(false)
        const { data: readsIpas } = await svc().rpc("_ipas_employee_can_read", { p_employee_id: ids[APPROVER] })
        expect(readsIpas).toBe(false)

        // Answered: the record stays readable, the files close.
        expect((await answer(waiting.id, "approved")).error).toBeNull()
        expect(await readable("accreditations", "id", waiting.id)).toBe(1)
        expect(await readable("accreditation_paper_files", "id", currentFile(bank).id)).toBe(0)
    })

    it("lets a Super Admin change the list, and says when nobody is on it", async () => {
        await setApprovers()
        expect((await rpc(PURCHASER, "accreditation_has_approver", {})).data).toBe(false)
        const set = await rpc("superAdmin", "ipas_set_signer_list", { p_list_key: "accreditation_approvers", p_employee_ids: [ids[APPROVER]] })
        expect(set.error).toBeNull()
        expect((await rpc(PURCHASER, "accreditation_has_approver", {})).data).toBe(true)
    })
})

describe("View only on Purchasing (#1849)", () => {
    const NAME = "1550 purchasing view"
    const clear = () => sql().query("delete from public.access_groups where name = $1", [NAME])
    afterAll(clear)

    it("opens the IPAS but no supplier application, and cannot invite", async () => {
        await clear()
        const { rows: [group] } = await sql().query("insert into public.access_groups (name) values ($1) returning id", [NAME])
        await sql().query("insert into public.access_group_rights (group_id, right_key, level) values ($1, 'purchasing', 'view')", [group.id])
        await sql().query("insert into public.access_group_members (group_id, employee_id) values ($1, $2)", [group.id, ids.ordinary])
        const { id } = await submitted()

        expect((await rpc("ordinary", "ipas_can_read", {})).data).toBe(true)
        expect((await rpc("ordinary", "accreditation_my_access", {})).data).toEqual({ invite: false, open: [], review: [] })
        expect((await (await clientFor("ordinary")).from("accreditations").select("id").eq("id", id)).data).toEqual([])
        // Full access, for contrast.
        expect((await (await clientFor(PURCHASER)).from("accreditations").select("id").eq("id", id)).data).toHaveLength(1)
    })
})

describe("a cancelled invite", () => {
    it("refuses verdicts, moves and approval", async () => {
        await setApprovers(ids[APPROVER])
        const reviewing = await submitted()
        const waiting = await forApproval()
        for (const a of [reviewing, waiting]) {
            expect((await rpc(PURCHASER, "accreditation_invite_cancel", { p_invite_id: a.invite_id })).error).toBeNull()
        }
        const paper = (await papersOf(reviewing.id)).find((p) => p.required && p.group_no === 1)
        expect((await mark(paper)).error?.message).toMatch(/cancelled/)
        expect((await rpc(PURCHASER, "accreditation_send_back", { p_id: reviewing.id })).error).not.toBeNull()
        expect((await answer(waiting.id, "approved")).error).not.toBeNull()
        expect(await app(waiting.id)).toMatchObject({ status: "for_approval", certificate_number: null })
        const { data: a } = await svc().from("approvals").select("state").eq("record_id", waiting.id)
        expect(a).toEqual([{ state: "cancelled" }])
    })
})
