/**
 * E9: unsending a chat message left its words in the notifications it made.
 * 20270115120800_unsend_clears_notification_text.sql
 */
import { readFileSync } from "node:fs"
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeTask, makeGroupTask } from "./support/rows.js"

const long = `${MARKER} please hold the order for the second supplier until Friday`
const quoteOf = (text) => `"${text.length > 50 ? text.slice(0, 50) + "..." : text}"`
let taskId
let groupTaskId

const comment = async (table, recordId, content) => {
    const { data, error } = await serviceClient()
        .from(table)
        .insert({ task_id: recordId, author_id: ids.dealOwner, type: "COMMENT", content })
        .select("id")
        .single()
    if (error) throw error
    return data.id
}
const notify = async (recordId, type, message, senderId = ids.dealOwner) => {
    const { data, error } = await serviceClient()
        .from("notifications")
        .insert({ recipient_id: ids.head, sender_id: senderId, type, title: "t", message, reference_id: recordId })
        .select("id")
        .single()
    if (error) throw error
    return data.id
}
const messageOf = async (id) =>
    (await serviceClient().from("notifications").select("message").eq("id", id).single()).data.message

beforeAll(async () => {
    await sql().query(readFileSync("supabase/migrations/20270115120800_unsend_clears_notification_text.sql", "utf8"))
    await ensureCastLoaded()
    taskId = await makeTask({ loggedBy: ids.dealOwner, reportedTo: ids.head })
    groupTaskId = (await makeGroupTask({ createdBy: ids.dealOwner, memberId: ids.head })).taskId
})

afterAll(async () => {
    await serviceClient().from("notifications").delete().in("reference_id", [taskId, groupTaskId].filter(Boolean))
    await serviceClient().from("task_activity").delete().eq("task_id", taskId)
    await serviceClient().from("committee_task_activity").delete().eq("task_id", groupTaskId)
})

describe("unsend clears the message from its notifications (E9)", () => {
    it("rewrites a task comment's notification and leaves other notices alone", async () => {
        const messageId = await comment("task_activity", taskId, long)
        const mine = await notify(taskId, "TASK_COMMENT", `Dana commented: ${quoteOf(long)}`)
        const otherText = await notify(taskId, "TASK_COMMENT", `Dana commented: "something else"`)
        const otherSender = await notify(taskId, "TASK_COMMENT", `Kai commented: ${quoteOf(long)}`, ids.outsider)

        const me = await clientFor("dealOwner")
        expect((await me.rpc("unsend_chat_message", { p_table: "task_activity", p_message_id: messageId })).error).toBeNull()

        expect(await messageOf(mine)).toBe('Dana commented: "Message removed"')
        expect(await messageOf(otherText)).toBe('Dana commented: "something else"')
        expect(await messageOf(otherSender)).toBe(`Kai commented: ${quoteOf(long)}`)
    })

    it("rewrites a group task mention", async () => {
        const text = `${MARKER} short note`
        const messageId = await comment("committee_task_activity", groupTaskId, text)
        const mention = await notify(groupTaskId, "GROUP_TASK_MENTION", `Dana mentioned you: ${quoteOf(text)}`)

        const me = await clientFor("dealOwner")
        expect((await me.rpc("unsend_chat_message", { p_table: "committee_task_activity", p_message_id: messageId })).error).toBeNull()

        expect(await messageOf(mention)).toBe('Dana mentioned you: "Message removed"')
    })

    it("still refuses to unsend someone else's message", async () => {
        const messageId = await comment("task_activity", taskId, `${MARKER} not yours`)
        const other = await clientFor("outsider")
        const { error } = await other.rpc("unsend_chat_message", { p_table: "task_activity", p_message_id: messageId })
        expect(error?.message).toMatch(/your own messages/)
    })
})
