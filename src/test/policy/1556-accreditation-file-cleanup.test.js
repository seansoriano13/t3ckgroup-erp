/**
 * Supplier Accreditation, deleting old files (#1556): which files the database says are due, that only
 * the cleanup job may ask or record, and what stays afterwards.
 * 20270120180000_1556_accreditation_file_cleanup.sql
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest"
import { clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { purgeEngine } from "./support/approvalContract.js"
import { PURCHASER, setPurchaser, invite, openAsSupplier, purgeAccreditations } from "./support/accreditation.js"

const svc = () => serviceClient()
const DAY = 86400000
const ago = (days) => new Date(Date.now() - days * DAY).toISOString()
const must = ({ data, error }) => {
    if (error) throw new Error(error.message)
    return data
}

/** An application with two of its papers. Rows are seeded directly; no stored object is needed. */
async function application() {
    const invited = await invite()
    const { papers } = await openAsSupplier(invited.token)
    return { id: invited.accreditation_id, inviteId: invited.invite_id, papers }
}

async function file(app, paperIndex, { replacedDaysAgo = null } = {}) {
    const path = `${app.id}/${crypto.randomUUID()}.pdf`
    const row = must(await svc().from("accreditation_paper_files").insert({
        paper_id: app.papers[paperIndex].id,
        path,
        file_name: "secret-name.pdf",
        mime_type: "application/pdf",
        size_bytes: 6,
        replaced_at: replacedDaysAgo === null ? null : ago(replacedDaysAgo),
    }).select("id, path").single())
    return row
}

/** Puts the application in `status`, with the history line saying when it got there. */
async function reached(app, status, daysAgo) {
    must(await svc().from("accreditations").update({ status }).eq("id", app.id))
    must(await svc().from("accreditation_events").insert({
        accreditation_id: app.id, actor_kind: "system", action: "status", to_status: status, created_at: ago(daysAgo),
    }))
}

const due = async () => must(await svc().rpc("accreditation_cleanup_due", { p_limit: 500 })).map((r) => r.file_id)
const isDue = async (id) => must(await svc().rpc("accreditation_cleanup_is_due", { p_file_id: id }))
/** Which of these files the database lists, checked both ways it is asked. */
async function dueAmong(...files) {
    const listed = await due()
    const out = []
    for (const f of files) {
        const both = await isDue(f.id)
        expect(listed.includes(f.id)).toBe(both)
        out.push(both)
    }
    return out
}

beforeAll(async () => {
    await ensureCastLoaded()
    await setPurchaser(true)
})
afterEach(async () => {
    await purgeEngine("accreditation")
    await purgeAccreditations()
})
afterAll(async () => {
    await setPurchaser(false)
})

describe("a replaced file", () => {
    it("is due 30 days after the approval that came with its replacement, and the current one never is", async () => {
        const app = await application()
        const old = await file(app, 0, { replacedDaysAgo: 100 })
        const current = await file(app, 0)
        await reached(app, "approved", 31)
        expect(await dueAmong(old, current)).toEqual([true, false])
    })

    it("is not due before 30 days, however long ago it was replaced", async () => {
        const app = await application()
        const old = await file(app, 0, { replacedDaysAgo: 200 })
        await file(app, 0)
        await reached(app, "approved", 29)
        expect(await dueAmong(old)).toEqual([false])
    })

    it("is not due while the replacement only has the reviewer's OK", async () => {
        const app = await application()
        const old = await file(app, 0, { replacedDaysAgo: 100 })
        const current = await file(app, 0)
        must(await svc().from("accreditation_paper_files").update({ verdict: "ok", verdict_at: ago(90) }).eq("id", current.id))
        await reached(app, "for_approval", 90)
        expect(await dueAmong(old)).toEqual([false])
    })

    it("ignores an approval from before the replacement, through renewal", async () => {
        const app = await application()
        await reached(app, "approved", 400)
        const old = await file(app, 0, { replacedDaysAgo: 50 })
        await file(app, 0)
        await reached(app, "expired", 60)
        await reached(app, "under_review", 50)
        expect(await dueAmong(old)).toEqual([false])
    })
})

