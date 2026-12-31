/**
 * Changing a Group Task's members while someone else changes the task: group_task_add_member(),
 * group_task_set_member_status() and group_task_remove_member() lock the task first, so the second change sees what
 * the first left. A Super Admin can be a member like anyone else.
 * 20270209100000_group_task_member_changes_one_at_a_time.sql
 *
 * Cast: head made the task; ordinary, support and superAdmin are put on it; outsider is not.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"
import { clientFor, ensureCastLoaded, ids } from "./support/cast.js"
import { closeSql, serviceClient, sql } from "./support/stack.js"
import { purgeEngine } from "./support/approvalContract.js"
import { MARKER } from "./support/rows.js"

const svc = () => serviceClient()
const created = []

const seed = async (members = {}) => {
    const { data, error } = await svc().from("committee_tasks").insert({
        title: `${MARKER} Stock count`, created_by: ids.head, evaluator_id: ids.head, auto_evaluation: true,
    }).select("id").single()
    if (error) throw new Error(error.message)
    created.push(data.id)
    const parts = {}
    for (const [who, status] of Object.entries(members)) {
        const m = await svc().from("committee_task_members").insert({
            committee_task_id: data.id, employee_id: ids[who], task_description: `${MARKER} part`, status,
        }).select("id").single()
        if (m.error) throw new Error(m.error.message)
        parts[who] = m.data.id
    }
    return { id: data.id, parts }
}
const setStatus = async (id, status) => {
    const { error } = await svc().from("committee_tasks").update({ status }).eq("id", id)
    if (error) throw new Error(error.message)
}
const statusOf = async (id) => (await svc().from("committee_tasks").select("status").eq("id", id).single()).data.status
const membersOf = async (id) =>
    (await svc().from("committee_task_members").select("employee_id, status").eq("committee_task_id", id)).data
const add = async (as, id, who, seen = null) =>
    (await clientFor(as)).rpc("group_task_add_member", {
        p_group_task_id: id, p_employee_id: ids[who], p_task_description: `${MARKER} part`, p_seen_status: seen,
    })
const mark = async (as, part, status) =>
    (await clientFor(as)).rpc("group_task_set_member_status", { p_member_id: part, p_status: status })
const remove = async (as, id, part) =>
    (await clientFor(as)).rpc("group_task_remove_member", { p_group_task_id: id, p_member_id: part })

/** Holds the task's row, starts `change`, does `meanwhile` in the holding transaction, then lets go. */
const whileHeld = async (id, change, meanwhile) => {
    const holder = await sql().connect()
    try {
        await holder.query("begin")
        await holder.query("select 1 from public.committee_tasks where id = $1 for update", [id])
        const waiting = change()
        await new Promise((r) => setTimeout(r, 400))
        await meanwhile(holder)
        await holder.query("commit")
        return await waiting
    } catch (err) {
        await holder.query("rollback").catch(() => {})
        throw err
    } finally {
        holder.release()
    }
}

beforeAll(async () => {
    await ensureCastLoaded()
})
afterEach(async () => {
    const ours = created.splice(0)
    if (!ours.length) return
    await svc().from("notifications").delete().in("reference_id", ours)
    await svc().from("committee_task_activity").delete().in("task_id", ours)
    await svc().from("committee_task_logs").delete().in("committee_task_id", ours)
    await svc().from("committee_task_members").delete().in("committee_task_id", ours)
    await svc().from("committee_tasks").delete().in("id", ours)
    await purgeEngine("group_task")
})
afterAll(closeSql)

describe("a Super Admin as a member", () => {
    it("is added by a head, does their part, and takes it back", async () => {
        const { id } = await seed()
        const { data, error } = await add("head", id, "superAdmin")
        expect(error).toBeNull()
        expect((await mark("superAdmin", data.member_id, "DONE")).data).toEqual({ changed: true, moved_to: "AWAITING_EVALUATION" })
        expect((await mark("superAdmin", data.member_id, "PENDING")).data).toEqual({ changed: true, moved_to: "ACTIVE" })
        expect(await statusOf(id)).toBe("ACTIVE")
    })
})

