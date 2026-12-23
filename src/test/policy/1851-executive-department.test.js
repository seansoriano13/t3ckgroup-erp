/**
 * "Super Admin" is a level of access, not a department (#1851): what was filed under the old
 * department follows its people to Executive, and nobody not yet moved loses it.
 *
 * The migration runs at `db reset`, before any of these rows exist, so this file files them and
 * re-runs the real migration (twice: it must be re-runnable). Prior art: 1145-retired-approval-rules.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { readFileSync } from "node:fs"
import { clientFor, ids, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER } from "./support/rows.js"

const MIGRATION = readFileSync("supabase/migrations/20270125080000_1851_executive_department.sql", "utf8")
const svc = () => serviceClient()
const CATEGORY = `${MARKER}-1851`
let memoId

const setDepartment = (who, department) => sql().query("update public.employees set department = $2 where id = $1", [ids[who], department])
const readsMemo = async (who) => ((await (await clientFor(who)).from("memos").select("id").eq("id", memoId)).data ?? []).length === 1

beforeAll(async () => {
    await ensureCastLoaded()
    const category = await svc().from("categories").insert({ category_id: CATEGORY, department: "SUPER ADMIN" })
    if (category.error) throw category.error
    const posted = await (await clientFor("superAdmin")).rpc("post_memo", {
        p_subject: `${MARKER} 1851`,
        p_body: `${MARKER} body`,
        p_audience_all: false,
        p_departments: ["SUPER ADMIN"],
        p_pinned_hours: 24,
    })
    if (posted.error) throw posted.error
    memoId = posted.data
    await sql().query(MIGRATION)
    await sql().query(MIGRATION)
    // HR has moved one person and not the other.
    await setDepartment("warehouse", "EXECUTIVE")
    await setDepartment("technical", "SUPER ADMIN")
})

afterAll(async () => {
    await setDepartment("warehouse", "OPERATIONS")
    await setDepartment("technical", "OPERATIONS")
    await svc().from("categories").delete().eq("category_id", CATEGORY)
    if (!memoId) return
    await svc().from("notifications").delete().eq("reference_id", memoId)
    await svc().from("memo_acknowledgements").delete().eq("memo_id", memoId)
    await svc().from("memo_versions").delete().eq("memo_id", memoId)
    await svc().from("memos").delete().eq("id", memoId)
})

describe("what was filed under the Super Admin department", () => {
    it("moves its task categories to Executive", async () => {
        const { data } = await svc().from("categories").select("department").eq("category_id", CATEGORY).single()
        expect(data.department).toBe("EXECUTIVE")
    })

    it("gives a Memo to Executive as well, once", async () => {
        const { data } = await svc().from("memos").select("audience_departments").eq("id", memoId).single()
        expect(data.audience_departments).toEqual(["SUPER ADMIN", "EXECUTIVE"])
    })

    it("lets someone moved to Executive still read the Memo", async () => {
        expect(await readsMemo("warehouse")).toBe(true)
    })

    it("lets someone not yet moved still read the Memo", async () => {
        expect(await readsMemo("technical")).toBe(true)
    })

    it("does not open the Memo to other departments", async () => {
        expect(await readsMemo("logistics")).toBe(false)
    })
})
