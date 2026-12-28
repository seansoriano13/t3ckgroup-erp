/**
 * A Group Task's window buttons, as the people who press them: handing the rating to someone else
 * (group_task_change_evaluator() and the read rule for the heads the last reminder tells), sending a task to its
 * evaluator before everyone is done, and reopening one on hold. 20270202110000_group_task_hand_on_rating.sql
 *
 * Cast: head leads SALES; ordinary, support and dealOwner work there; hr made the task; outsider is in OPERATIONS.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"
import { clientFor, ensureCastLoaded, ids } from "./support/cast.js"
import { closeSql, serviceClient, sql } from "./support/stack.js"
import { purgeEngine } from "./support/approvalContract.js"
import { MARKER } from "./support/rows.js"

const svc = () => serviceClient()
const created = []

const seed = async ({ createdBy = "hr", evaluator = "ordinary", status = "AWAITING_EVALUATION", waitedDays = 1, reminders = 0 } = {}) => {
    const { data, error } = await svc().from("committee_tasks").insert({
        title: `${MARKER} Trade show stand`, created_by: ids[createdBy], evaluator_id: evaluator ? ids[evaluator] : null,
        auto_evaluation: true,
    }).select("id").single()
    if (error) throw new Error(error.message)
    created.push(data.id)
    const member = await svc().from("committee_task_members").insert({
        committee_task_id: data.id, employee_id: ids.support, task_description: `${MARKER} Build it`, status: "DONE",
    })
    if (member.error) throw new Error(member.error.message)
    const up = await svc().from("committee_tasks").update({
        status, evaluation_reminders_sent: reminders,
        awaiting_evaluation_at: new Date(Date.now() - waitedDays * 86_400_000).toISOString(),
    }).eq("id", data.id)
    if (up.error) throw new Error(up.error.message)
    return data.id
}
const handOn = async (who, id, to) =>
    (await clientFor(who)).rpc("group_task_change_evaluator", { p_group_task_id: id, p_evaluator_id: ids[to] })
const evaluatorOf = async (id) => (await svc().from("committee_tasks").select("evaluator_id").eq("id", id).single()).data.evaluator_id
const canOpen = async (who, id) => {
    const c = await clientFor(who)
    const { data } = await c.from("committee_tasks").select("id, members:committee_task_members(id)").eq("id", id)
    return data?.length === 1 && data[0].members.length === 1
}
const noticesTo = async (who, id) =>
    (await svc().from("notifications").select("type, message, sender_id").eq("reference_id", id).eq("recipient_id", ids[who])
        .eq("title", "You now rate a group task")).data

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

describe("handing a Group Task's rating on", () => {
    it("lets a head who only rates it hand it on, and it waits for the new evaluator", async () => {
        const id = await seed({ evaluator: "head" })
        const { error } = await handOn("head", id, "outsider")

        expect(error).toBeNull()
        expect(await evaluatorOf(id)).toBe(ids.outsider)
        const waiting = async (who) =>
            ((await (await clientFor(who)).rpc("approval_waiting_for_me", { p_type: "group_task" })).data ?? []).some((r) => r.record_id === id)
        expect(await waiting("outsider")).toBe(true)
        expect(await waiting("head")).toBe(false)
        expect(await canOpen("head", id)).toBe(false)
    })

    it("lets the creator hand it on, even one who is not a manager", async () => {
        const id = await seed({ createdBy: "dealOwner", evaluator: null })
        expect((await handOn("dealOwner", id, "ordinary")).error).toBeNull()
        expect(await evaluatorOf(id)).toBe(ids.ordinary)
    })

    it("writes one history line with both names, and tells the new evaluator", async () => {
        const id = await seed({ evaluator: "head" })
        await handOn("head", id, "ordinary")

        const { data: lines } = await svc().from("committee_task_activity").select("type, content").eq("task_id", id)
            .contains("metadata", { event: "EVALUATOR_CHANGED" })
        expect(lines).toEqual([{ type: "SYSTEM", content: "Department Head changed the evaluator from Department Head to Ordinary Employee." }])
        const { data: logs } = await svc().from("committee_task_logs").select("actor_id, details").eq("committee_task_id", id).eq("action", "TASK_UPDATED")
        expect(logs).toEqual([{ actor_id: ids.head, details: { old: { evaluator_id: ids.head }, new: { evaluator_id: ids.ordinary } } }])
        const notices = await noticesTo("ordinary", id)
        expect(notices).toHaveLength(1)
        expect(notices[0]).toMatchObject({ type: "GROUP_TASK_AWAITING_EVALUATION", sender_id: ids.head })
        expect(notices[0].message).toContain("waiting for you to rate it")
    })

    it("changes nothing when the same person is picked again", async () => {
        const id = await seed({ evaluator: "head" })
        expect((await handOn("head", id, "head")).error).toBeNull()
        expect((await svc().from("committee_task_logs").select("id").eq("committee_task_id", id).eq("action", "TASK_UPDATED")).data).toEqual([])
    })

    it("refuses an evaluator who is neither the creator nor a manager, a member, and a head who is not on it", async () => {
        const id = await seed()
        expect((await handOn("ordinary", id, "dealOwner")).error?.code).toBe("42501")
        expect((await handOn("support", id, "dealOwner")).error?.code).toBe("42501")
        expect((await handOn("head", id, "dealOwner")).error?.message).toMatch(/can no longer open it/)
        expect((await handOn("outsider", id, "dealOwner")).error?.message).toMatch(/can no longer open it/)
        expect(await evaluatorOf(id)).toBe(ids.ordinary)
    })

    it("refuses someone who has left, and a task that is already verified", async () => {
        const id = await seed({ evaluator: "head" })
        expect((await handOn("head", id, "deleted")).error?.message).toMatch(/Pick who will evaluate/)
        const done = await seed({ evaluator: "head", status: "HR_VERIFIED" })
        expect((await handOn("head", done, "ordinary")).error?.message).toMatch(/can no longer be changed/)
    })
})

describe("the heads who are told a rating is late", () => {
    it("can open it from the day they are told, and hand it on", async () => {
        const id = await seed({ waitedDays: 13, reminders: 3 })
        expect(await canOpen("head", id)).toBe(false)

        await sql().query("select public.send_group_task_evaluation_reminders()")
        const { data: told } = await svc().from("notifications").select("title").eq("reference_id", id).eq("recipient_id", ids.head)
        expect(told).toEqual([{ title: "Group task is still not rated" }])
        expect(await canOpen("head", id)).toBe(true)

        expect((await handOn("head", id, "dealOwner")).error).toBeNull()
        expect(await evaluatorOf(id)).toBe(ids.dealOwner)
    })

    it("stays closed to everyone else, and closes again once it is rated", async () => {
        const id = await seed({ waitedDays: 13, reminders: 4 })
        expect(await canOpen("dealOwner", id)).toBe(false) // same department, not a head
        expect(await canOpen("outsider", id)).toBe(false)
        await svc().from("committee_tasks").update({ status: "HR_PENDING" }).eq("id", id)
        expect(await canOpen("head", id)).toBe(false)
    })

    it("is closed to a head of another department", async () => {
        const id = await seed({ evaluator: "outsider", waitedDays: 13, reminders: 4 })
        expect(await canOpen("head", id)).toBe(false)
    })
})

describe("a task sent to its evaluator before everyone is done", () => {
    it("waits for the evaluator, who can rate the member who did not finish", async () => {
        const id = await seed({ evaluator: "head", status: "ACTIVE" })
        const { data: member } = await svc().from("committee_task_members").update({ status: "PENDING" }).eq("committee_task_id", id).select("id").single()

        const sent = await (await clientFor("head")).from("committee_tasks")
            .update({ status: "AWAITING_EVALUATION", awaiting_evaluation_at: new Date().toISOString() }).eq("id", id).eq("status", "ACTIVE").select("id")
        expect(sent.error).toBeNull()
        expect(sent.data).toHaveLength(1)

        const rated = await (await clientFor("head")).rpc("approval_answer", {
            p_type: "group_task", p_record: id, p_step: "rate", p_answer: "approved",
            p_detail: { ratings: [{ member_id: member.id, grade: 2, grade_remarks: "Not finished" }] },
        })
        expect(rated.error).toBeNull()
        expect((await svc().from("committee_tasks").select("status").eq("id", id).single()).data.status).toBe("HR_PENDING")
    })
})

describe("reopening a task on hold", () => {
    const hold = async (createdBy) => {
        const id = await seed({ createdBy, evaluator: "hr", status: "ACTIVE" })
        const { error } = await svc().from("committee_tasks").update({ status: "ON_HOLD", held_at: new Date().toISOString(), held_prev_status: "ACTIVE" }).eq("id", id)
        if (error) throw new Error(error.message)
        return id
    }
    const reopen = async (who, id) => (await clientFor(who)).rpc("group_task_reopen", { p_group_task_id: id })

    it("lets a head of the creator's department reopen it, and then it is out of that head's reach", async () => {
        const id = await hold("ordinary")
        expect(await canOpen("head", id)).toBe(true)
        expect((await reopen("head", id)).error).toBeNull()
        expect((await svc().from("committee_tasks").select("status").eq("id", id).single()).data.status).toBe("ACTIVE")
        expect(await canOpen("head", id)).toBe(false)
    })

    it("refuses a member, and a head of another department", async () => {
        const id = await hold("outsider")
        expect((await reopen("support", id)).error?.code).toBe("42501")
        expect((await reopen("head", id)).error?.code).toBe("42501")
    })
})