describe("two changes at the same moment", () => {
    it("adds the same person once", async () => {
        const { id } = await seed()
        const answers = await Promise.all([add("head", id, "ordinary"), add("superAdmin", id, "ordinary")])
        expect(answers.filter((a) => !a.error)).toHaveLength(1)
        expect(answers.find((a) => a.error).error.message).toBe("This person is already on the Group Task.")
        expect(await membersOf(id)).toHaveLength(1)
    })

    it("sends the task to its evaluator when the last two members finish together", async () => {
        const { id, parts } = await seed({ ordinary: "PENDING", support: "PENDING" })
        const answers = await Promise.all([mark("ordinary", parts.ordinary, "DONE"), mark("support", parts.support, "DONE")])
        expect(answers.map((a) => a.error)).toEqual([null, null])
        expect(answers.map((a) => a.data.moved_to).filter(Boolean)).toEqual(["AWAITING_EVALUATION"])
        expect(await statusOf(id)).toBe("AWAITING_EVALUATION")
    })

    it("does not undo a verification that lands while a member is being added", async () => {
        const { id } = await seed({ ordinary: "DONE" })
        await setStatus(id, "HR_PENDING")
        const answer = await whileHeld(id, () => add("head", id, "support", "HR_PENDING"), (holder) =>
            holder.query("update public.committee_tasks set status = 'HR_VERIFIED', hr_verified = true where id = $1", [id]))
        expect(answer.error.message).toMatch(/rated or verified while you had it open/)
        expect(await statusOf(id)).toBe("HR_VERIFIED")
        expect(await membersOf(id)).toHaveLength(1)
    })

    it("does not bring a cancelled task back when a member takes their part back", async () => {
        const { id, parts } = await seed({ ordinary: "DONE" })
        await setStatus(id, "AWAITING_EVALUATION")
        const answer = await whileHeld(id, () => mark("ordinary", parts.ordinary, "PENDING"), (holder) =>
            holder.query("update public.committee_tasks set status = 'CANCELLED' where id = $1", [id]))
        expect(answer.error.message).toMatch(/no longer open for work/)
        expect(await statusOf(id)).toBe("CANCELLED")
        expect((await membersOf(id))[0].status).toBe("DONE")
    })

    it("lets a rating and a new member both finish, one after the other", async () => {
        const { id, parts } = await seed({ ordinary: "DONE" })
        await setStatus(id, "AWAITING_EVALUATION")
        const rate = async () => (await clientFor("head")).rpc("approval_answer", {
            p_type: "group_task", p_record: id, p_step: "rate", p_answer: "approved",
            p_detail: { ratings: [{ member_id: parts.ordinary, grade: 4 }] },
        })
        const [rated, added] = await Promise.all([rate(), add("superAdmin", id, "support", "AWAITING_EVALUATION")])
        // Whoever was second is told why; neither is ended by the other, and the status fits who won.
        expect([rated, added].filter((a) => !a.error)).toHaveLength(1)
        expect([rated, added].map((a) => a.error?.code)).not.toContain("40P01")
        expect(await statusOf(id)).toBe(rated.error ? "ACTIVE" : "HR_PENDING")
        expect(await membersOf(id)).toHaveLength(rated.error ? 2 : 1)
    })
})

describe("who may do it stays the same", () => {
    it("refuses an outsider, and a member adding someone", async () => {
        const { id, parts } = await seed({ ordinary: "PENDING" })
        expect((await add("outsider", id, "support")).error).not.toBeNull()
        expect((await add("ordinary", id, "support")).error).not.toBeNull()
        expect((await mark("outsider", parts.ordinary, "DONE")).error).not.toBeNull()
        expect((await remove("ordinary", id, parts.ordinary)).error.message).toMatch(/This member wasn't removed/)
        expect(await membersOf(id)).toEqual([{ employee_id: ids.ordinary, status: "PENDING" }])
    })

    it("lets the creator remove the last unfinished member, which sends the task on", async () => {
        const { id, parts } = await seed({ ordinary: "DONE", support: "PENDING" })
        expect((await remove("head", id, parts.support)).data).toEqual({ moved_to: "AWAITING_EVALUATION" })
        expect(await statusOf(id)).toBe("AWAITING_EVALUATION")
    })
})
