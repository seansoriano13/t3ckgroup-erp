/**
 * References on a chat message (#1958, spec #1956), against real Postgres.
 *   - A message holds at most five, on every chat table, and may be references only.
 *   - Only the kind and the id are kept in the message, whatever the caller sends.
 *   - A card is read with the reader's own rights: without access it is the kind alone; a deleted
 *     record says it is gone.
 *   - A team chat reply never copies the quoted text, so a newcomer cannot read what came before.
 *
 * The cast: `dealOwner` owns the SOR, `ordinary` cannot open it; both are in the team.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeSor, makeTask, makeGroupTask } from "./support/rows.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)

let groupId
let sorId
let taskId
let groupTaskId

const post = (who, content, over = {}) => rpc(who, "post_team_chat_message", { p_group_id: groupId, p_content: content, ...over })
const ref = (kind, id) => ({ kind, id })
const cards = async (who, refs) => {
    const { data, error } = await rpc(who, "chat_reference_cards", { p_refs: refs })
    if (error) throw new Error(error.message)
    return data
}
const several = (n) => Array.from({ length: n }, () => ref("SOR", crypto.randomUUID()))

beforeAll(async () => {
    await ensureCastLoaded()
    const group = await svc().from("employee_groups").insert({ name: `${MARKER} 1958 team`, created_by: ids.superAdmin }).select("id").single()
    if (group.error) throw new Error(group.error.message)
    groupId = group.data.id
    for (const who of ["ordinary", "dealOwner"]) {
        await svc().from("employee_group_members").insert({ group_id: groupId, employee_id: ids[who] })
    }
    const on = await rpc("superAdmin", "set_team_chat", { p_group_id: groupId, p_on: true })
    if (on.error) throw new Error(on.error.message)
    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
    taskId = await makeTask({ loggedBy: ids.ordinary })
    groupTaskId = (await makeGroupTask({ createdBy: ids.ordinary })).taskId
})

afterAll(async () => {
    await svc().from("notifications").delete().eq("reference_id", groupId)
    await svc().from("system_audit_logs").delete().eq("entity_id", groupId)
    await svc().from("employee_groups").delete().eq("id", groupId)
    await svc().from("task_activity").delete().eq("task_id", taskId)
    await svc().from("tasks").delete().eq("id", taskId)
    await svc().from("committee_tasks").delete().eq("id", groupTaskId)
    await svc().from("sales_opportunities").delete().eq("id", sorId)
})

describe("on a message", () => {
    it("takes five and refuses six, in a team chat and in a record chat", async () => {
        expect((await post("ordinary", "five", { p_references: several(5) })).error).toBeNull()
        expect((await post("ordinary", "six", { p_references: several(6) })).error?.message).toMatch(/at most 5/)

        const c = await clientFor("ordinary")
        const row = (n) => ({ task_id: taskId, author_id: ids.ordinary, type: "COMMENT", content: "", metadata: { recordRefs: several(n) } })
        expect((await c.from("task_activity").insert(row(5))).error).toBeNull()
        expect((await c.from("task_activity").insert(row(6))).error?.message).toMatch(/at most 5/)
    })

    it("may be references only, and keeps nothing but the kind and the id", async () => {
        const sent = await post("dealOwner", "", { p_references: [{ kind: "SOR", id: sorId, title: "a secret title", number: "X-1" }] })
        expect(sent.error).toBeNull()
        expect(sent.data.metadata.recordRefs).toEqual([{ kind: "SOR", id: sorId }])
        expect((await post("dealOwner", "", { p_references: [] })).error?.message).toMatch(/Write a message/)
        expect((await post("dealOwner", "", { p_references: [ref("PAYSLIP", sorId)] })).error?.message).toMatch(/not a record/)
    })
})

describe("the cards", () => {
    it("gives the number, title and status to someone who can open the record", async () => {
        const rows = await cards("dealOwner", [ref("SOR", sorId)])
        expect(rows).toEqual([expect.objectContaining({ kind: "SOR", record_id: sorId, state: "open", status: expect.any(String) })])
        expect(rows[0].title).toContain("Rope Rescue")
    })

    it("gives someone without access the kind and nothing else", async () => {
        const rows = await cards("ordinary", [ref("SOR", sorId)])
        expect(rows).toEqual([
            { kind: "SOR", record_id: sorId, state: "no_access", number: null, title: null, status: null, item_statuses: null },
        ])
    })

    it("answers a page in one call, each record once", async () => {
        const rows = await cards("ordinary", [ref("TASK", taskId), ref("GROUP_TASK", groupTaskId), ref("TASK", taskId), ref("SOR", sorId)])
        expect(rows.map((r) => `${r.kind}:${r.state}`).sort()).toEqual(["GROUP_TASK:open", "SOR:no_access", "TASK:open"])
    })

    it("shows the status as it is now, and says gone once deleted", async () => {
        await svc().from("tasks").update({ status: "COMPLETED" }).eq("id", taskId)
        expect((await cards("ordinary", [ref("TASK", taskId)]))[0].status).toBe("COMPLETED")
        await svc().from("tasks").update({ status: "DELETED" }).eq("id", taskId)
        expect((await cards("ordinary", [ref("TASK", taskId)]))[0]).toMatchObject({ state: "gone", title: null, status: null })
        expect((await cards("ordinary", [ref("IPAS", crypto.randomUUID())]))[0]).toMatchObject({ state: "gone", number: null, title: null })
    })

    it("is not for someone signed out", async () => {
        const anon = await sql().query("select has_function_privilege('anon', 'public.chat_reference_cards(jsonb)', 'execute') as a, has_function_privilege('anon', 'public.chat_reference_unread(text, uuid)', 'execute') as b")
        expect(anon.rows[0]).toEqual({ a: false, b: false })
    })
})

describe("a reply in a team chat", () => {
    it("never carries the quoted text to someone who joined after it", async () => {
        const old = await svc()
            .from("team_chat_messages")
            .insert({ group_id: groupId, author_id: ids.ordinary, content: "the old gate code", created_at: new Date(Date.now() - 7 * 86400000).toISOString() })
            .select("id")
            .single()
        expect(old.error).toBeNull()
        await sql().query("update public.team_chat_joins set joined_at = now() - interval '30 days' where group_id = $1 and employee_id = $2", [groupId, ids.ordinary])
        const reply = await post("ordinary", "still right", { p_reply_to: old.data.id })
        expect(reply.error).toBeNull()

        await svc().from("employee_group_members").insert({ group_id: groupId, employee_id: ids.support })
        const c = await clientFor("support")
        const seen = await c.from("team_chat_messages").select("content, metadata").eq("group_id", groupId)
        expect(seen.error).toBeNull()
        expect(seen.data.map((m) => m.content)).toContain("still right")
        expect(JSON.stringify(seen.data)).not.toContain("gate code")
        expect((await c.from("team_chat_messages").select("content").eq("id", old.data.id)).data).toEqual([])
    })
})
