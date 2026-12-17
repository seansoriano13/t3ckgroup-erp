/**
 * Review fields on tasks and Group Tasks are written by reviewers, and an evaluator's ratings are
 * saved in one step.
 *
 *   an employee cannot complete or grade their own task, but can submit it and resubmit it
 *   the head of the same department can review it
 *   a Group Task member cannot write their own grade, and nobody but HR verifies a Group Task
 *   the evaluator, a plain employee, rates every member through the approval engine's rate step (#1529)
 *   anybody else is refused, and a member of another Group Task refuses the whole rating
 *   HR verifies through the engine too; writing the Group Task directly is refused (#1529)
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { clientFor, ensureCastLoaded, ids } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { tryInsert, tryUpdate, RLS_VIOLATION } from "./support/access.js"
import { MARKER, makeTask, makeGroupTask } from "./support/rows.js"

const svc = () => serviceClient()
// The Evaluator's rating is the Group Task Approval's rate step (#1529).
const rate = (client, taskId, ratings) =>
    client.rpc("approval_answer", { p_type: "group_task", p_record: taskId, p_step: "rate", p_answer: "approved", p_detail: { ratings } })
const madeTasks = []
const madeGroups = []

beforeAll(async () => {
    await ensureCastLoaded()
})

afterAll(async () => {
    if (madeTasks.length) await svc().from("tasks").delete().in("id", madeTasks)
    if (madeGroups.length) {
        await svc().from("committee_task_members").delete().in("committee_task_id", madeGroups)
        await svc().from("committee_tasks").delete().in("id", madeGroups)
    }
})

const newTask = async (extra = {}) => {
    const id = await makeTask({ loggedBy: ids.ordinary })
    madeTasks.push(id)
    if (Object.keys(extra).length) {
        const { error } = await svc().from("tasks").update(extra).eq("id", id)
        if (error) throw new Error(`Seeding a task: ${error.message}`)
    }
    return id
}

const taskRow = (id) =>
    svc().from("tasks").select("status, grade").eq("id", id).single().then((r) => r.data)

describe("an employee cannot review their own task", () => {
    const base = () => ({
        logged_by: ids.ordinary,
        task_description: `${MARKER} Review guard`,
        project_title: `${MARKER} Internal`,
    })

    it("refuses a task that is created already completed and graded", async () => {
        const ordinary = await clientFor("ordinary")
        const res = await tryInsert(ordinary, "tasks", { ...base(), status: "COMPLETED", grade: 5 })
        expect(res.ok).toBe(false)
        if (res.id) madeTasks.push(res.id)
    })

    it("accepts an ordinary new task", async () => {
        const ordinary = await clientFor("ordinary")
        const res = await tryInsert(ordinary, "tasks", { ...base(), status: "INCOMPLETE" })
        expect(res.ok).toBe(true)
        madeTasks.push(res.id)
    })

    it("refuses completing and grading their own task, and accepts submitting it", async () => {
        const ordinary = await clientFor("ordinary")
        const id = await newTask()

        const done = await tryUpdate(ordinary, "tasks", id, { status: "COMPLETED", grade: 5 })
        expect(done.ok).toBe(false)
        expect(done.code).toBe(RLS_VIOLATION)
        expect((await taskRow(id)).status).not.toBe("COMPLETED")

        const submitted = await tryUpdate(ordinary, "tasks", id, { status: "AWAITING APPROVAL" })
        expect(submitted.affected).toBe(1)
    })

    it("lets them resubmit a task that was not approved", async () => {
        const ordinary = await clientFor("ordinary")
        const id = await newTask({ status: "NOT APPROVED", grade: 2, evaluated_by: ids.head })

        const res = await tryUpdate(ordinary, "tasks", id, {
            status: "INCOMPLETE",
            grade: 0,
            evaluated_by: null,
            evaluated_at: null,
        })
        expect(res.affected).toBe(1)
    })

    it("refuses naming themselves the reviewer in the same write as completing and grading", async () => {
        const ordinary = await clientFor("ordinary")
        const id = await newTask()

        const res = await tryUpdate(ordinary, "tasks", id, {
            reported_to: ids.ordinary,
            status: "COMPLETED",
            grade: 5,
        })
        expect(res.ok).toBe(false)
        expect(res.code).toBe(RLS_VIOLATION)
    })

    it("refuses completing and grading after naming themselves the reviewer", async () => {
        const ordinary = await clientFor("ordinary")
        const id = await newTask()

        await tryUpdate(ordinary, "tasks", id, { reported_to: ids.ordinary })
        const res = await tryUpdate(ordinary, "tasks", id, { status: "COMPLETED", grade: 5 })
        expect(res.ok).toBe(false)
        expect(res.code).toBe(RLS_VIOLATION)
        expect((await taskRow(id)).status).not.toBe("COMPLETED")
    })

    it("lets the head of the same department review it", async () => {
        // Since #1529 the head grades through the task's Approval (its "grade" step), not by writing the task.
        const head = await clientFor("head")
        const id = await newTask({ status: "AWAITING APPROVAL" })

        const { error } = await head.rpc("approval_answer", {
            p_type: "task", p_record: id, p_step: "grade", p_answer: "approved", p_reason: null, p_detail: { grade: 4 },
        })
        expect(error).toBeNull()
        expect(await taskRow(id)).toMatchObject({ status: "COMPLETED", grade: 4 })
    })
})

describe("Group Task review fields", () => {
    // Made by the head, evaluated by a plain employee, two members, waiting for evaluation.
    const newGroup = async () => {
        const { taskId, memberRowId } = await makeGroupTask({ createdBy: ids.head, memberId: ids.outsider })
        madeGroups.push(taskId)
        const second = await svc()
            .from("committee_task_members")
            .insert({ committee_task_id: taskId, employee_id: ids.dealOwner, task_description: `${MARKER} Second` })
            .select("id")
            .single()
        if (second.error) throw new Error(`Seeding a member: ${second.error.message}`)
        const set = await svc()
            .from("committee_tasks")
            .update({ evaluator_id: ids.ordinary, status: "AWAITING_EVALUATION" })
            .eq("id", taskId)
        if (set.error) throw new Error(`Seeding a Group Task: ${set.error.message}`)
        return { taskId, members: [memberRowId, second.data.id] }
    }
    const groupRow = (id) =>
        svc().from("committee_tasks").select("status, hr_verified").eq("id", id).single().then((r) => r.data)
    const memberRows = (taskId) =>
        svc().from("committee_task_members").select("id, grade, rated_by").eq("committee_task_id", taskId)

    it("refuses a member writing their own grade", async () => {
        const { members } = await newGroup()
        const outsider = await clientFor("outsider")
        const res = await tryUpdate(outsider, "committee_task_members", members[0], { grade: 100 })
        expect(res.ok).toBe(false)
        expect(res.code).toBe(RLS_VIOLATION)
    })

    it("refuses a member marking the Group Task verified", async () => {
        const { taskId } = await newGroup()
        const outsider = await clientFor("outsider")
        const res = await tryUpdate(outsider, "committee_tasks", taskId, { status: "HR_VERIFIED", hr_verified: true })
        expect(res.ok).toBe(false)
        expect(res.code).toBe(RLS_VIOLATION)
        expect((await groupRow(taskId)).hr_verified).not.toBe(true)
    })

    it("lets the evaluator, a plain employee, rate every member in one step", async () => {
        const { taskId, members } = await newGroup()
        const ordinary = await clientFor("ordinary")

        const { error } = await rate(ordinary, taskId, members.map((member_id) => ({ member_id, grade: 90, grade_remarks: "ok" })))
        expect(error).toBeNull()

        const rows = (await memberRows(taskId)).data
        expect(rows.every((m) => m.grade === 90 && m.rated_by === ids.ordinary)).toBe(true)
        expect((await groupRow(taskId)).status).toBe("HR_PENDING")
    })

    it("refuses somebody who is not the evaluator, and changes nothing", async () => {
        const { taskId, members } = await newGroup()
        const outsider = await clientFor("outsider")

        const { error } = await rate(outsider, taskId, members.map((member_id) => ({ member_id, grade: 90 })))
        expect(error?.code).toBe(RLS_VIOLATION)

        expect((await memberRows(taskId)).data.every((m) => m.grade == null)).toBe(true)
        expect((await groupRow(taskId)).status).toBe("AWAITING_EVALUATION")
    })

    it("refuses a member of another Group Task and saves none of the ratings", async () => {
        const { taskId, members } = await newGroup()
        const other = await newGroup()
        const ordinary = await clientFor("ordinary")

        const { error } = await rate(ordinary, taskId, [
            { member_id: members[0], grade: 90 },
            { member_id: other.members[0], grade: 90 },
        ])
        expect(error).not.toBeNull()

        expect((await memberRows(taskId)).data.every((m) => m.grade == null)).toBe(true)
        expect((await groupRow(taskId)).status).toBe("AWAITING_EVALUATION")
    })

    // A plain Group Task: the support helpers have no Stage Action task, so this is not one.
    it("refuses a member naming themselves the creator", async () => {
        const { taskId } = await newGroup()
        const outsider = await clientFor("outsider")

        const res = await tryUpdate(outsider, "committee_tasks", taskId, { created_by: ids.outsider })
        expect(res.ok).toBe(false)
        expect(res.code).toBe(RLS_VIOLATION)
        const { data } = await svc().from("committee_tasks").select("created_by").eq("id", taskId).single()
        expect(data.created_by).toBe(ids.head)
    })

    it("refuses a rating list that is null and changes nothing", async () => {
        const { taskId } = await newGroup()
        const ordinary = await clientFor("ordinary")

        const { error } = await rate(ordinary, taskId, null)
        expect(error).not.toBeNull()
        expect((await groupRow(taskId)).status).toBe("AWAITING_EVALUATION")
    })

    // The read rule shows HR only the Group Tasks they are on (a Super Admin sees them all).
    it("lets HR verify a Group Task they are on through the engine, and refuses writing it directly (#1529)", async () => {
        const { taskId, members } = await newGroup()
        const added = await svc()
            .from("committee_task_members")
            .insert({ committee_task_id: taskId, employee_id: ids.hr, task_description: `${MARKER} HR` })
        if (added.error) throw new Error(`Seeding HR as a member: ${added.error.message}`)
        const ordinary = await clientFor("ordinary")
        expect((await rate(ordinary, taskId, members.map((member_id) => ({ member_id, grade: 4 })))).error).toBeNull()
        const hr = await clientFor("hr")

        const res = await tryUpdate(hr, "committee_tasks", taskId, {
            status: "HR_VERIFIED",
            hr_verified: true,
            hr_verified_at: new Date().toISOString(),
            hr_verified_by: ids.hr,
            hr_remarks: "Checked",
        })
        expect(res.ok).toBe(false)
        expect(res.code).toBe("AP403")
        expect((await groupRow(taskId)).hr_verified).not.toBe(true)

        const { error } = await hr.rpc("approval_answer", { p_type: "group_task", p_record: taskId, p_step: "verify", p_answer: "approved", p_reason: "Checked" })
        expect(error).toBeNull()
        expect((await groupRow(taskId)).hr_verified).toBe(true)
    })
})
