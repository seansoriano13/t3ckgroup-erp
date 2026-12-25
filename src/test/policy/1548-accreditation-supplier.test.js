/**
 * Supplier Accreditation, the applicant's side (#1548): a token reads and edits only its own
 * application, a wrong or missing or cancelled token gets nothing, papers are recorded only after
 * the stored file is checked, and Submit needs every required paper.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import {
    BUCKET, PDF, PURCHASER, setPurchaser, resetAccreditationLimiter, invite, openAsSupplier, ticket, putObject, sendPaper, purgeAccreditations,
} from "./support/accreditation.js"

const svc = () => serviceClient()
const anon = () => anonymousClient()
const staff = () => clientFor(PURCHASER)

beforeAll(async () => {
    await ensureCastLoaded()
    await setPurchaser(true)
})
beforeEach(resetAccreditationLimiter)
afterAll(async () => {
    await purgeAccreditations()
    await setPurchaser(false)
})

describe("opening the private link", () => {
    it("shows the papers in three groups without staff-only ones, and records the first opening", async () => {
        const { token, invite_id: inviteId } = await invite()
        const view = await openAsSupplier(token)
        expect(view.ok).toBe(true)
        expect(view.status).toBe("draft")
        expect([...new Set(view.papers.map((p) => p.group_no))]).toEqual([1, 2, 3])
        expect(view.papers.map((p) => p.label)).not.toContain("CRIF check")
        expect(view.papers.find((p) => p.label === "Mayor's Permit")).toMatchObject({ required: true, expires: true, file: null })
        const { data } = await (await staff()).from("accreditation_invites").select("first_opened_at").eq("id", inviteId).single()
        expect(data.first_opened_at).not.toBeNull()
    })

    it("gives nothing to a wrong, missing or cancelled token, without an error", async () => {
        const { token, invite_id: inviteId } = await invite()
        for (const bad of ["0".repeat(64), "", null]) {
            expect(await openAsSupplier(bad)).toEqual({ ok: false, reason: "not_found" })
        }
        await svc().from("accreditation_invites").update({ cancelled_at: new Date().toISOString() }).eq("id", inviteId)
        expect(await openAsSupplier(token)).toEqual({ ok: false, reason: "not_found" })
        const save = await anon().rpc("accreditation_supplier_save", { p_token: token, p_details: { address: "Elsewhere" } })
        expect(save.data).toEqual({ ok: false, reason: "not_found" })
        const copy = await (await staff()).rpc("accreditation_invite_token", { p_invite_id: inviteId })
        expect(copy.data).toBeNull()
    })

    it("stops answering an address's wrong tokens after ten, and still answers a right one from it", async () => {
        const { token } = await invite()
        for (let i = 0; i < 10; i++) expect((await openAsSupplier("f".repeat(64))).reason).toBe("not_found")
        expect(await openAsSupplier("f".repeat(64))).toEqual({ ok: false, reason: "rate_limited" })
        expect((await openAsSupplier(token)).ok).toBe(true)
    })

    it("lets a logged-out visitor read no table and no file", async () => {
        await invite()
        for (const table of [
            "accreditations", "accreditation_invites", "accreditation_invite_tokens", "accreditation_papers",
            "accreditation_paper_files", "accreditation_bank_details", "accreditation_events",
            "accreditation_document_types", "accreditation_group_access", "accreditation_rate_limits",
        ]) {
            const { data } = await anon().from(table).select("*")
            expect(data ?? [], table).toHaveLength(0)
        }
        const listed = await anon().storage.from(BUCKET).list()
        expect(listed.data ?? []).toHaveLength(0)
    })

    it("does not let a visitor use the ticket or the move function", async () => {
        const { token } = await invite()
        const { papers } = await openAsSupplier(token)
        const slot = await anon().rpc("accreditation_supplier_file_ticket", {
            p_token: token, p_action: "upload", p_paper_id: papers[0].id, p_client_ip: "x",
        })
        expect(slot.error).not.toBeNull()
        const move = await anon().rpc("_accreditation_move", { p_id: crypto.randomUUID(), p_to: "approved", p_actor: null })
        expect(move.error).not.toBeNull()
    })
})

describe("saving and sending papers", () => {
    it("saves details, keeps bank values apart and writes a history line", async () => {
        const { token, accreditation_id: id } = await invite()
        const saved = await anon().rpc("accreditation_supplier_save", {
            p_token: token,
            p_details: { address: "1 Pier Road", account_number: "000-111-222", not_a_field: "x" },
        })
        expect(saved.data).toEqual({ ok: true })
        const view = await openAsSupplier(token)
        expect(view.details).toEqual({ address: "1 Pier Road" })
        const buyer = await staff()
        const { data: row } = await buyer.from("accreditations").select("details").eq("id", id).single()
        expect(row.details).toEqual({ address: "1 Pier Road" })
        const { data: events } = await buyer.from("accreditation_events").select("actor_kind, action, note").eq("accreditation_id", id).eq("action", "details")
        expect(events).toHaveLength(1)
        expect(events[0].actor_kind).toBe("supplier")
        expect(events[0].note).toContain('Address: "" to "1 Pier Road"')
        expect(events[0].note).toContain("Account number changed")
        expect(events[0].note).not.toContain("000-111-222")
        // The whole number is kept for the people who pay; only the link hides it.
        const { data: kept } = await svc().from("accreditation_bank_details").select("details").eq("accreditation_id", id).single()
        expect(kept.details.account_number).toBe("000-111-222")
    })

    it("shows the applicant its own bank details, the account number as its last four, in every status", async () => {
        const { token, accreditation_id: id } = await invite()
        const other = await invite()
        const bank = { bank_name: "Fixture Bank", account_name: "Harbor Trading" }
        await anon().rpc("accreditation_supplier_save", { p_token: token, p_details: { ...bank, account_number: "0012-3456-7890" } })
        const withoutIdsAndTimes = (view) =>
            JSON.stringify(view)
                .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, "<id>")
                .replace(/\d{4}-\d{2}-\d{2}T[\d:.+Z-]+/g, "<time>")
        const check = async (status) => {
            const view = await openAsSupplier(token)
            expect(view, status).toMatchObject({ bank, account_number_masked: "•••• 7890" })
            expect(view.bank, status).toEqual(bank)
            // Ids and times are random digits: an id starting 33456 is not the account number.
            expect(withoutIdsAndTimes(view), status).not.toMatch(/0012|3456/)
        }
        await check("draft")
        expect(await openAsSupplier(other.token)).toMatchObject({ bank: {}, account_number_masked: null })

        for (const status of ["submitted", "under_review", "returned", "submitted", "under_review", "for_approval", "approved", "expired"]) {
            const { error } = await svc().rpc("_accreditation_move", { p_id: id, p_to: status, p_actor: ids.superAdmin })
            expect(error, status).toBeNull()
            await check(status)
        }
    })

    it("changes one bank detail and leaves the ones not sent, while Draft only", async () => {
        const { token, accreditation_id: id } = await invite()
        const save = async (details) => (await anon().rpc("accreditation_supplier_save", { p_token: token, p_details: details })).data
        const number = async () =>
            (await svc().from("accreditation_bank_details").select("details").eq("accreditation_id", id).single()).data.details.account_number
        await save({ bank_name: "Fixture Bank", account_number: "4321" })
        // Too short to have a last four of its own, so it is masked whole.
        expect((await openAsSupplier(token)).account_number_masked).toBe("••••")
        expect(await save({ account_number: "000 8765" })).toEqual({ ok: true })
        expect(await openAsSupplier(token)).toMatchObject({ bank: { bank_name: "Fixture Bank" }, account_number_masked: "•••• 8765" })
        // The page leaves an untyped account number out of what it saves.
        await save({ bank_name: "Other Bank" })
        expect(await number()).toBe("000 8765")
        await svc().rpc("_accreditation_move", { p_id: id, p_to: "submitted", p_actor: ids.superAdmin })
        expect(await save({ account_number: "1111" })).toEqual({ ok: false, reason: "not_editable" })
        expect(await number()).toBe("000 8765")
    })

    it("lets a group 2 paper be sent and replaced, but never opened by the token", async () => {
        const { token, accreditation_id: id } = await invite()
        const paper = (await openAsSupplier(token)).papers.find((p) => p.group_no === 2)
        await sendPaper(token, paper.id, { name: "old.pdf" })
        await sendPaper(token, paper.id, { name: "new.pdf" })
        const check = async () => {
            const shown = (await openAsSupplier(token)).papers.find((p) => p.id === paper.id)
            expect(shown.can_open).toBe(false)
            expect(Object.keys(shown.file).sort()).toEqual(["expiry_date", "name", "size", "uploaded_at"])
            expect(shown.file.name).toBe("new.pdf")
            expect(await ticket(token, "open", paper.id)).toEqual({ ok: false, reason: "bad_paper" })
        }
        await check()
        for (const status of ["submitted", "under_review", "returned", "submitted", "under_review", "for_approval", "approved", "expired"]) {
            await resetAccreditationLimiter()
            await svc().rpc("_accreditation_move", { p_id: id, p_to: status, p_actor: ids.superAdmin })
            await check()
        }
    })

    it("keeps the old file when a paper is re-sent", async () => {
        const { token, accreditation_id: id } = await invite()
        const paper = (await openAsSupplier(token)).papers.find((p) => p.label === "Mayor's Permit")
        await sendPaper(token, paper.id, { name: "old.pdf", expiry: "2027-12-31" })
        await sendPaper(token, paper.id, { name: "new.pdf" })
        const view = await openAsSupplier(token)
        expect(view.papers.find((p) => p.id === paper.id).file.name).toBe("new.pdf")
        const { data: files } = await (await staff()).from("accreditation_paper_files").select("file_name, replaced_at").eq("paper_id", paper.id).order("uploaded_at")
        expect(files.map((f) => [f.file_name, Boolean(f.replaced_at)])).toEqual([["old.pdf", true], ["new.pdf", false]])
        const { data: notes } = await (await staff()).from("accreditation_events").select("note").eq("accreditation_id", id).eq("action", "file").order("created_at")
        expect(notes.map((n) => n.note)).toEqual(["Mayor's Permit: file added", "Mayor's Permit: file replaced"])
    })

    it("refuses a record with no stored file, another application's folder, and another application's paper", async () => {
        const mine = await invite()
        const theirs = await invite({ company: "[policy-tier] Other Co" })
        const minePaper = (await openAsSupplier(mine.token)).papers[0]
        const theirPaper = (await openAsSupplier(theirs.token)).papers[0]
        const add = async (path, paperId = minePaper.id) =>
            (await anon().rpc("accreditation_supplier_add_file", { p_token: mine.token, p_paper_id: paperId, p_path: path, p_file_name: "x.pdf" })).data

        expect(await add(`${mine.accreditation_id}/${crypto.randomUUID()}.pdf`)).toEqual({ ok: false, reason: "bad_file" })
        const slot = await ticket(theirs.token, "upload", theirPaper.id)
        await putObject(slot.path)
        expect(await add(slot.path)).toEqual({ ok: false, reason: "bad_file" })
        expect(await add(slot.path, theirPaper.id)).toEqual({ ok: false, reason: "not_editable" })
        expect(await ticket(mine.token, "upload", theirPaper.id)).toEqual({ ok: false, reason: "not_editable" })
    })

    it("opens only its own files", async () => {
        const mine = await invite()
        const theirs = await invite({ company: "[policy-tier] Other Co" })
        // A group 1 paper: group 2 files open for no token at all.
        const theirPaper = (await openAsSupplier(theirs.token)).papers[0]
        expect(theirPaper.group_no).toBe(1)
        const path = await sendPaper(theirs.token, theirPaper.id)
        expect(await ticket(mine.token, "open", theirPaper.id)).toEqual({ ok: false, reason: "bad_paper" })
        expect(await ticket(theirs.token, "open", theirPaper.id)).toEqual({ ok: true, path })
        const direct = await anon().storage.from(BUCKET).createSignedUrl(path, 60)
        expect(direct.data?.signedUrl).toBeFalsy()
        const upload = await anon().storage.from(BUCKET).upload(`${mine.accreditation_id}/${crypto.randomUUID()}.pdf`, PDF, { contentType: "application/pdf" })
        expect(upload.error).not.toBeNull()
    })

    it("refuses a ticket for a wrong type or a file over 10 MB", async () => {
        const { token } = await invite()
        const paper = (await openAsSupplier(token)).papers[0]
        expect(await ticket(token, "upload", paper.id, { p_mime_type: "image/heic" })).toEqual({ ok: false, reason: "bad_file" })
        expect(await ticket(token, "upload", paper.id, { p_size_bytes: 10485761 })).toEqual({ ok: false, reason: "bad_file" })
    })

    it("submits only once every required paper is attached, then locks the application", async () => {
        const { token, accreditation_id: id } = await invite()
        const { papers } = await openAsSupplier(token)
        const submit = async () => (await anon().rpc("accreditation_supplier_submit", { p_token: token })).data
        const required = papers.filter((p) => p.required)
        for (const paper of required.slice(1)) await sendPaper(token, paper.id)
        await resetAccreditationLimiter()
        expect(await submit()).toEqual({ ok: false, reason: "missing", missing: [required[0].label] })
        await sendPaper(token, required[0].id)
        expect(await submit()).toEqual({ ok: true })

        const buyer = await staff()
        const { data: row } = await buyer.from("accreditations").select("status, submitted_at").eq("id", id).single()
        expect(row.status).toBe("submitted")
        expect(row.submitted_at).not.toBeNull()
        const { data: moves } = await buyer.from("accreditation_events").select("actor_kind, from_status, to_status").eq("accreditation_id", id).eq("action", "status")
        expect(moves).toEqual([{ actor_kind: "supplier", from_status: "draft", to_status: "submitted" }])

        expect(await submit()).toEqual({ ok: false, reason: "not_editable" })
        expect(await ticket(token, "upload", required[0].id)).toEqual({ ok: false, reason: "not_editable" })
        const save = await anon().rpc("accreditation_supplier_save", { p_token: token, p_details: { address: "Moved" } })
        expect(save.data).toEqual({ ok: false, reason: "not_editable" })
    })

    it("does not change a submitted application's papers when the settings list changes", async () => {
        const { token } = await invite()
        for (const paper of (await openAsSupplier(token)).papers.filter((p) => p.required)) await sendPaper(token, paper.id)
        await resetAccreditationLimiter()
        await anon().rpc("accreditation_supplier_submit", { p_token: token })
        const { data: type } = await svc().from("accreditation_document_types")
            .insert({ label: "[policy-tier] PCAB licence", group_no: 1, required_for: ["supplier"] }).select("id").single()
        try {
            const view = await openAsSupplier(token)
            expect(view.papers.map((p) => p.label)).not.toContain("[policy-tier] PCAB licence")
            const draft = await invite({ company: "[policy-tier] Later Co" })
            expect((await openAsSupplier(draft.token)).papers.map((p) => p.label)).toContain("[policy-tier] PCAB licence")
        } finally {
            await svc().from("accreditation_papers").delete().eq("doc_type_id", type.id)
            await svc().from("accreditation_document_types").delete().eq("id", type.id)
        }
    })
})

describe("who the purchaser is", () => {
    it("is named on the invite's history line", async () => {
        const { accreditation_id: id } = await invite()
        const { data } = await (await staff()).from("accreditation_events").select("actor_id, action, to_status").eq("accreditation_id", id)
        expect(data).toEqual([{ actor_id: ids[PURCHASER], action: "invited", to_status: "draft" }])
    })
})
