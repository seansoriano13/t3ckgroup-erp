/**
 * Issue #1840 (spec #1838, ADR 0037): the Due Date of a Group Task shows on the Calendar, to the people the
 * Group Task read rules let open it and nobody else.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER, makeGroupTask, makeSor } from "./support/rows.js"
import { ahead } from "./support/dates.js"

const svc = () => serviceClient()
// Relative dates: the database refuses an Activity filed more than a year ahead (#1087).
const at = (days, hour = 0, minute = 0) => new Date(Date.UTC(...ahead(days), hour, minute)).toISOString()
const day = (days) => at(days).slice(0, 10)
const FROM = day(250)
const TO = day(280)
const DUE = at(260, 15, 59) // 11:59 PM in Manila, the same day
let taskId
const taskIds = []
const sorIds = []
const activityIds = []

const setTask = async (patch, id = taskId) => {
    const { error } = await svc().from("committee_tasks").update(patch).eq("id", id)
    if (error) throw new Error(error.message)
}
const entries = async (who, from = FROM, to = TO) => {
    const { data, error } = await (await clientFor(who)).rpc("calendar_entries", { p_from: from, p_to: to, p_include_pending: false })
    if (error) throw new Error(`calendar_entries as ${who}: ${error.message}`)
    return data
}
const dueRows = async (who, id = taskId, from = FROM, to = TO) =>
    (await entries(who, from, to)).filter((r) => r.kind === "GROUP_TASK_DUE" && r.id === id)

beforeAll(async () => {
    await ensureCastLoaded()
    ;({ taskId } = await makeGroupTask({ createdBy: ids.head, memberId: ids.ordinary }))
    taskIds.push(taskId)
    await setTask({ evaluator_id: ids.dealOwner, due_date: DUE })
})

beforeEach(async () => {
    await setTask({ status: "ACTIVE", due_date: DUE })
})

afterAll(async () => {
    if (activityIds.length) {
        await svc().from("notifications").delete().in("reference_id", activityIds)
        await svc().from("meeting_requests").delete().in("id", activityIds)
    }
    await svc().from("committee_task_members").delete().in("committee_task_id", taskIds)
    await svc().from("committee_tasks").delete().in("id", taskIds)
    if (sorIds.length) await svc().from("sales_opportunities").delete().in("id", sorIds)
})

describe("who receives a Due Date", () => {
    it.each(["ordinary", "head", "dealOwner"])("gives a member, the creator and the Evaluator theirs (%s)", async (who) => {
        const rows = await dueRows(who)
        expect(rows).toHaveLength(1)
        expect(rows[0]).toMatchObject({ manila_date: day(260), all_day: true, employee: null })
        expect(rows[0].title).toBe(`${MARKER} Trade show stand`)
        expect(rows[0].details.task_status).toBe("ACTIVE")
        expect(rows[0].details.mine).toBe(true)
        expect(rows[0].details.members.map((m) => m.id)).toEqual([ids.ordinary])
        expect(rows[0].details.members[0].name).toBeTruthy()
    })

    it("gives someone who cannot open the task nothing", async () => {
        expect(await dueRows("outsider")).toHaveLength(0)
    })

    it("gives a Super Admin one they are not on, marked so", async () => {
        const rows = await dueRows("superAdmin")
        expect(rows).toHaveLength(1)
        expect(rows[0].details.mine).toBe(false)
    })

    it("gives HR one only while the task is at HR's step or verified", async () => {
        expect(await dueRows("hr")).toHaveLength(0)
        for (const status of ["HR_PENDING", "HR_VERIFIED"]) {
            await setTask({ status })
            const rows = await dueRows("hr")
            expect(rows).toHaveLength(1)
            expect(rows[0].details.mine).toBe(false)
        }
    })

    it("follows the read rule for a creator who cannot see the SOR the task is on", async () => {
        const sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
        sorIds.push(sorId)
        const made = await makeGroupTask({ createdBy: ids.outsider })
        taskIds.push(made.taskId)
        await setTask({ due_date: DUE, opportunity_id: sorId }, made.taskId)
        const opened = await (await clientFor("outsider")).from("committee_tasks").select("id").eq("id", made.taskId)
        expect(opened.data).toHaveLength(0)
        expect(await dueRows("outsider", made.taskId)).toHaveLength(0)
    })
})

describe("which tasks and which day", () => {
    it("hides a task on hold or cancelled, and keeps a finished one", async () => {
        for (const status of ["ON_HOLD", "CANCELLED"]) {
            await setTask({ status })
            expect(await dueRows("ordinary")).toHaveLength(0)
            expect(await dueRows("superAdmin")).toHaveLength(0)
        }
        await setTask({ status: "HR_VERIFIED" })
        expect((await dueRows("ordinary"))[0].details.task_status).toBe("HR_VERIFIED")
    })

    it("moves with the Due Date, on the Manila day", async () => {
        await setTask({ due_date: at(270, 17) }) // 1 AM the next day in Manila
        expect((await dueRows("ordinary")).map((r) => r.manila_date)).toEqual([day(271)])
        expect(await dueRows("ordinary", taskId, FROM, day(270))).toHaveLength(0)
    })

    it("gives none for a task with no Due Date", async () => {
        await setTask({ due_date: null })
        expect(await dueRows("ordinary", taskId, "1900-01-01", "2100-01-01")).toHaveLength(0)
    })

    it("sits beside the Activity added with Add to Calendar", async () => {
        const { data: id, error } = await (await clientFor("ordinary")).rpc("file_meeting_request", {
            p_venue_id: null,
            p_starts_at: at(257, 1),
            p_ends_at: at(257, 2),
            p_facilitator_id: ids.ordinary,
            p_purpose: "typed by the browser",
            p_guests: [],
            p_participant_ids: [ids.ordinary],
            p_activity_type: "GROUP_TASK",
            p_group_task_id: taskId,
        })
        if (error) throw new Error(error.message)
        activityIds.push(id)
        const mine = (await entries("ordinary")).filter((r) => r.id === taskId || r.details?.group_task_id === taskId)
        expect(mine.map((r) => r.kind).sort()).toEqual(["GROUP_TASK_DUE", "MEETING"])
    })
})
