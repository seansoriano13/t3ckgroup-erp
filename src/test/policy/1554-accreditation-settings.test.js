/**
 * Supplier Accreditation settings (#1554): who may edit the paper list and group access, that the
 * database follows a change of access, that CRIF stays staff-only, that a submitted application keeps
 * the papers it was asked for, and the history lines.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest"
import { clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import {
    BUCKET, PURCHASER, setPurchaser, resetAccreditationLimiter, invite, openAsSupplier, sendPaper, purgeAccreditations,
} from "./support/accreditation.js"

const svc = () => serviceClient()
const TYPES = "accreditation_document_types"
const ACCESS = "accreditation_group_access"
const PREFIX = "[policy-tier]"
let seededTypes, seededAccess

const typeByKey = async (key) => (await svc().from(TYPES).select("*").eq("key", key).single()).data
const updateType = async (who, id, changes) => (await clientFor(who)).from(TYPES).update(changes).eq("id", id).select()
const addType = async (who, row) =>
    (await clientFor(who)).from(TYPES)
        .insert({ label: `${PREFIX} Contractor licence`, group_no: 1, asked_of: ["construction_supplier"], required_for: ["construction_supplier"], ...row })
        .select()
const setAccess = async (who, group_no, role, changes) =>
    (await clientFor(who)).from(ACCESS).update(changes).eq("group_no", group_no).eq("role", role).select()
const historyLines = async (entity) => {
    const { data } = await (await clientFor("superAdmin")).from("system_audit_logs")
        .select("content").eq("entity_id", entity).order("created_at")
    return data.map((r) => r.content)
}
const snapshot = async (id) =>
    (await svc().from("accreditation_papers").select("doc_type_id, label, group_no, required").eq("accreditation_id", id).order("doc_type_id")).data

beforeAll(async () => {
    await ensureCastLoaded()
    await setPurchaser(true)
    seededTypes = (await svc().from(TYPES).select("*")).data
    seededAccess = (await svc().from(ACCESS).select("*")).data
})
beforeEach(resetAccreditationLimiter)
afterAll(async () => {
    await purgeAccreditations()
    for (const row of seededTypes) await svc().from(TYPES).update(row).eq("id", row.id)
    await svc().from(TYPES).delete().like("label", `${PREFIX}%`)
    for (const row of seededAccess) await svc().from(ACCESS).update(row).eq("group_no", row.group_no).eq("role", row.role)
    await svc().from("system_audit_logs").delete().in("entity_id", [TYPES, ACCESS])
    await setPurchaser(false)
})

describe("who edits the paper list", () => {
    it.each([PURCHASER, "superAdmin"])("%s adds, renames and retires, with a history line", async (who) => {
        const added = await addType(who, { label: `${PREFIX} Licence ${who}` })
        expect(added.error).toBeNull()
        const id = added.data[0].id
        expect((await updateType(who, id, { label: `${PREFIX} Permit ${who}` })).data).toHaveLength(1)
        expect((await updateType(who, id, { active: false })).data).toHaveLength(1)

        const lines = await historyLines(TYPES)
        expect(lines).toEqual(expect.arrayContaining([
            expect.stringContaining(`Added Accreditation Document "${PREFIX} Licence ${who}"`),
            `Accreditation Document "${PREFIX} Permit ${who}": renamed from "${PREFIX} Licence ${who}"`,
            `Accreditation Document "${PREFIX} Permit ${who}": retired`,
        ]))
    })

    it.each(["finance", "ordinary", "hr"])("%s cannot add or change one", async (who) => {
        const permit = await typeByKey("mayors_permit")
        expect((await addType(who, {})).error).not.toBeNull()
        expect((await updateType(who, permit.id, { active: false })).data ?? []).toHaveLength(0)
        expect((await typeByKey("mayors_permit")).active).toBe(true)
    })

    it("lets nobody delete a paper", async () => {
        const permit = await typeByKey("mayors_permit")
        await (await clientFor("superAdmin")).from(TYPES).delete().eq("id", permit.id)
        expect(await typeByKey("mayors_permit")).toBeTruthy()
    })

    it("keeps the CRIF check staff-only, whoever asks", async () => {
        const crif = await typeByKey("crif_check")
        for (const who of [PURCHASER, "superAdmin"]) {
            expect((await updateType(who, crif.id, { staff_only: false })).error).not.toBeNull()
            expect((await updateType(who, crif.id, { has_result: false })).error).not.toBeNull()
            expect((await updateType(who, crif.id, { required_for: ["supplier"] })).error).not.toBeNull()
        }
        expect((await addType("superAdmin", { label: `${PREFIX} Secret`, staff_only: true, required_for: [] })).error).not.toBeNull()
        const app = await invite()
        const { papers } = await openAsSupplier(app.token)
        expect(papers.map((p) => p.label)).not.toContain(crif.label)
    })
})

describe("moving a paper into or out of Tax & Financial", () => {
    const groupOf = async (id) => (await svc().from(TYPES).select("group_no").eq("id", id).single()).data.group_no

    it("is refused for Purchasing, both ways, and allowed for a Super Admin", async () => {
        const bank = await typeByKey("bank_certificate")
        const permit = await typeByKey("mayors_permit")
        expect((await updateType(PURCHASER, bank.id, { group_no: 1 })).error).not.toBeNull()
        expect((await updateType(PURCHASER, permit.id, { group_no: 2 })).error).not.toBeNull()
        expect([await groupOf(bank.id), await groupOf(permit.id)]).toEqual([2, 1])

        expect((await updateType("superAdmin", permit.id, { group_no: 2 })).data).toHaveLength(1)
        expect((await updateType("superAdmin", permit.id, { group_no: 1 })).data).toHaveLength(1)
    })

    it("leaves Purchasing every other edit, adding a Tax & Financial paper and moving between 1 and 3 included", async () => {
        const added = await addType(PURCHASER, { label: `${PREFIX} Tax clearance`, group_no: 2 })
        expect(added.error).toBeNull()
        const bank = await typeByKey("bank_certificate")
        expect((await updateType(PURCHASER, bank.id, { expires: true })).data).toHaveLength(1)
        await updateType(PURCHASER, bank.id, { expires: false })
        const permit = await typeByKey("mayors_permit")
        expect((await updateType(PURCHASER, permit.id, { group_no: 3 })).data).toHaveLength(1)
        await updateType(PURCHASER, permit.id, { group_no: 1 })
    })
})

describe("drafts follow the list; submitted applications do not", () => {
    it("keeps a submitted application's papers through rename, retire, mark and add", async () => {
        const submitted = await invite()
        const draft = await invite({ company: `${PREFIX} Draft Co` })
        await openAsSupplier(submitted.token)
        await openAsSupplier(draft.token)
        const moved = await svc().rpc("_accreditation_move", { p_id: submitted.accreditation_id, p_to: "submitted", p_actor: null })
        expect(moved.error).toBeNull()
        const before = await snapshot(submitted.accreditation_id)

        const permit = await typeByKey("mayors_permit")
        const profile = await typeByKey("company_profile")
        const clients = await typeByKey("major_clients")
        await updateType(PURCHASER, permit.id, { label: `${PREFIX} Business permit` })
        await updateType(PURCHASER, profile.id, { active: false })
        await updateType(PURCHASER, clients.id, { required_for: ["supplier"] })
        const extra = (await addType(PURCHASER, { label: `${PREFIX} Extra`, asked_of: ["supplier"], required_for: ["supplier"] })).data[0]

        await openAsSupplier(submitted.token)
        expect(await snapshot(submitted.accreditation_id)).toEqual(before)

        await openAsSupplier(draft.token)
        const now = await snapshot(draft.accreditation_id)
        const of = (id) => now.find((p) => p.doc_type_id === id)
        expect(of(permit.id).label).toBe(`${PREFIX} Business permit`)
        expect(of(profile.id)).toBeUndefined()
        expect(of(clients.id).required).toBe(true)
        expect(of(extra.id).required).toBe(true)
    })

    it("asks each applicant kind for its own papers", async () => {
        const extra = (await addType(PURCHASER, { label: `${PREFIX} Construction only` })).data[0]
        for (const [kind, asked] of [["supplier", false], ["construction_supplier", true]]) {
            const app = await invite({ kind })
            const { papers } = await openAsSupplier(app.token)
            expect(papers.some((p) => p.label === extra.label)).toBe(asked)
        }
    })

    it("keeps the group of a draft paper that already has a file", async () => {
        const app = await invite()
        const { papers } = await openAsSupplier(app.token)
        const bank = await typeByKey("bank_certificate")
        const path = await sendPaper(app.token, papers.find((p) => p.label === bank.label).id)

        expect((await updateType("superAdmin", bank.id, { group_no: 1 })).data).toHaveLength(1)
        await openAsSupplier(app.token)

        expect((await snapshot(app.accreditation_id)).find((p) => p.doc_type_id === bank.id).group_no).toBe(2)
        const signed = await (await clientFor(PURCHASER)).storage.from(BUCKET).createSignedUrl(path, 60)
        expect(signed.error).not.toBeNull()
    })
})

describe("group access", () => {
    it.each([PURCHASER, "finance", "ordinary"])("%s cannot change it", async (who) => {
        expect((await setAccess(who, 2, "purchasing", { can_open: true })).data ?? []).toHaveLength(0)
        const { data } = await svc().from(ACCESS).select("can_open").eq("group_no", 2).eq("role", "purchasing").single()
        expect(data.can_open).toBe(false)
    })

    it("cannot make a role review a group it does not open", async () => {
        expect((await setAccess("superAdmin", 2, "purchasing", { can_review: true })).error).not.toBeNull()
    })

    it("is followed by the database, files included, and keeps the Super Admin in", async () => {
        const app = await invite()
        const { papers } = await openAsSupplier(app.token)
        const path = await sendPaper(app.token, papers.find((p) => p.group_no === 2).id)
        const opens = async (who) =>
            !(await (await clientFor(who)).storage.from(BUCKET).createSignedUrl(path, 60)).error
        expect([await opens(PURCHASER), await opens("finance")]).toEqual([false, true])

        expect((await setAccess("superAdmin", 2, "purchasing", { can_open: true })).data).toHaveLength(1)
        await setAccess("superAdmin", 2, "finance", { can_open: false, can_review: false })

        expect([await opens(PURCHASER), await opens("finance"), await opens("superAdmin")]).toEqual([true, false, true])
        expect(await historyLines(ACCESS)).toEqual(expect.arrayContaining([
            "Accreditation access, Tax & Financial Documents: Purchasing can now open it",
            "Accreditation access, Tax & Financial Documents: Finance can no longer open it and no longer reviews it",
        ]))
    })
})
