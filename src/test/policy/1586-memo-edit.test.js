/**
 * Edit a Memo: Small fix or New version, and audience changes (#1586, spec #1580): the database rules.
 *
 * HR and Super Admin only. A Small fix keeps every acknowledgement and records the earlier text. A New version
 * makes the next Version with its own "to sign" rows and notifications. Adding a department asks its people to
 * sign the current Version; removing one drops only unsigned rows. Nothing deletes a Memo or a Version.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { CAST_KEYS, ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"

const svc = () => serviceClient()
const posted = []

const post = async (over = {}) => {
    const { data, error } = await (await clientFor("hr")).rpc("post_memo", {
        p_subject: `${MARKER} subject`,
        p_body: `${MARKER} body`,
        p_audience_all: false,
        p_departments: ["SALES"],
        p_pinned_hours: 24,
        ...over,
    })
    expect(error).toBeNull()
    posted.push(data)
    return data
}
const small = async (who, memo, over = {}) =>
    (await clientFor(who)).rpc("edit_memo_small", { p_memo_id: memo, p_subject: `${MARKER} fixed`, p_body: `${MARKER} fixed body`, ...over })
const fresh = async (who, memo, over = {}) =>
    (await clientFor(who)).rpc("post_memo_version", { p_memo_id: memo, p_subject: `${MARKER} v2`, p_body: `${MARKER} v2 body`, ...over })
const audience = async (who, memo, all, depts) =>
    (await clientFor(who)).rpc("set_memo_audience", { p_memo_id: memo, p_audience_all: all, p_departments: depts })
const acks = async (memo) => (await svc().from("memo_acknowledgements").select("*").eq("memo_id", memo)).data ?? []
const memoRow = async (memo) => (await svc().from("memos").select("*").eq("id", memo).single()).data
const versions = async (memo) => (await svc().from("memo_versions").select("*").eq("memo_id", memo).order("version")).data ?? []
const ackOf = async (memo, who, version) => {
    const v = (await versions(memo)).find((x) => x.version === version)
    return (await svc().from("memo_acknowledgements").select("*").eq("version_id", v.id).eq("employee_id", ids[who]).maybeSingle()).data
}

beforeAll(async () => {
    await ensureCastLoaded()
})

afterAll(async () => {
    await svc().from("employees").update({ signature_path: null }).in("id", CAST_KEYS.map((k) => ids[k]))
    // Signed rows can never be deleted, so these Memos stay in the throwaway local stack.
    if (posted.length) await svc().from("notifications").delete().in("reference_id", posted)
})

describe("who may edit", () => {
    it("refuses everyone but HR and Super Admin, for all three functions", async () => {
        const memo = await post()
        for (const who of ["ordinary", "dealOwner", "outsider"]) {
            expect((await small(who, memo)).error?.code, `${who} small`).toBe("42501")
            expect((await fresh(who, memo)).error?.code, `${who} new`).toBe("42501")
            expect((await audience(who, memo, true, [])).error?.code, `${who} audience`).toBe("42501")
        }
        expect((await small("superAdmin", memo)).error).toBeNull()
        expect((await small("hr", memo)).error).toBeNull()
    })

    it("has no way to delete a Memo or a Version", async () => {
        const memo = await post()
        for (const who of ["hr", "superAdmin"]) {
            const client = await clientFor(who)
            expect((await client.from("memos").delete().eq("id", memo).select()).data ?? []).toHaveLength(0)
            expect((await client.from("memo_versions").delete().eq("memo_id", memo).select()).data ?? []).toHaveLength(0)
        }
        expect(await memoRow(memo)).toBeTruthy()
        expect(await versions(memo)).toHaveLength(1)
    })
})

describe("Small fix", () => {
    it("changes the current Version in place, keeps acknowledgements and records the earlier text", async () => {
        await svc().from("employees").update({ signature_path: "sig/e1.png" }).eq("id", ids.ordinary)
        const memo = await post()
        expect((await (await clientFor("ordinary")).rpc("sign_memo", { p_memo_id: memo })).error).toBeNull()
        const before = (await acks(memo)).length

        expect((await small("hr", memo)).error).toBeNull()

        const [v1] = await versions(memo)
        expect(v1.subject).toBe(`${MARKER} fixed`)
        expect(await versions(memo)).toHaveLength(1)
        expect((await acks(memo)).length).toBe(before)
        expect((await ackOf(memo, "ordinary", 1)).signed_at).not.toBeNull()
        expect((await memoRow(memo)).edited_at).not.toBeNull()

        const edits = (await svc().from("memo_version_edits").select("*").eq("memo_id", memo)).data
        expect(edits).toHaveLength(1)
        expect(edits[0]).toMatchObject({ old_subject: `${MARKER} subject`, old_body: `${MARKER} body`, edited_by: ids.hr })

        // Only HR and Super Admin read the edit record.
        expect(((await (await clientFor("ordinary")).from("memo_version_edits").select("*").eq("memo_id", memo)).data ?? [])).toHaveLength(0)
        expect(((await (await clientFor("hr")).from("memo_version_edits").select("*").eq("memo_id", memo)).data ?? [])).toHaveLength(1)
    })

    it("moves the pin only when the hours change", async () => {
        const memo = await post()
        const first = await memoRow(memo)
        await small("hr", memo)
        expect((await memoRow(memo)).pinned_until).toBe(first.pinned_until)
        await small("hr", memo, { p_pinned_hours: 48 })
        const after = await memoRow(memo)
        expect(after.pinned_hours).toBe(48)
        expect(new Date(after.pinned_until).getTime() - new Date(first.pinned_until).getTime()).toBe(24 * 3600 * 1000)
        expect((await small("hr", memo, { p_pinned_hours: 721 })).error?.code).toBe("22023")
    })
})

describe("New version", () => {
    it("makes Version 2 with new rows for the audience now, pins again, notifies, and leaves old signatures", async () => {
        await svc().from("employees").update({ signature_path: "sig/e2.png" }).eq("id", ids.ordinary)
        const memo = await post()
        await (await clientFor("ordinary")).rpc("sign_memo", { p_memo_id: memo })
        const old = await memoRow(memo)

        expect((await fresh("hr", memo, { p_pinned_hours: 72 })).data).toBe(2)

        const row = await memoRow(memo)
        expect(row.current_version).toBe(2)
        expect(row.pinned_hours).toBe(72)
        expect(new Date(row.pinned_until).getTime()).toBeGreaterThan(new Date(old.pinned_until).getTime())
        expect(await versions(memo)).toHaveLength(2)

        const v2 = await ackOf(memo, "ordinary", 2)
        expect(v2.signed_at).toBeNull()
        expect((await ackOf(memo, "ordinary", 1)).signed_at).not.toBeNull()
        expect(await ackOf(memo, "hr", 2)).toBeNull() // never the poster

        const notes = (await svc().from("notifications").select("*").eq("reference_id", memo).eq("recipient_id", ids.ordinary).eq("type", "MEMO_POSTED")).data
        expect(notes).toHaveLength(2) // Version 1 and Version 2

        // Signing now signs Version 2.
        expect((await (await clientFor("ordinary")).rpc("sign_memo", { p_memo_id: memo })).error).toBeNull()
        expect((await ackOf(memo, "ordinary", 2)).signed_at).not.toBeNull()
    })
})

describe("audience changes", () => {
    it("adding a department asks its people to sign and notifies them", async () => {
        const memo = await post({ p_departments: ["SALES"] })
        const before = new Set((await acks(memo)).map((a) => a.employee_id))
        expect((await audience("hr", memo, false, ["SALES", " accounting "])).error).toBeNull()
        const after = await acks(memo)
        expect(after.length).toBeGreaterThanOrEqual(before.size)
        const added = after.filter((a) => !before.has(a.employee_id))
        for (const a of added) {
            expect(a.signed_at).toBeNull()
            const n = (await svc().from("notifications").select("id").eq("reference_id", memo).eq("recipient_id", a.employee_id).eq("type", "MEMO_POSTED")).data
            expect(n).toHaveLength(1)
        }
        expect((await memoRow(memo)).audience_departments).toContain("accounting")
    })

    it("removing a department drops only unsigned rows", async () => {
        await svc().from("employees").update({ signature_path: "sig/e3.png" }).eq("id", ids.ordinary)
        const memo = await post({ p_audience_all: true, p_departments: [] })
        await (await clientFor("ordinary")).rpc("sign_memo", { p_memo_id: memo })
        expect((await audience("hr", memo, false, ["Nowhere At All"])).error).toBeNull()
        const left = await acks(memo)
        expect(left.every((a) => a.signed_at !== null)).toBe(true)
        expect(left.some((a) => a.employee_id === ids.ordinary)).toBe(true)
    })

    it("refuses an empty audience", async () => {
        const memo = await post()
        expect((await audience("hr", memo, false, [])).error?.code).toBe("22023")
    })
})
