/**
 * Supplier Accreditation, review (#1549): per-paper verdicts by the group's reviewer, the Returned
 * re-send, Reject, the reviewer's expiry date, the staff-only CRIF paper, and the submission alert.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import {
    BUCKET, PDF, PURCHASER, setPurchaser, resetAccreditationLimiter, invite, openAsSupplier, sendPaper, ticket, purgeAccreditations,
} from "./support/accreditation.js"

const svc = () => serviceClient()
const anon = () => anonymousClient()
const applications = []

beforeAll(async () => {
    await ensureCastLoaded()
    await setPurchaser(true)
})
beforeEach(resetAccreditationLimiter)
afterAll(async () => {
    if (applications.length) await svc().from("notifications").delete().in("reference_id", applications)
    await purgeAccreditations()
    await setPurchaser(false)
})

const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const asSupplier = async (name, args) => {
    const { data, error } = await anon().rpc(`accreditation_supplier_${name}`, args)
    if (error) throw new Error(error.message)
    return data
}
const status = async (id) => (await svc().from("accreditations").select("status").eq("id", id).single()).data.status

/** A submitted application with every required paper attached. */
async function submitted() {
    const made = await invite()
    applications.push(made.accreditation_id)
    const { papers } = await openAsSupplier(made.token)
    for (const paper of papers.filter((p) => p.required)) await sendPaper(made.token, paper.id)
    await resetAccreditationLimiter()
    expect(await asSupplier("submit", { p_token: made.token })).toEqual({ ok: true })
    const { data } = await svc().from("accreditation_papers").select("id, label, group_no, accreditation_paper_files(id, path)")
        .eq("accreditation_id", made.accreditation_id)
    const paper = (label) => data.find((p) => p.label === label)
    const file = (label) => paper(label).accreditation_paper_files[0]
    return { ...made, id: made.accreditation_id, paper, file, required: data.filter((p) => p.accreditation_paper_files.length) }
}

const mark = (who, fileId, verdict, note = null) => rpc(who, "accreditation_set_verdict", { p_file_id: fileId, p_verdict: verdict, p_note: note })

describe("marking a paper", () => {
    it("lets only the group's reviewer answer, moves to Under Review and records who and when", async () => {
        const app = await submitted()
        const permit = app.file("Mayor's Permit").id
        const bank = app.file("Bank certificate").id
        for (const who of ["ordinary", "hr"]) expect((await mark(who, permit, "ok")).error).not.toBeNull()
        expect((await mark(PURCHASER, bank, "ok")).error).not.toBeNull()
        expect((await mark("finance", permit, "ok")).error).not.toBeNull()
        expect((await mark(PURCHASER, permit, "needs_fix", "  ")).error).not.toBeNull()
        expect(await status(app.id)).toBe("submitted")

        expect((await mark(PURCHASER, permit, "ok")).error).toBeNull()
        expect((await mark("finance", bank, "needs_fix", "Name differs from the registration")).error).toBeNull()
        expect(await status(app.id)).toBe("under_review")
        const { data: row } = await svc().from("accreditation_paper_files").select("verdict, verdict_by, verdict_at").eq("id", permit).single()
        expect(row).toMatchObject({ verdict: "ok", verdict_by: ids[PURCHASER] })
        expect(row.verdict_at).not.toBeNull()
        const { data: lines } = await (await clientFor(PURCHASER)).from("accreditation_events")
            .select("actor_id, note").eq("accreditation_id", app.id).eq("action", "verdict").order("created_at")
        expect(lines).toEqual([
            { actor_id: ids[PURCHASER], note: "Mayor's Permit: not checked to Approved" },
            { actor_id: ids.finance, note: "Bank certificate: not checked to Declined: Name differs from the registration" },
        ])

        // Purchasing sees the answer on the group 2 paper, never its file.
        const { data: summary } = await rpc(PURCHASER, "accreditation_review_summary", { p_id: app.id })
        expect(summary.find((s) => s.paper_id === app.paper("Bank certificate").id)).toMatchObject({ has_file: true, verdict: "needs_fix" })
        const hidden = await (await clientFor(PURCHASER)).from("accreditation_paper_files").select("id").eq("id", bank)
        expect(hidden.data).toEqual([])
        expect((await rpc("ordinary", "accreditation_review_summary", { p_id: app.id })).data).toEqual([])
    })

    it("refuses a visitor every review function", async () => {
        const app = await submitted()
        for (const [name, args] of [
            ["accreditation_set_verdict", { p_file_id: app.file("Mayor's Permit").id, p_verdict: "ok" }],
            ["accreditation_send_back", { p_id: app.id }],
            ["accreditation_reject", { p_id: app.id, p_reason: "x" }],
            ["accreditation_set_expiry", { p_file_id: app.file("Mayor's Permit").id, p_expiry_date: "2028-01-01" }],
            ["accreditation_review_summary", { p_id: app.id }],
        ]) {
            expect((await anon().rpc(name, args)).error, name).not.toBeNull()
        }
    })
})

