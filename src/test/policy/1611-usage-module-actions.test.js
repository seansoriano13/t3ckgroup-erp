/**
 * Actions per module (#1611, spec #1596): the database rules.
 *
 * usage_module_actions() counts the rows of each module's log tables per Manila day. It is Super Admin only
 * and refuses a range over 90 days. Other tests leave log rows behind, so each count is read before and after
 * the seeding and compared as a difference; the seeded rows sit on days 3 and 4 back.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { makeSor, makeTask, makeGroupTask } from "./support/rows.js"

const svc = () => serviceClient()
const DAY = 86_400_000
const manilaDay = (offsetDays = 0) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offsetDays * DAY))
// A moment on a Manila day, as an ISO string with the Manila offset.
const at = (offsetDays, time) => `${manilaDay(offsetDays)}T${time}+08:00`

const range = { p_from: manilaDay(-6), p_to: manilaDay() }
const read = async () => {
    const { data, error } = await (await clientFor("superAdmin")).rpc("usage_module_actions", range)
    expect(error).toBeNull()
    return data
}
const count = (data, module, day) => data.counts.find((c) => c.module === module && c.day === day)?.actions ?? 0

let taskId
let groupTaskId
let sorId
const seeded = { task_activity: [], committee_task_logs: [], sales_opportunity_logs: [], system_audit_logs: [] }

beforeAll(async () => {
    await ensureCastLoaded()
    taskId = await makeTask({ loggedBy: ids.ordinary })
    groupTaskId = (await makeGroupTask({ createdBy: ids.ordinary })).taskId
    sorId = await makeSor({ registeredBy: ids.ordinary })
})

afterAll(async () => {
    for (const [table, rowIds] of Object.entries(seeded)) {
        if (rowIds.length) await svc().from(table).delete().in("id", rowIds)
    }
    await svc().from("task_activity").delete().eq("task_id", taskId)
    await svc().from("tasks").delete().eq("id", taskId)
    await svc().from("committee_task_logs").delete().eq("committee_task_id", groupTaskId)
    await svc().from("committee_task_activity").delete().eq("task_id", groupTaskId)
    await svc().from("committee_tasks").delete().eq("id", groupTaskId)
    await svc().from("sales_opportunities").delete().eq("id", sorId)
})

const put = async (table, rows) => {
    const { data, error } = await svc().from(table).insert(rows).select("id")
    expect(error, table).toBeNull()
    seeded[table].push(...data.map((r) => r.id))
}

describe("usage_module_actions", () => {
    it("counts each module's log rows per Manila day", async () => {
        const before = await read()
        const d3 = manilaDay(-3)
        const d4 = manilaDay(-4)

        // Tasks: two on day 3. One at 00:30 Manila (still the evening before in UTC) and one at noon.
        await put("task_activity", [
            { task_id: taskId, author_id: ids.ordinary, type: "COMMENT", content: "a", created_at: at(-3, "00:30:00") },
            { task_id: taskId, author_id: ids.ordinary, type: "COMMENT", content: "b", created_at: at(-3, "12:00:00") },
        ])
        // Group Tasks: one on day 3 and one on day 4 (23:30 Manila, still day 4). The log is
        // committee_task_logs; a chat row (committee_task_activity) is not counted, so a Reference
        // change (a log row plus a SYSTEM chat row) counts once.
        await put("committee_task_logs", [
            { committee_task_id: groupTaskId, actor_id: ids.ordinary, action: "TEST", created_at: at(-3, "09:00:00") },
            { committee_task_id: groupTaskId, actor_id: ids.ordinary, action: "TEST", created_at: at(-4, "23:30:00") },
        ])
        const chat = await svc().from("committee_task_activity").insert({ task_id: groupTaskId, author_id: ids.ordinary, type: "COMMENT", content: "c", created_at: at(-3, "09:00:00") })
        expect(chat.error).toBeNull()
        // SORs: three on day 4.
        await put(
            "sales_opportunity_logs",
            [1, 2, 3].map((n) => ({ opportunity_id: sorId, author_id: ids.ordinary, type: "COMMENT", content: `s${n}`, created_at: at(-4, `1${n}:00:00`) })),
        )
        // System log: one on day 3.
        await put("system_audit_logs", [{ author_id: ids.ordinary, entity_type: "TEST", content: "e", created_at: at(-3, "15:00:00") }])

        const after = await read()
        const gained = (module, day) => count(after, module, day) - count(before, module, day)
        expect(gained("Tasks", d3)).toBe(2)
        expect(gained("Tasks", d4)).toBe(0)
        expect(gained("Group Tasks", d3)).toBe(1)
        expect(gained("Group Tasks", d4)).toBe(1)
        expect(gained("SORs", d4)).toBe(3)
        expect(gained("SORs", d3)).toBe(0)
        expect(gained("System log", d3)).toBe(1)
        expect(gained("IPAS", d3)).toBe(0)
        expect(after.modules).toEqual(["Tasks", "Group Tasks", "SORs", "IPAS", "S0 Evaluation", "Activities", "Transmittals", "System log"])
    })

    it("leaves out rows from before or after the range", async () => {
        const before = await read()
        await put("system_audit_logs", [
            { author_id: ids.ordinary, entity_type: "TEST", content: "old", created_at: at(-7, "12:00:00") },
            { author_id: ids.ordinary, entity_type: "TEST", content: "future", created_at: at(1, "00:30:00") },
        ])
        const after = await read()
        const total = (data) => data.counts.filter((c) => c.module === "System log").reduce((a, c) => a + c.actions, 0)
        expect(total(after)).toBe(total(before))
    })

    it("is Super Admin only", async () => {
        for (const who of ["ordinary", "hr", "head"]) {
            const { error } = await (await clientFor(who)).rpc("usage_module_actions", range)
            expect(error?.code, who).toBe("42501")
        }
        expect((await anonymousClient().rpc("usage_module_actions", range)).error).not.toBeNull()
    })

    it("refuses a range over 90 days or backwards", async () => {
        const sa = await clientFor("superAdmin")
        expect((await sa.rpc("usage_module_actions", { p_from: manilaDay(-90), p_to: manilaDay() })).error).not.toBeNull()
        expect((await sa.rpc("usage_module_actions", { p_from: manilaDay(-89), p_to: manilaDay() })).error).toBeNull()
        expect((await sa.rpc("usage_module_actions", { p_from: manilaDay(), p_to: manilaDay(-1) })).error).not.toBeNull()
    })
})
