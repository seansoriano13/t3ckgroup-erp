/**
 * Group Task history read rule (security hotfix, follows #1002).
 *
 * committee_task_logs used to be readable by every signed-in employee. It now follows the Group Task's
 * own read rule: an outsider gets no rows, a member still reads it, a Super Admin reads everything.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER, makeGroupTask } from "./support/rows.js"

const svc = () => serviceClient()
let group

beforeAll(async () => {
    await ensureCastLoaded()
    group = await makeGroupTask({ createdBy: ids.head, memberId: ids.ordinary })
    const { error } = await svc()
        .from("committee_task_logs")
        .insert({ committee_task_id: group.taskId, actor_id: ids.head, action: "UPDATED", details: { note: `${MARKER} private history line` } })
    if (error) throw new Error(`seed history: ${error.message}`)
})

afterAll(async () => {
    if (!group) return
    await svc().from("committee_task_logs").delete().eq("committee_task_id", group.taskId)
    await svc().from("committee_task_members").delete().eq("committee_task_id", group.taskId)
    await svc().from("committee_tasks").delete().eq("id", group.taskId)
})

describe("committee_task_logs read rule", () => {
    it("gives an employee who is not creator, evaluator or member no rows", async () => {
        const client = await clientFor("outsider")
        const { data, error } = await client.from("committee_task_logs").select("id").eq("committee_task_id", group.taskId)
        expect(error).toBeNull()
        expect(data).toEqual([])
    })

    it("lets a member read the history", async () => {
        const client = await clientFor("ordinary")
        const { data, error } = await client.from("committee_task_logs").select("id").eq("committee_task_id", group.taskId)
        expect(error).toBeNull()
        expect(data.length).toBe(1)
    })

    it("lets a Super Admin read everything", async () => {
        const client = await clientFor("superAdmin")
        const { data, error } = await client.from("committee_task_logs").select("id").eq("committee_task_id", group.taskId)
        expect(error).toBeNull()
        expect(data.length).toBeGreaterThanOrEqual(1)
    })
})