describe("Returned and re-send", () => {
    it("opens only the flagged papers to the supplier, keeps the old file and goes back to Submitted", async () => {
        const app = await submitted()
        const bank = app.paper("Bank certificate")
        const permit = app.paper("Mayor's Permit")
        await mark(PURCHASER, app.file("Mayor's Permit").id, "ok")
        expect((await rpc(PURCHASER, "accreditation_send_back", { p_id: app.id })).error).not.toBeNull()
        await mark("finance", app.file("Bank certificate").id, "needs_fix", "Too blurry to read")
        expect((await rpc("ordinary", "accreditation_send_back", { p_id: app.id })).error).not.toBeNull()
        expect((await rpc(PURCHASER, "accreditation_send_back", { p_id: app.id })).error).toBeNull()
        expect(await status(app.id)).toBe("returned")
        const { data: mail } = await svc().from("accreditation_emails").select("detail")
            .eq("accreditation_id", app.id).eq("kind", "returned").single()
        expect(mail.detail).toBe("Bank certificate: Too blurry to read")

        await resetAccreditationLimiter()
        expect(await asSupplier("review", { p_token: app.token })).toEqual({
            ok: true, flagged: [{ paper_id: bank.id, note: "Too blurry to read", sent: false }], rejected_reason: null,
        })
        const view = await openAsSupplier(app.token)
        expect(view.papers.filter((p) => p.can_edit).map((p) => p.id)).toEqual([bank.id])
        expect(await ticket(app.token, "upload", permit.id)).toEqual({ ok: false, reason: "not_editable" })
        expect(await asSupplier("submit", { p_token: app.token })).toEqual({ ok: false, reason: "missing", missing: ["Bank certificate"] })

        await sendPaper(app.token, bank.id, { name: "clear.pdf" })
        expect((await asSupplier("review", { p_token: app.token })).flagged[0].sent).toBe(true)
        expect(await asSupplier("submit", { p_token: app.token })).toEqual({ ok: true })
        expect(await status(app.id)).toBe("submitted")
        const { data: files } = await svc().from("accreditation_paper_files").select("verdict, replaced_at")
            .eq("paper_id", bank.id).order("uploaded_at")
        expect(files.map((f) => [f.verdict, Boolean(f.replaced_at)])).toEqual([["needs_fix", true], [null, false]])
        const { data: kept } = await svc().from("accreditation_paper_files").select("verdict").eq("paper_id", permit.id).single()
        expect(kept.verdict).toBe("ok")
        const { data: moves } = await svc().from("accreditation_events").select("to_status").eq("accreditation_id", app.id)
            .eq("action", "status").order("created_at")
        expect(moves.map((m) => m.to_status)).toEqual(["submitted", "under_review", "returned", "submitted"])
    })

    it("alerts Purchasing on each submission", async () => {
        const app = await submitted()
        const { data } = await svc().from("notifications").select("recipient_id, type, message").eq("reference_id", app.id)
        expect(data.map((n) => n.recipient_id)).toContain(ids[PURCHASER])
        expect(data.map((n) => n.recipient_id)).not.toContain(ids.ordinary)
        expect(data[0]).toMatchObject({ type: "ACCREDITATION_SUBMITTED" })
    })
})

