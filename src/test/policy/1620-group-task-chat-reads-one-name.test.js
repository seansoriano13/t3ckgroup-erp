/**
 * E4 and E6: a group task's chat reads were kept under two names (COMMITTEE_TASK in the chat
 * window, GROUP_TASK on the group task's page), so a read in one place never showed in the other.
 * A read was also stamped with the device's clock, so a phone running behind left the thread unread.
 * 20270115120700_group_task_chat_reads_one_name.sql
 */
import { readFileSync } from "node:fs"
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeGroupTask } from "./support/rows.js"

const svc = () => serviceClient()
let group

const chatFor = async (who) => {
    const { data, error } = await (await clientFor(who)).rpc("get_user_active_chats", { p_user_id: ids[who], p_limit: 500 })
    if (error) throw error
    return data.find((c) => c.entity_id === group.taskId)
}

beforeAll(async () => {
    await sql().query(readFileSync("supabase/migrations/20270115120700_group_task_chat_reads_one_name.sql", "utf8"))
    await ensureCastLoaded()
    group = await makeGroupTask({ createdBy: ids.head, memberId: ids.ordinary })
    const { error } = await svc()
        .from("committee_task_activity")
        .insert({ task_id: group.taskId, author_id: ids.head, type: "COMMENT", content: `${MARKER} group hello` })
    if (error) throw error
})

afterAll(async () => {
    if (!group) return
    await svc().from("chat_read_receipts").delete().eq("entity_id", group.taskId)
    await svc().from("chat_user_archives").delete().eq("entity_id", group.taskId)
    await svc().from("committee_task_activity").delete().eq("task_id", group.taskId)
    await svc().from("committee_task_members").delete().eq("committee_task_id", group.taskId)
    await svc().from("committee_tasks").delete().eq("id", group.taskId)
})

describe("one name for a group task's chat reads (E4, E6)", () => {
    it("names the thread GROUP_TASK in the chat window, unread until opened", async () => {
        const chat = await chatFor("ordinary")
        expect(chat.entity_type).toBe("GROUP_TASK")
        expect(chat.is_unread).toBe(true)
    })

    it("clears it in the chat window after a read on the group task's page, even from a slow clock", async () => {
        const member = await clientFor("ordinary")
        const behind = new Date(Date.now() - 10 * 60 * 1000).toISOString()
        const { error } = await member
            .from("chat_read_receipts")
            .upsert({ user_id: ids.ordinary, entity_type: "GROUP_TASK", entity_id: group.taskId, last_read_at: behind }, { onConflict: "user_id,entity_type,entity_id" })
        expect(error).toBeNull()
        expect((await chatFor("ordinary")).is_unread).toBe(false)
    })

    it("files a read or an archive still sent as COMMITTEE_TASK under GROUP_TASK", async () => {
        const member = await clientFor("ordinary")
        const read = await member
            .from("chat_read_receipts")
            .upsert({ user_id: ids.ordinary, entity_type: "COMMITTEE_TASK", entity_id: group.taskId, last_read_at: new Date().toISOString() }, { onConflict: "user_id,entity_type,entity_id" })
        expect(read.error).toBeNull()
        const archived = await member
            .from("chat_user_archives")
            .upsert({ user_id: ids.ordinary, entity_type: "COMMITTEE_TASK", entity_id: group.taskId }, { onConflict: "user_id,entity_type,entity_id" })
        expect(archived.error).toBeNull()

        const { data } = await svc().from("chat_read_receipts").select("entity_type").eq("entity_id", group.taskId)
        expect(data.map((r) => r.entity_type)).toEqual(["GROUP_TASK"])
        expect((await chatFor("ordinary")).is_archived).toBe(true)
    })
})
