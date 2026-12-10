/**
 * Post a Memo and read it (#1581, spec #1580): the database rules.
 *
 * `hr` and `superAdmin` post. Everyone else is refused, and the tables take no direct writes.
 * post_memo() numbers the Memo per Manila year, makes Version 1, lists who must sign (active
 * employees in the audience, never the poster) and sends the new-Memo notification.
 * Reading: HR and Super Admin read all; anyone else reads a Memo they were asked to sign or whose
 * audience covers them now.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { CAST_KEYS, ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"
import { RLS_VIOLATION, tryInsert } from "./support/access.js"

const svc = () => serviceClient()
const posted = []
const CAST_IDS = () => CAST_KEYS.map((k) => ids[k])

const manilaYear = () => Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric" }).format(new Date()))

const post = async (who, over = {}) => {
    const client = await clientFor(who)
    const result = await client.rpc("post_memo", {
        p_subject: `${MARKER} subject`,
        p_body: `${MARKER} body`,
        p_audience_all: false,
        p_departments: ["SALES"],
        p_pinned_hours: 24,
        ...over,
    })
    if (result.data) posted.push(result.data)
    return result
}

const memoRow = async (id) => (await svc().from("memos").select("*").eq("id", id).single()).data
const ackRows = async (memoId) => (await svc().from("memo_acknowledgements").select("*").eq("memo_id", memoId)).data
const ackedIds = async (memoId) => (await ackRows(memoId)).map((a) => a.employee_id).filter((id) => CAST_IDS().includes(id)).sort()
const sortedIds = (...keys) => keys.map((k) => ids[k]).sort()

afterAll(async () => {
    if (posted.length === 0) return
    await svc().from("notifications").delete().in("reference_id", posted)
    await svc().from("memo_acknowledgements").delete().in("memo_id", posted)
    await svc().from("memo_versions").delete().in("memo_id", posted)
    await svc().from("memos").delete().in("id", posted)
})

beforeAll(async () => {
    await ensureCastLoaded()
})

describe("who can post", () => {
    it("lets HR post", async () => {
        const { data, error } = await post("hr")
        expect(error).toBeNull()
        expect(data).toBeTruthy()
    })

    it("lets a Super Admin post", async () => {
        const { error } = await post("superAdmin")
        expect(error).toBeNull()
    })

    it.each(["ordinary", "head", "leaveManager", "finance", "deleted"])("refuses %s", async (who) => {
        const { data, error } = await post(who)
        expect(data).toBeNull()
        expect(error.code).toBe(RLS_VIOLATION)
    })

    it("takes no direct insert into memos, versions or acknowledgements, even from HR", async () => {
        const hr = await clientFor("hr")
        for (const [table, row] of [
            ["memos", { number: "HR-X-1", audience_all: true, pinned_hours: 24, pinned_until: new Date().toISOString(), posted_by: ids.hr }],
            ["memo_versions", { memo_id: posted[0], version: 9, subject: "x", body: "x", created_by: ids.hr }],
            ["memo_acknowledgements", { memo_id: posted[0], version_id: posted[0], employee_id: ids.ordinary }],
        ]) {
            const result = await tryInsert(hr, table, row)
            expect(result.ok, table).toBe(false)
        }
    })

    it("refuses bad input: no subject, no text, no audience, hours out of range", async () => {
        expect((await post("hr", { p_subject: "  " })).error).not.toBeNull()
        expect((await post("hr", { p_body: "" })).error).not.toBeNull()
        expect((await post("hr", { p_departments: [], p_audience_all: false })).error).not.toBeNull()
        expect((await post("hr", { p_pinned_hours: 0 })).error).not.toBeNull()
        expect((await post("hr", { p_pinned_hours: 721 })).error).not.toBeNull()
    })
})

describe("numbering", () => {
    it("counts up per Manila year with no gaps and never reuses a number", async () => {
        const a = await memoRow((await post("hr")).data)
        const b = await memoRow((await post("hr")).data)
        const prefix = `HR-${manilaYear()}-`
        const count = (m) => Number(m.number.slice(prefix.length))
        expect(a.number).toMatch(new RegExp(`^${prefix}\\d{3,}$`))
        expect(count(b)).toBe(count(a) + 1)

        // Even with the newest Memo gone, the next one does not take its number.
        await svc().from("memo_acknowledgements").delete().eq("memo_id", b.id)
        await svc().from("memo_versions").delete().eq("memo_id", b.id)
        await svc().from("memos").delete().eq("id", b.id)
        const c = await memoRow((await post("hr")).data)
        expect(count(c)).toBe(count(b) + 1)
    })
})

describe("what posting creates", () => {
    it("makes Version 1 with the subject, text and PDF, and pins until posted time plus the hours", async () => {
        const id = (await post("hr", { p_pinned_hours: 48, p_pdf_url: "https://example.test/a.pdf", p_pdf_name: "a.pdf" })).data
        const memo = await memoRow(id)
        const { data: versions } = await svc().from("memo_versions").select("*").eq("memo_id", id)
        expect(memo.current_version).toBe(1)
        expect(memo.posted_by).toBe(ids.hr)
        expect(memo.pinned_hours).toBe(48)
        expect(new Date(memo.pinned_until).getTime() - new Date(memo.posted_at).getTime()).toBe(48 * 3600_000)
        expect(versions).toHaveLength(1)
        expect(versions[0]).toMatchObject({ version: 1, pdf_url: "https://example.test/a.pdf", pdf_name: "a.pdf" })
    })

    it("fills the pinned hours from the Memo settings record when none is given", async () => {
        const { data: settings } = await svc().from("memo_settings").select("*")
        expect(settings).toHaveLength(1)
        expect(settings[0].default_pinned_hours).toBeGreaterThanOrEqual(1)
        const id = (await post("hr", { p_pinned_hours: null })).data
        expect((await memoRow(id)).pinned_hours).toBe(settings[0].default_pinned_hours)
    })

    it("lists to-sign rows only for the department, never the poster and never a deleted employee", async () => {
        const id = (await post("superAdmin", { p_departments: ["SALES"] })).data
        const rows = await ackRows(id)
        expect(rows.every((r) => r.signed_at === null && r.signature_path === null)).toBe(true)
        const mine = await ackedIds(id)
        // SALES: ordinary, dealOwner, support, closingSales, head, subHead. Not the deleted one in SALES.
        expect(mine).toEqual(sortedIds("ordinary", "dealOwner", "support", "closingSales", "head", "subHead"))
        expect(mine).not.toContain(ids.deleted)
        expect(mine).not.toContain(ids.superAdmin)
    })

    it("leaves the poster out when the poster is in the audience", async () => {
        await svc().from("employees").update({ department: "SALES" }).eq("id", ids.hr)
        try {
            const id = (await post("hr", { p_departments: ["SALES"] })).data
            expect(await ackedIds(id)).not.toContain(ids.hr)
        } finally {
            await svc().from("employees").update({ department: "HUMAN RESOURCES" }).eq("id", ids.hr)
        }
    })

    it("matches a department whatever its spaces or capitals", async () => {
        await svc().from("employees").update({ department: "  sales " }).eq("id", ids.outsider)
        try {
            const id = (await post("hr", { p_departments: [" Sales"] })).data
            expect(await ackedIds(id)).toContain(ids.outsider)
            expect((await memoRow(id)).audience_departments).toEqual(["Sales"])
        } finally {
            await svc().from("employees").update({ department: "OPERATIONS" }).eq("id", ids.outsider)
        }
    })

    it("everyone means every employee who is not deleted, except the poster", async () => {
        const id = (await post("hr", { p_audience_all: true, p_departments: [] })).data
        const mine = await ackedIds(id)
        expect(mine).toContain(ids.ordinary)
        expect(mine).toContain(ids.superAdmin)
        expect(mine).not.toContain(ids.hr)
        expect(mine).not.toContain(ids.deleted)
    })

    it("sends one new-Memo notification to each person asked to sign, pointing at the Memo", async () => {
        const id = (await post("hr", { p_departments: ["SALES"] })).data
        const { data } = await svc().from("notifications").select("recipient_id, type, reference_id").eq("reference_id", id)
        expect(data.every((n) => n.type === "MEMO_POSTED")).toBe(true)
        const ackIds = (await ackRows(id)).map((a) => a.employee_id).sort()
        expect(data.map((n) => n.recipient_id).sort()).toEqual(ackIds)
        expect(data.map((n) => n.recipient_id)).not.toContain(ids.hr)
    })
})

describe("who can read", () => {
    let salesOnly
    beforeAll(async () => {
        salesOnly = (await post("hr", { p_departments: ["SALES"] })).data
    })

    const canRead = async (who, id) => {
        const { data, error } = await (await clientFor(who)).from("memos").select("id").eq("id", id)
        expect(error).toBeNull()
        return data.length > 0
    }

    it("lets HR and Super Admin read every Memo", async () => {
        expect(await canRead("hr", salesOnly)).toBe(true)
        expect(await canRead("superAdmin", salesOnly)).toBe(true)
    })

    it("lets someone in the audience read it, and its Version", async () => {
        expect(await canRead("ordinary", salesOnly)).toBe(true)
        const { data } = await (await clientFor("ordinary")).from("memo_versions").select("id").eq("memo_id", salesOnly)
        expect(data).toHaveLength(1)
    })

    it("hides a department Memo from another department", async () => {
        expect(await canRead("outsider", salesOnly)).toBe(false)
        const { data } = await (await clientFor("outsider")).from("memo_versions").select("id").eq("memo_id", salesOnly)
        expect(data).toEqual([])
    })

    it("lets someone who joins the department later read it, without being asked to sign it", async () => {
        // `outsider` was not in SALES when it was posted; moving them there now covers them.
        await svc().from("employees").update({ department: "SALES" }).eq("id", ids.outsider)
        try {
            expect(await canRead("outsider", salesOnly)).toBe(true)
            expect(await ackedIds(salesOnly)).not.toContain(ids.outsider)
        } finally {
            await svc().from("employees").update({ department: "OPERATIONS" }).eq("id", ids.outsider)
        }
    })

    it("keeps a Memo readable by someone who was asked to sign it after they move department", async () => {
        await svc().from("employees").update({ department: "OPERATIONS" }).eq("id", ids.support)
        try {
            expect(await canRead("support", salesOnly)).toBe(true)
        } finally {
            await svc().from("employees").update({ department: "SALES" }).eq("id", ids.support)
        }
    })

    it("lets people read only their own to-sign rows, and HR all of them", async () => {
        const ordinary = await (await clientFor("ordinary")).from("memo_acknowledgements").select("employee_id").eq("memo_id", salesOnly)
        expect(ordinary.data.map((r) => r.employee_id)).toEqual([ids.ordinary])
        const hr = await (await clientFor("hr")).from("memo_acknowledgements").select("employee_id").eq("memo_id", salesOnly)
        expect(hr.data.length).toBeGreaterThan(1)
    })
})

describe("Memo settings", () => {
    it("lets everyone read it, HR change it, and nobody else", async () => {
        const read = await (await clientFor("ordinary")).from("memo_settings").select("default_pinned_hours").eq("id", 1)
        expect(read.data).toHaveLength(1)

        const denied = await (await clientFor("ordinary")).from("memo_settings").update({ default_pinned_hours: 5 }).eq("id", 1).select("id")
        expect(denied.data ?? []).toHaveLength(0)

        const before = read.data[0].default_pinned_hours
        const ok = await (await clientFor("hr")).from("memo_settings").update({ default_pinned_hours: 36 }).eq("id", 1).select("id")
        expect(ok.error).toBeNull()
        expect(ok.data).toHaveLength(1)
        await svc().from("memo_settings").update({ default_pinned_hours: before }).eq("id", 1)

        const bad = await (await clientFor("hr")).from("memo_settings").update({ default_pinned_hours: 721 }).eq("id", 1).select("id")
        expect(bad.error).not.toBeNull()
    })
})
