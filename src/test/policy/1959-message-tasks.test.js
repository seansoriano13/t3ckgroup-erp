/**
 * Make a task from a chat message (#1959, spec #1956), against real Postgres.
 *   - The message to task link is written with the task, and only for a message the caller can read.
 *   - Where a task came from cannot be changed, and nobody writes the link table.
 *   - "Became a task" lists every task of a page of messages; a task the reader cannot open has no title.
 *   - The way back to the chat is named only to someone who can read the message.
 *
 * The cast: `ordinary` and `dealOwner` are in the team, `outsider` is not; `superAdmin` makes Group Tasks.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER, makeTask } from "./support/rows.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)

let groupId
let teamMessageId
let secondMessageId
let taskChatId
let taskMessageId
const made = { tasks: [], groupTasks: [] }

const insertTask = async (who, from = {}) => {
    const c = await clientFor(who)
    const res = await c
        .from("tasks")
        .insert({ logged_by: ids[who], task_description: `${MARKER} 1959 from chat`, project_title: `${MARKER} 1959`, ...from })
        .select("id")
        .single()
    if (res.data) made.tasks.push(res.data.id)
    return res
}
const insertGroupTask = async (who, from = {}) => {
    const c = await clientFor(who)
    const res = await c
        .from("committee_tasks")
        .insert({ title: `${MARKER} 1959 secret group title`, created_by: ids[who], ...from })
        .select("id")
        .single()
    if (res.data) made.groupTasks.push(res.data.id)
    return res
}
const fromTeam = (id) => ({ from_chat_kind: "TEAM", from_message_id: id })
const becameTasks = async (who, messageIds, kind = "TEAM") => {
    const { data, error } = await rpc(who, "chat_message_tasks", { p_chat_kind: kind, p_message_ids: messageIds })
    if (error) throw new Error(error.message)
    return data
}
const post = async (content) => {
    const { data, error } = await rpc("ordinary", "post_team_chat_message", { p_group_id: groupId, p_content: content })
    if (error) throw new Error(error.message)
    return data.id
}

beforeAll(async () => {
    await ensureCastLoaded()
    const group = await svc().from("employee_groups").insert({ name: `${MARKER} 1959 team`, created_by: ids.superAdmin }).select("id").single()
    if (group.error) throw new Error(group.error.message)
    groupId = group.data.id
    for (const who of ["ordinary", "dealOwner"]) {
        await svc().from("employee_group_members").insert({ group_id: groupId, employee_id: ids[who] })
    }
    const on = await rpc("superAdmin", "set_team_chat", { p_group_id: groupId, p_on: true })
    if (on.error) throw new Error(on.error.message)
    teamMessageId = await post("Please send the quotation")
    secondMessageId = await post("And the brochure")
    taskChatId = await makeTask({ loggedBy: ids.ordinary })
    const comment = await svc()
        .from("task_activity")
        .insert({ task_id: taskChatId, author_id: ids.ordinary, type: "COMMENT", content: `${MARKER} a private comment` })
        .select("id")
        .single()
    if (comment.error) throw new Error(comment.error.message)
    taskMessageId = comment.data.id
})

afterAll(async () => {
    for (const id of made.tasks) {
        await svc().from("task_activity").delete().eq("task_id", id)
        await svc().from("tasks").delete().eq("id", id)
    }
    // message_task_unrecord takes the history lines with the Group Task.
    for (const id of made.groupTasks) await svc().from("committee_tasks").delete().eq("id", id)
    await svc().from("task_activity").delete().eq("task_id", taskChatId)
    await svc().from("tasks").delete().eq("id", taskChatId)
    await svc().from("notifications").delete().eq("reference_id", groupId)
    await svc().from("system_audit_logs").delete().eq("entity_id", groupId)
    await svc().from("employee_groups").delete().eq("id", groupId)
})

describe("saving a task from a message", () => {
    it("writes the link and a history line with the task, for every task made", async () => {
        const first = await insertTask("ordinary", fromTeam(teamMessageId))
        expect(first.error).toBeNull()
        const second = await insertTask("dealOwner", fromTeam(teamMessageId))
        expect(second.error).toBeNull()

        const rows = await becameTasks("ordinary", [teamMessageId, secondMessageId])
        expect(rows.map((r) => r.record_id).sort()).toEqual([first.data.id, second.data.id].sort())
        expect(rows[0]).toEqual(expect.objectContaining({ message_id: teamMessageId, kind: "TASK", state: "open", title: `${MARKER} 1959` }))

        const line = await svc()
            .from("task_activity")
            .select("author_id, type, content, metadata")
            .eq("task_id", first.data.id)
            .eq("metadata->>event", "MADE_FROM_MESSAGE")
        expect(line.data).toEqual([
            expect.objectContaining({
                author_id: ids.ordinary,
                type: "SYSTEM",
                content: "Made from a message in a chat.",
                metadata: { event: "MADE_FROM_MESSAGE", chat: "TEAM" },
            }),
        ])
    })

    it("refuses a message the caller cannot read, and saves nothing", async () => {
        const before = await svc().from("message_tasks").select("id").eq("message_id", teamMessageId)
        const forged = await insertTask("outsider", fromTeam(teamMessageId))
        expect(forged.error?.message).toMatch(/cannot open that message/)
        const comment = await insertTask("outsider", { from_chat_kind: "TASK", from_message_id: taskMessageId })
        expect(comment.error?.message).toMatch(/cannot open that message/)
        // The right id under the wrong kind of chat is no message at all.
        const wrongKind = await insertTask("ordinary", { from_chat_kind: "IPAS", from_message_id: teamMessageId })
        expect(wrongKind.error?.message).toMatch(/cannot open that message/)
        const after = await svc().from("message_tasks").select("id").eq("message_id", teamMessageId)
        expect(after.data).toHaveLength(before.data.length)
    })

    it("cannot be moved to another message, and the link table takes no writes", async () => {
        const task = await insertTask("ordinary")
        expect(task.error).toBeNull()
        const c = await clientFor("ordinary")
        const moved = await c.from("tasks").update(fromTeam(teamMessageId)).eq("id", task.data.id)
        expect(moved.error?.message).toMatch(/cannot be changed/)
        const written = await c.from("message_tasks").insert({ chat_kind: "TEAM", message_id: teamMessageId, task_id: task.data.id })
        expect(written.error).not.toBeNull()
    })
})

describe("reading the links", () => {
    it("names no task of a message the reader cannot read", async () => {
        expect(await becameTasks("outsider", [teamMessageId])).toEqual([])
        const direct = await (await clientFor("outsider")).from("message_tasks").select("id").eq("message_id", teamMessageId)
        expect(direct.data).toEqual([])
    })

    it("lists a Group Task without its title for a reader who cannot open it", async () => {
        const group = await insertGroupTask("superAdmin", fromTeam(secondMessageId))
        // The Super Admin is not in the team, so cannot read the message.
        expect(group.error?.message).toMatch(/cannot open that message/)

        await svc().from("employee_group_members").insert({ group_id: groupId, employee_id: ids.superAdmin })
        const joined = await post("One more for the group")
        const saved = await insertGroupTask("superAdmin", fromTeam(joined))
        expect(saved.error).toBeNull()

        const rows = await becameTasks("ordinary", [joined])
        expect(rows).toEqual([
            { message_id: joined, kind: "GROUP_TASK", record_id: saved.data.id, state: "no_access", title: null, status: null },
        ])
        const history = await svc().from("committee_task_logs").select("action, actor_id").eq("committee_task_id", saved.data.id).eq("action", "MADE_FROM_MESSAGE")
        expect(history.data).toEqual([{ action: "MADE_FROM_MESSAGE", actor_id: ids.superAdmin }])
    })
})

describe("the way back to the chat", () => {
    it("names the chat only to someone who can read the message", async () => {
        const task = await insertTask("ordinary", fromTeam(teamMessageId))
        expect(task.error).toBeNull()
        const args = { p_task_kind: "TASK", p_task_id: task.data.id }
        expect((await rpc("dealOwner", "task_chat_source", args)).data).toEqual([{ chat_kind: "TEAM", chat_id: groupId }])
        expect((await rpc("outsider", "task_chat_source", args)).data).toEqual([{ chat_kind: "TEAM", chat_id: null }])
    })

    it("works for a record chat", async () => {
        const task = await insertTask("ordinary", { from_chat_kind: "TASK", from_message_id: taskMessageId })
        expect(task.error).toBeNull()
        const args = { p_task_kind: "TASK", p_task_id: task.data.id }
        expect((await rpc("ordinary", "task_chat_source", args)).data).toEqual([{ chat_kind: "TASK", chat_id: taskChatId }])
    })
})