describe("Reject", () => {
    it("needs Under Review or Returned and a reason, and tells the supplier why", async () => {
        const app = await submitted()
        const reject = (who, reason) => rpc(who, "accreditation_reject", { p_id: app.id, p_reason: reason })
        expect((await reject(PURCHASER, "No permit")).error).not.toBeNull()
        await mark(PURCHASER, app.file("Mayor's Permit").id, "ok")
        expect((await reject("ordinary", "No permit")).error).not.toBeNull()
        expect((await reject(PURCHASER, " ")).error).not.toBeNull()
        expect((await reject(PURCHASER, "Not a registered business")).error).toBeNull()
        expect(await status(app.id)).toBe("rejected")
        await resetAccreditationLimiter()
        expect(await asSupplier("review", { p_token: app.token })).toEqual({
            ok: true, flagged: [], rejected_reason: "Not a registered business",
        })
        expect((await reject(PURCHASER, "Again")).error).not.toBeNull()
        expect((await mark(PURCHASER, app.file("Mayor's Permit").id, "needs_fix", "late")).error).not.toBeNull()
    })
})

describe("the reviewer's expiry date", () => {
    it("is entered by the group's reviewer and logged", async () => {
        const app = await submitted()
        const permit = app.file("Mayor's Permit").id
        const set = (who) => rpc(who, "accreditation_set_expiry", { p_file_id: permit, p_expiry_date: "2028-03-31" })
        expect((await set("finance")).error).not.toBeNull()
        expect((await set(PURCHASER)).error).toBeNull()
        const { data } = await svc().from("accreditation_events").select("actor_id, note").eq("accreditation_id", app.id).eq("action", "expiry").single()
        expect(data).toEqual({ actor_id: ids[PURCHASER], note: "Mayor's Permit: expiry date none to 2028-03-31" })
    })
})

describe("the CRIF check", () => {
    it("is uploaded and answered by its reviewer only, and never reaches the supplier", async () => {
        const app = await submitted()
        const crif = app.paper("CRIF check")
        const path = `${app.id}/${crypto.randomUUID()}.pdf`
        const upload = async (who, at) => (await clientFor(who)).storage.from(BUCKET).upload(at, PDF, { contentType: "application/pdf" })
        for (const who of ["finance", "ordinary"]) expect((await upload(who, path)).error).not.toBeNull()
        expect((await upload(PURCHASER, path)).error).toBeNull()
        try {
            const add = (who) => rpc(who, "accreditation_staff_add_file", { p_paper_id: crif.id, p_path: path, p_file_name: "crif.pdf" })
            expect((await add("finance")).error).not.toBeNull()
            expect((await add(PURCHASER)).error).toBeNull()
            expect((await rpc("finance", "accreditation_set_result", { p_paper_id: crif.id, p_result: "flag" })).error).not.toBeNull()
            expect((await rpc(PURCHASER, "accreditation_set_result", { p_paper_id: crif.id, p_result: "flag" })).error).toBeNull()
            const { data } = await svc().from("accreditation_papers").select("result, result_by").eq("id", crif.id).single()
            expect(data).toEqual({ result: "flag", result_by: ids[PURCHASER] })

            await resetAccreditationLimiter()
            const view = await openAsSupplier(app.token)
            expect(view.papers.map((p) => p.id)).not.toContain(crif.id)
            expect(await ticket(app.token, "open", crif.id)).toEqual({ ok: false, reason: "bad_paper" })
        } finally {
            await svc().storage.from(BUCKET).remove([path])
        }
    })
})