describe("a Rejected application", () => {
    it("has every file due one year after the rejection", async () => {
        const app = await application()
        const old = await file(app, 0, { replacedDaysAgo: 400 })
        const current = await file(app, 0)
        const other = await file(app, 1)
        await reached(app, "rejected", 367)
        expect(await dueAmong(old, current, other)).toEqual([true, true, true])
    })

    it("keeps its files before the year is up", async () => {
        const app = await application()
        const current = await file(app, 0)
        await reached(app, "rejected", 364)
        expect(await dueAmong(current)).toEqual([false])
    })
})

describe("files that are kept", () => {
    it.each(["draft", "submitted", "under_review", "returned", "for_approval", "approved", "expired"])(
        "never lists a current file of an application that is %s",
        async (status) => {
            const app = await application()
            const current = await file(app, 0)
            await reached(app, status, 1000)
            expect(await dueAmong(current)).toEqual([false])
        },
    )

    it("leaves a cancelled invite's files alone", async () => {
        const app = await application()
        const old = await file(app, 0, { replacedDaysAgo: 500 })
        const current = await file(app, 0)
        await reached(app, "approved", 300)
        must(await svc().from("accreditation_invites").update({ cancelled_at: ago(1) }).eq("id", app.inviteId))
        expect(await dueAmong(old, current)).toEqual([false, false])
    })

    it("still deletes a Rejected application's files after a year when the invite was cancelled later", async () => {
        const app = await application()
        const current = await file(app, 0)
        await reached(app, "rejected", 400)
        must(await svc().from("accreditation_invites").update({ cancelled_at: ago(1) }).eq("id", app.inviteId))
        expect(await dueAmong(current)).toEqual([true])
    })

    it("lists no more than the limit asked for", async () => {
        const app = await application()
        await file(app, 0)
        await file(app, 1)
        await reached(app, "rejected", 400)
        expect(must(await svc().rpc("accreditation_cleanup_due", { p_limit: 1 }))).toHaveLength(1)
    })
})

describe("recording a removal", () => {
    it("keeps the row, stops listing it and writes one history line without the file name", async () => {
        const app = await application()
        const old = await file(app, 0, { replacedDaysAgo: 100 })
        const current = await file(app, 1)
        await reached(app, "approved", 40)
        expect(must(await svc().rpc("accreditation_cleanup_removed", { p_file_id: old.id }))).toBe(true)
        expect(must(await svc().rpc("accreditation_cleanup_removed", { p_file_id: old.id }))).toBe(false)

        const row = must(await svc().from("accreditation_paper_files").select("removed_at, path").eq("id", old.id).single())
        expect(row.removed_at).not.toBeNull()
        expect(await dueAmong(old, current)).toEqual([false, false])

        const lines = must(await (await clientFor(PURCHASER)).from("accreditation_events")
            .select("actor_kind, note, created_at").eq("accreditation_id", app.id).eq("action", "file"))
        expect(lines).toHaveLength(1)
        expect(lines[0]).toMatchObject({ actor_kind: "system", note: `${app.papers[0].label}: old file removed` })
    })
})

describe("who may run the cleanup", () => {
    it.each([
        ["accreditation_cleanup_due", { p_limit: 10 }],
        ["accreditation_cleanup_is_due", { p_file_id: "00000000-0000-0000-0000-000000000000" }],
        ["accreditation_cleanup_removed", { p_file_id: "00000000-0000-0000-0000-000000000000" }],
        ["_accreditation_files_due", {}],
    ])("refuses %s to a visitor and to every signed-in person", async (name, args) => {
        for (const client of [anonymousClient(), await clientFor(PURCHASER), await clientFor("superAdmin")]) {
            const { error } = await client.rpc(name, args)
            expect(error).not.toBeNull()
        }
    })
})
