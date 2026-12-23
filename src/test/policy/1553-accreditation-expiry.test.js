/**
 * Supplier Accreditation, expiry, renewal and reminders (#1553): the daily job on Manila dates, the
 * renewal through the supplier's link, and when an application became Returned.
 * 20270120170000_1553_accreditation_expiry.sql
 *
 * The job is called through the service role (no client may run it), with a date to stand on.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { purgeEngine } from "./support/approvalContract.js"
import {
    PURCHASER, setPurchaser, resetAccreditationLimiter, invite, openAsSupplier, ticket, sendPaper, purgeAccreditations,
} from "./support/accreditation.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const made = []
/** A cast member with neither Purchasing nor Finance access. */
const APPROVER = "hr"
const PERMIT = "Mayor's Permit"

const manilaDate = (addDays = 0) =>
    new Date(Date.now() + addDays * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Manila" })

const daily = async (days = 0) => {
    const { data, error } = await svc().rpc("accreditation_daily", { p_today: manilaDate(days) })
    if (error) throw new Error(error.message)
    expect(data.failed).toBe(0)
    return data
}
const supplier = async (name, args) => {
    await resetAccreditationLimiter()
    const { data, error } = await anonymousClient().rpc(name, args)
    if (error) throw new Error(error.message)
    return data
}
const app = async (id) => (await svc().from("accreditations").select("*").eq("id", id).single()).data
const papersOf = async (id) =>
    (await svc().from("accreditation_papers")
        .select("id, label, group_no, required, expires, flagged, accreditation_paper_files(id, replaced_at, verdict, verdict_note, expiry_date)")
        .eq("accreditation_id", id)).data
const paperOf = async (id, label) => (await papersOf(id)).find((p) => p.label === label)
const currentFile = (paper) => paper.accreditation_paper_files.find((f) => !f.replaced_at)
const reminders = async (id) =>
    (await svc().from("accreditation_emails").select("kind, detail, status").eq("accreditation_id", id).eq("kind", "expiry_reminder")).data

const emails = async (id, kind) =>
    (await svc().from("accreditation_emails").select("detail").eq("accreditation_id", id).eq("kind", kind)).data

const mark = (paper, verdict = "ok", note = null) =>
    rpc(paper.group_no === 2 ? "finance" : PURCHASER, "accreditation_set_verdict", { p_file_id: currentFile(paper).id, p_verdict: verdict, p_note: note })
const answer = (id) =>
    rpc(APPROVER, "approval_answer", { p_type: "accreditation", p_record: id, p_step: "approve", p_answer: "approved", p_reason: null })

const send = async (token, paperId, expiry = null) => {
    await resetAccreditationLimiter()
    await sendPaper(token, paperId, { expiry })
}

/** For Approval with every required paper OK. `expiry` maps a paper label to its date. */
async function forApproval(expiry = {}) {
    const invited = await invite()
    const id = invited.accreditation_id
    made.push(id)
    await resetAccreditationLimiter()
    const { papers } = await openAsSupplier(invited.token)
    for (const paper of papers.filter((p) => p.required)) await send(invited.token, paper.id, expiry[paper.label] ?? null)
    expect((await supplier("accreditation_supplier_submit", { p_token: invited.token })).ok).toBe(true)
    for (const paper of (await papersOf(id)).filter((p) => p.required)) {
        const { error } = await mark(paper)
        if (error) throw new Error(error.message)
    }
    expect((await app(id)).status).toBe("for_approval")
    return { ...invited, id }
}
async function approved(expiry) {
    const a = await forApproval(expiry)
    expect((await answer(a.id)).error).toBeNull()
    return a
}

beforeAll(async () => {
    await ensureCastLoaded()
    await setPurchaser(true)
    await svc().from("ipas_signer_lists").delete().eq("list_key", "accreditation_approvers")
    const { error } = await svc().from("ipas_signer_lists").insert({ list_key: "accreditation_approvers", employee_id: ids[APPROVER] })
    if (error) throw error
})
beforeEach(resetAccreditationLimiter)
afterAll(async () => {
    await purgeEngine("accreditation")
    if (made.length) await svc().from("notifications").delete().in("reference_id", made)
    await svc().from("ipas_signer_lists").delete().eq("list_key", "accreditation_approvers")
    await purgeAccreditations()
    await setPurchaser(false)
})

describe("the daily job", () => {
    it("is run by no client", async () => {
        for (const client of [anonymousClient(), await clientFor("superAdmin")]) {
            expect((await client.rpc("accreditation_daily", {})).error).not.toBeNull()
        }
    })

    it("expires an Approved application once a required paper is past its date, and not on the day", async () => {
        const a = await approved({ [PERMIT]: manilaDate(10) })
        await daily(10)
        expect((await app(a.id)).status).toBe("approved")
        await daily(11)
        expect((await app(a.id)).status).toBe("expired")
        await daily(11)
        const { data: lines } = await (await clientFor(PURCHASER)).from("accreditation_events")
            .select("actor_kind, note").eq("accreditation_id", a.id).eq("to_status", "expired")
        expect(lines).toHaveLength(1)
        expect(lines[0].actor_kind).toBe("system")
        expect(lines[0].note).toContain(PERMIT)
    })

    it("expires a certificate past its valid-until date though no paper is", async () => {
        const a = await approved()
        await daily(367)
        expect((await app(a.id)).status).toBe("expired")
        const flagged = (await papersOf(a.id)).filter((p) => p.flagged)
        expect(flagged.length).toBeGreaterThan(0)
        expect(flagged.every((p) => p.required && p.expires)).toBe(true)
    })

    it("leaves a cancelled invite alone", async () => {
        const a = await approved({ [PERMIT]: manilaDate(10) })
        expect((await rpc(PURCHASER, "accreditation_invite_cancel", { p_invite_id: a.invite_id })).error).toBeNull()
        await daily(11)
        expect((await app(a.id)).status).toBe("approved")
        expect(await reminders(a.id)).toEqual([])
    })
})

describe("the reminder", () => {
    it("is queued once, from 30 days before a required paper expires", async () => {
        const a = await approved({ [PERMIT]: manilaDate(45) })
        await daily(14)
        expect(await reminders(a.id)).toEqual([])
        await daily(15)
        await daily(15)
        // A missed day is caught up, but the row is still one.
        await daily(20)
        const rows = await reminders(a.id)
        expect(rows).toHaveLength(1)
        expect(rows[0].detail).toContain(PERMIT)
    })

    it("is not queued for a paper already expired", async () => {
        const a = await approved({ [PERMIT]: manilaDate(5) })
        await daily(6)
        expect(await reminders(a.id)).toEqual([])
    })
})

describe("the end of the certificate", () => {
    it("is reminded once from 30 days before, when no paper's reminder names that date", async () => {
        const a = await approved()
        const until = (await app(a.id)).valid_until
        const days = Math.round((Date.parse(until) - Date.parse(manilaDate())) / 86400000)
        await daily(days - 31)
        expect(await emails(a.id, "certificate_reminder")).toEqual([])
        await daily(days - 30)
        await daily(days - 29)
        expect(await emails(a.id, "certificate_reminder")).toHaveLength(1)
    })

    it("is left to the paper's reminder when a paper ends on that date", async () => {
        const a = await approved({ [PERMIT]: manilaDate(45) })
        await daily(20)
        expect(await reminders(a.id)).toHaveLength(1)
        expect(await emails(a.id, "certificate_reminder")).toEqual([])
    })
})

describe("renewal", () => {
    it("asks only for the expired paper, goes back through review and gets a new date", async () => {
        const a = await approved({ [PERMIT]: manilaDate(10), "Valid ID of the authorized representative": manilaDate(900) })
        const before = await app(a.id)
        await daily(11)

        const review = await supplier("accreditation_supplier_review", { p_token: a.token })
        const permit = await paperOf(a.id, PERMIT)
        expect(review.flagged).toEqual([{ paper_id: permit.id, note: null, sent: false }])
        const other = await paperOf(a.id, "Valid ID of the authorized representative")
        expect((await ticket(a.token, "upload", other.id)).reason).toBe("not_editable")
        // The answered file keeps its date: only a new file renews.
        const dated = await supplier("accreditation_supplier_set_expiry", { p_token: a.token, p_paper_id: permit.id, p_expiry_date: manilaDate(400) })
        expect(dated.ok).toBe(false)
        expect(await supplier("accreditation_supplier_submit", { p_token: a.token })).toMatchObject({ reason: "missing", missing: [PERMIT] })

        // One email says what to send.
        expect(await emails(a.id, "expired")).toEqual([{ detail: PERMIT }])

        await send(a.token, permit.id, manilaDate(200))
        expect((await supplier("accreditation_supplier_submit", { p_token: a.token })).ok).toBe(true)
        expect((await app(a.id)).status).toBe("under_review")

        expect((await mark(await paperOf(a.id, PERMIT))).error).toBeNull()
        expect((await app(a.id)).status).toBe("for_approval")
        expect((await answer(a.id)).error).toBeNull()
        expect(await app(a.id)).toMatchObject({ status: "approved", certificate_number: before.certificate_number, valid_until: manilaDate(200) })
    })
})

describe("a paper running out while For Approval", () => {
    it("takes the application back to Under Review, closes the round and marks the paper", async () => {
        const a = await forApproval({ [PERMIT]: manilaDate(10) })
        await daily(11)
        expect((await app(a.id)).status).toBe("under_review")
        const { data: rounds } = await svc().from("approvals").select("round, state").eq("record_id", a.id)
        expect(rounds).toEqual([{ round: 1, state: "cancelled" }])
        expect(currentFile(await paperOf(a.id, PERMIT))).toMatchObject({ verdict: "needs_fix" })
        // The reviewers of that paper's group are told in the app.
        const { data: alerts } = await svc().from("notifications").select("recipient_id")
            .eq("reference_id", a.id).eq("title", "Accreditation back under review")
        expect(alerts.map((n) => n.recipient_id)).toContain(ids[PURCHASER])
        expect((await rpc(PURCHASER, "accreditation_send_back", { p_id: a.id })).error).toBeNull()
        expect((await app(a.id)).status).toBe("returned")
    })

    it("is a move only the job makes", async () => {
        const a = await forApproval()
        const { error } = await svc().rpc("_accreditation_move", { p_id: a.id, p_to: "under_review", p_actor: ids.superAdmin })
        expect(error?.code).toBe("AC409")
    })
})

describe("No reply for 60 days", () => {
    it("is counted from when the application became Returned, which changes nothing else", async () => {
        const a = await forApproval({ [PERMIT]: manilaDate(10) })
        await daily(11)
        expect((await app(a.id)).returned_at).toBeNull()
        await rpc(PURCHASER, "accreditation_send_back", { p_id: a.id })
        const sent = await app(a.id)
        expect(sent.returned_at.length).toBeGreaterThan(0)
        await daily(100)
        expect((await app(a.id)).status).toBe("returned")
    })
})
