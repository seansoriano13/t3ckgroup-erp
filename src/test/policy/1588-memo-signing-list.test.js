/**
 * HR signing list and "Remind all" for Memos (#1588, spec #1580): the database rules.
 *
 * Only HR and Super Admin read who has signed. remind_memo() notifies only the people who have not signed the
 * current Version (never a signed person, the poster or a deleted employee), only for HR and Super Admin, and
 * records when it was used and by whom.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { CAST_KEYS, ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"

const svc = () => serviceClient()
const CAST_IDS = () => CAST_KEYS.map((k) => ids[k])
const posted = []

const post = async () => {
    const { data, error } = await (await clientFor("hr")).rpc("post_memo", {
        p_subject: `${MARKER} subject`,
        p_body: `${MARKER} body`,
        p_audience_all: false,
        p_departments: ["SALES"],
        p_pinned_hours: 24,
    })
    expect(error).toBeNull()
    posted.push(data)
    return data
}
const remind = async (who, memoId) => (await clientFor(who)).rpc("remind_memo", { p_memo_id: memoId })
const remindersFor = async (memoId) =>
    (await svc().from("notifications").select("recipient_id").eq("type", "MEMO_REMINDER").eq("reference_id", memoId)).data.map((n) => n.recipient_id)

beforeAll(async () => {
    await ensureCastLoaded()
})

afterAll(async () => {
    await svc().from("employees").update({ signature_path: null }).in("id", CAST_IDS())
    if (posted.length) await svc().from("notifications").delete().in("reference_id", posted)
})

describe("who reads the signing list", () => {
    it("lets HR and Super Admin read every row and refuses everyone else", async () => {
        const memo = await post()
        const { data: rows } = await svc().from("memo_acknowledgements").select("employee_id").eq("memo_id", memo)
        expect(rows.length).toBeGreaterThan(1)
        for (const who of ["hr", "superAdmin"]) {
            const { data } = await (await clientFor(who)).from("memo_acknowledgements").select("id").eq("memo_id", memo)
            expect(data, who).toHaveLength(rows.length)
        }
        const { data: own } = await (await clientFor("ordinary")).from("memo_acknowledgements").select("employee_id").eq("memo_id", memo)
        expect(own.every((r) => r.employee_id === ids.ordinary)).toBe(true)
        expect(own.length).toBeLessThanOrEqual(1)
    })
})

describe("Remind all", () => {
    it("notifies only people who have not signed, and records when and by whom", async () => {
        await svc().from("employees").update({ signature_path: "sig/remind.png" }).eq("id", ids.ordinary)
        const memo = await post()
        expect((await (await clientFor("ordinary")).rpc("sign_memo", { p_memo_id: memo })).error).toBeNull()

        const { data, error } = await remind("hr", memo)
        expect(error).toBeNull()

        const { data: unsigned } = await svc().from("memo_acknowledgements").select("employee_id").eq("memo_id", memo).is("signed_at", null)
        const got = await remindersFor(memo)
        expect(data.sent).toBe(unsigned.length)
        expect([...got].sort()).toEqual(unsigned.map((r) => r.employee_id).sort())
        expect(got).not.toContain(ids.ordinary)
        expect(got).not.toContain(ids.hr)

        const { data: row } = await svc().from("memos").select("last_reminded_at, last_reminded_by").eq("id", memo).single()
        expect(row.last_reminded_by).toBe(ids.hr)
        expect(row.last_reminded_at).not.toBeNull()
    })

    it("skips an employee deleted after posting", async () => {
        const memo = await post()
        await svc().from("employees").update({ is_deleted: true }).eq("id", ids.support)
        try {
            expect((await remind("superAdmin", memo)).error).toBeNull()
            expect(await remindersFor(memo)).not.toContain(ids.support)
        } finally {
            await svc().from("employees").update({ is_deleted: false }).eq("id", ids.support)
        }
    })

    it("refuses anyone who is not HR or Super Admin", async () => {
        const memo = await post()
        for (const who of ["ordinary", "dealOwner", "outsider"]) {
            const { error } = await remind(who, memo)
            expect(error, who).not.toBeNull()
        }
        expect(await remindersFor(memo)).toHaveLength(0)
    })
})

describe("default pinned hours", () => {
    it("can be changed by HR and Super Admin but not by others", async () => {
        const before = (await svc().from("memo_settings").select("default_pinned_hours").eq("id", 1).single()).data.default_pinned_hours
        try {
            const hr = await (await clientFor("hr")).from("memo_settings").update({ default_pinned_hours: 48 }).eq("id", 1).select()
            expect(hr.data).toHaveLength(1)
            const other = await (await clientFor("ordinary")).from("memo_settings").update({ default_pinned_hours: 99 }).eq("id", 1).select()
            expect(other.data ?? []).toHaveLength(0)
            const bad = await (await clientFor("hr")).from("memo_settings").update({ default_pinned_hours: 721 }).eq("id", 1)
            expect(bad.error).not.toBeNull()
        } finally {
            await svc().from("memo_settings").update({ default_pinned_hours: before }).eq("id", 1)
        }
    })
})
