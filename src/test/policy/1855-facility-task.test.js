/**
 * #1855 (spec #782): the app makes the day's cleaning task from the ticks.
 *
 *   one task per person per Manila day, from the first tick, kept up to date by ticks and undos
 *   submitted when the day's list is finished, or by the end-of-day function
 *   the head is told once, at submission, and grades it like any task; HR verifies
 *   once graded, ticks change nothing
 *
 * Rooms here are invented. The seeded areas are switched off while this file runs, so a day can be finished.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"

const rows = async (text, params) => (await sql().query(text, params)).rows
const PEOPLE = ["logistics", "warehouse"]
let groupId
let today
let yesterday
let seeded
let before
let roomA
let roomB
let roomC

const rpc = async (who, name, args) => {
    const { data, error } = await (await clientFor(who)).rpc(name, args)
    if (error) return { ok: false, code: error.code, message: error.message }
    return { ok: true, data }
}
const mustRpc = async (who, name, args) => {
    const answer = await rpc(who, name, args)
    if (!answer.ok) throw new Error(`${name}: ${answer.message}`)
    return answer.data
}
const tick = (who, area, date = today) => mustRpc(who, "facilities_tick", { p_area: area, p_date: date })
const untick = (who, area, date = today) => mustRpc(who, "facilities_untick", { p_area: area, p_date: date })
const closeDay = () => sql().query(`select public.facilities_close_day()`)

const tasksOf = (who) =>
    rows(`select *, facility_date::text as day from public.tasks where logged_by = $1 and facility_date is not null order by facility_date`, [ids[who]])
const taskOf = async (who) => (await tasksOf(who)).find((t) => t.day === today)
const lines = async (id) => (await rows(`select content, metadata from public.task_activity where task_id = $1 order by created_at, id`, [id]))
const notices = (id) => rows(`select recipient_id, sender_id, type, message from public.notifications where reference_id = $1 order by created_at`, [id])
const approvals = (id) => rows(`select state, round from public.approvals where type_key = 'task' and record_id = $1 order by round`, [id])
/** A row as the tick function writes it, for a day or a time the function will not take. */
const seedDay = (area, date, who, at = null) =>
    sql().query(
        `insert into public.facility_area_days (area_id, work_date, status, done_by, done_at) values ($1, $2, 'clean', $3, coalesce($4::timestamptz, now()))`,
        [area, date, ids[who], at],
    )

async function cleanUp() {
    const areas = `select id from public.facility_areas where name like 'Test %'`
    await sql().query(`delete from public.facility_events where area_id in (${areas})`)
    await sql().query(`delete from public.facility_areas where name like 'Test %'`)
    const tasks = `select id from public.tasks where facility_date is not null`
    await sql().query(`delete from public.notifications where reference_id in (select id::text from public.tasks where facility_date is not null)`)
    await sql().query(`delete from public.approval_answers where approval_id in (select id from public.approvals where record_id in (${tasks}))`)
    await sql().query(`delete from public.approvals where record_id in (${tasks})`)
    await sql().query(`delete from public.task_activity where task_id in (${tasks})`)
    await sql().query(`delete from public.tasks where facility_date is not null`)
}

const addArea = async (name) => mustRpc("hr", "facility_area_save", { p_id: null, p_name: name, p_floor: null, p_weekdays: null, p_map_room: null })

beforeAll(async () => {
    await ensureCastLoaded()
    const { data } = await serviceClient().from("access_groups").select("id").eq("key", "facilities").single()
    groupId = data.id
    for (const who of PEOPLE) await mustRpc("hr", "access_add_member", { p_employee: ids[who], p_group: groupId })
    today = await mustRpc("ordinary", "facilities_today")
    ;[{ yesterday }] = await rows(`select ($1::date - 1)::text as yesterday`, [today])
    before = await rows(`select id, department, sub_department from public.employees where id = any($1::uuid[])`, [PEOPLE.map((p) => ids[p])])
    // `logistics` has one head (the NGO sub-department head); `warehouse` has none.
    await sql().query(`update public.employees set department = 'SALES', sub_department = 'NGO' where id = $1`, [ids.logistics])
    await cleanUp()
    seeded = (await rows(`update public.facility_areas set active = false where active and name not like 'Test %' returning id`)).map((r) => r.id)
})

beforeEach(async () => {
    await cleanUp()
    roomA = await addArea("Test Room A")
    roomB = await addArea("Test Room B")
    roomC = await addArea("Test Room C")
})

afterAll(async () => {
    await cleanUp()
    await sql().query(`update public.facility_areas set active = true where id = any($1::uuid[])`, [seeded])
    for (const e of before) await sql().query(`update public.employees set department = $2, sub_department = $3 where id = $1`, [e.id, e.department, e.sub_department])
    for (const who of PEOPLE) await mustRpc("hr", "access_remove_member", { p_employee: ids[who], p_group: groupId })
})

describe("the day's task", () => {
    it("starts at the first tick, and says what is done and what is left", async () => {
        await tick("logistics", roomB)
        const [task, ...more] = await tasksOf("logistics")
        expect(more).toEqual([])
        expect(task).toMatchObject({
            day: today,
            category_id: "CLEAN UP",
            priority: "LOW",
            status: "INCOMPLETE",
            reported_to: ids.subHead,
            task_description: "Cleaned: Test Room B.\nNot done: Test Room A, Test Room C.",
        })
        const [{ done_at }] = await rows(`select done_at from public.facility_area_days where area_id = $1`, [roomB])
        expect(task.start_at).toEqual(done_at)
        expect(task.end_at).toEqual(done_at)
        expect(await lines(task.id)).toEqual([
            {
                content: "Task submitted by Logistics Staff. Reported to: Sub Department Head.",
                metadata: { event: "TASK_CREATED", submittedById: ids.logistics, submittedByName: "Logistics Staff", reportedToId: ids.subHead },
            },
        ])
        // Nobody is told while the day runs, and no Approval is open.
        expect(await notices(task.id)).toEqual([])
        expect(await approvals(task.id)).toEqual([])
    })

    it("follows later ticks and undos, with the first and last tick as start and end", async () => {
        await seedDay(roomA, today, "logistics", "2001-01-01T01:00:00Z")
        await seedDay(roomB, today, "logistics", "2001-01-01T02:00:00Z")
        let task = await taskOf("logistics")
        expect(task.task_description).toBe("Cleaned: Test Room A, Test Room B.\nNot done: Test Room C.")
        expect(task.start_at.toISOString()).toBe("2001-01-01T01:00:00.000Z")
        expect(task.end_at.toISOString()).toBe("2001-01-01T02:00:00.000Z")

        await untick("logistics", roomA)
        task = await taskOf("logistics")
        expect(task.task_description).toBe("Cleaned: Test Room B.\nNot done: Test Room A, Test Room C.")
        expect(task.start_at.toISOString()).toBe("2001-01-01T02:00:00.000Z")
    })

    it("names skipped areas with their reason, in list order by floor", async () => {
        await mustRpc("hr", "facility_area_save", { p_id: roomC, p_name: "Test Room C", p_floor: 1, p_weekdays: null, p_map_room: null })
        await sql().query(
            `insert into public.facility_area_days (area_id, work_date, status, done_by, skip_reason) values ($1, $2, 'skipped', $3, 'In use')`,
            [roomB, today, ids.logistics],
        )
        await tick("logistics", roomA)
        expect((await taskOf("logistics")).task_description).toBe("Cleaned: Test Room A.\nSkipped: Test Room B (In use).\nNot done: Test Room C.")
        await tick("logistics", roomB)
        expect((await taskOf("logistics")).task_description).toBe("Cleaned: Test Room A, Test Room B.\nNot done: Test Room C.")
    })

    it("is one per person, and each person's lists what is left by anyone", async () => {
        await tick("logistics", roomA)
        await tick("warehouse", roomB)
        await tick("logistics", roomA)
        expect((await tasksOf("logistics")).map((t) => t.task_description)).toEqual(["Cleaned: Test Room A.\nNot done: Test Room C."])
        const warehouse = await tasksOf("warehouse")
        expect(warehouse.map((t) => t.task_description)).toEqual(["Cleaned: Test Room B.\nNot done: Test Room C."])
        expect(warehouse[0].reported_to).toBeNull()
    })

    it("is still one when two ticks arrive together", async () => {
        const claims = async (who) => {
            const [e] = await rows(`select email from public.employees where id = $1`, [ids[who]])
            return JSON.stringify({ sub: ids[who], email: e.email, role: "authenticated" })
        }
        /** A second connection, signed in as `who`, inside a transaction of its own. */
        const open = async (who) => {
            const c = await sql().connect()
            await c.query("begin")
            await c.query("select set_config('request.jwt.claims', $1, true)", [await claims(who)])
            await c.query("set local role authenticated")
            return c
        }
        const run = async (who, first, second) => {
            const one = await open(who)
            const two = await open(who)
            try {
                await one.query("select public.facilities_tick($1, $2)", [first, today])
                const waiting = two.query("select public.facilities_tick($1, $2)", [second, today])
                await new Promise((r) => setTimeout(r, 300))
                await one.query("commit")
                await waiting
                await two.query("commit")
            } finally {
                for (const c of [one, two]) {
                    await c.query("rollback").catch(() => {})
                    c.release()
                }
            }
        }
        await run("logistics", roomA, roomB)
        expect((await tasksOf("logistics")).map((t) => t.task_description)).toEqual(["Cleaned: Test Room A, Test Room B.\nNot done: Test Room C."])

        // The second tick also sees the first, so the last two areas together finish the day.
        await cleanUp()
        roomA = await addArea("Test Room A")
        roomB = await addArea("Test Room B")
        await run("logistics", roomA, roomB)
        expect((await taskOf("logistics")).status).toBe("AWAITING APPROVAL")
    })

    it("leaves every list when every tick is undone, and the same task comes back", async () => {
        await tick("logistics", roomA)
        const { id } = await taskOf("logistics")
        await untick("logistics", roomA)
        expect((await taskOf("logistics")).status).toBe("DELETED")
        expect(await approvals(id)).toEqual([])

        await tick("logistics", roomB)
        expect(await taskOf("logistics")).toMatchObject({ id, status: "INCOMPLETE", task_description: "Cleaned: Test Room B.\nNot done: Test Room A, Test Room C." })
        expect((await lines(id)).map((l) => l.content.split(".")[0])).toEqual([
            "Task submitted by Logistics Staff", "Task removed: all of its work was undone", "Task brought back by new work",
        ])
        expect(await notices(id)).toEqual([])
    })

    it("is not made by a day with no ticks", async () => {
        await untick("logistics", roomA)
        await closeDay()
        expect(await tasksOf("logistics")).toEqual([])
    })
})

describe("going to grading", () => {
    const finish = async () => {
        for (const room of [roomA, roomB, roomC]) await tick("logistics", room)
    }

    it("happens when the list is finished, for everyone's task, and tells the head once", async () => {
        await tick("warehouse", roomA)
        await tick("logistics", roomB)
        await tick("logistics", roomC)
        const task = await taskOf("logistics")
        expect(task.status).toBe("AWAITING APPROVAL")
        expect((await taskOf("warehouse")).status).toBe("AWAITING APPROVAL")
        expect(await notices(task.id)).toEqual([
            {
                recipient_id: ids.subHead,
                sender_id: ids.logistics,
                type: "TASK_AWAITING_APPROVAL",
                message: 'Logistics Staff has submitted a task for your approval: "Cleaned: Test Room B, Test Roo...".',
            },
        ])
        expect(await approvals(task.id)).toEqual([{ state: "waiting", round: 1 }])
        expect((await lines(task.id)).at(-1)).toEqual({
            content: "Logistics Staff submitted task for review.",
            metadata: { event: "STATUS_CHANGE", old_status: "INCOMPLETE", new_status: "AWAITING APPROVAL" },
        })
    })

    it("stays submitted through an undo, and keeps being updated", async () => {
        await finish()
        const { id } = await taskOf("logistics")
        await untick("logistics", roomA)
        expect(await taskOf("logistics")).toMatchObject({ status: "AWAITING APPROVAL", task_description: "Cleaned: Test Room B, Test Room C.\nNot done: Test Room A." })
        await tick("logistics", roomA)
        expect(await notices(id)).toHaveLength(1)
    })

    it("tells the head no second time when a submitted task is undone and ticked again", async () => {
        await finish()
        const { id } = await taskOf("logistics")
        for (const room of [roomA, roomB, roomC]) await untick("logistics", room)
        expect((await taskOf("logistics")).status).toBe("DELETED")
        expect(await approvals(id)).toEqual([{ state: "cancelled", round: 1 }])
        await tick("logistics", roomA)
        expect((await taskOf("logistics")).status).toBe("AWAITING APPROVAL")
        expect(await approvals(id)).toEqual([{ state: "waiting", round: 1 }])
        expect(await notices(id)).toHaveLength(1)
    })

    it("happens for yesterday's unfinished task at the end of the day, once however often it runs", async () => {
        await seedDay(roomA, yesterday, "logistics")
        await tick("logistics", roomB)
        const [old, running] = await tasksOf("logistics")
        expect([old.day, old.status, running.status]).toEqual([yesterday, "INCOMPLETE", "INCOMPLETE"])

        await closeDay()
        await closeDay()
        expect((await tasksOf("logistics")).map((t) => t.status)).toEqual(["AWAITING APPROVAL", "INCOMPLETE"])
        expect(await notices(old.id)).toHaveLength(1)
        expect((await lines(old.id)).filter((l) => l.metadata.event === "STATUS_CHANGE")).toHaveLength(1)
        expect(await approvals(old.id)).toHaveLength(1)
        expect(await notices(running.id)).toEqual([])
    })

    it("is closed by the server alone", async () => {
        for (const who of ["logistics", "superAdmin"]) expect((await rpc(who, "facilities_close_day")).code).toBe("42501")
    })

    it("is graded by the head and verified by HR through the Approval, then ticks change nothing", async () => {
        await finish()
        const { id } = await taskOf("logistics")
        const answer = (who, step, detail = {}) =>
            mustRpc(who, "approval_answer", { p_type: "task", p_record: id, p_step: step, p_answer: "approved", p_reason: null, p_detail: detail })
        await answer("subHead", "grade", { grade: 4 })
        const graded = await taskOf("logistics")
        expect(graded).toMatchObject({ status: "COMPLETED", grade: 4, evaluated_by: ids.subHead })

        await untick("logistics", roomA)
        await tick("warehouse", roomA)
        expect(await taskOf("logistics")).toEqual(graded)

        await answer("hr", "verify")
        expect(await taskOf("logistics")).toMatchObject({ status: "COMPLETED", hr_verified: true })
        const verified = await taskOf("logistics")
        for (const room of [roomB, roomC]) await untick("logistics", room)
        expect(await taskOf("logistics")).toEqual(verified)
    })
})

describe("what does not stop a tick", () => {
    it("a missing Category is put back", async () => {
        await sql().query(`delete from public.categories where category_id = 'CLEAN UP'`)
        await tick("logistics", roomA)
        expect(await rows(`select description, department, sub_department from public.categories where category_id = 'CLEAN UP'`)).toEqual([
            { description: "CLEAN", department: "OPERATIONS", sub_department: "FACILITIES MGMT" },
        ])
        expect((await taskOf("logistics")).category_id).toBe("CLEAN UP")
    })

    it("two heads: the head of the person's last cleaning task, while that head is still here", async () => {
        await seedDay(roomA, yesterday, "warehouse")
        await sql().query(`update public.tasks set reported_to = $1 where logged_by = $2`, [ids.head, ids.warehouse])
        await tick("warehouse", roomA)
        expect((await taskOf("warehouse")).reported_to).toBe(ids.head)

        await cleanUp()
        roomA = await addArea("Test Room A")
        await seedDay(roomA, yesterday, "warehouse")
        await sql().query(`update public.tasks set reported_to = $1 where logged_by = $2`, [ids.deleted, ids.warehouse])
        await tick("warehouse", roomA)
        expect((await taskOf("warehouse")).reported_to).toBeNull()
    })

    it("a deleted employee's area can be undone and ticked by someone else", async () => {
        await seedDay(roomA, today, "deleted")
        expect(await tasksOf("deleted")).toEqual([])
        await untick("logistics", roomA)
        await tick("logistics", roomA)
        expect((await tasksOf("logistics")).length).toBe(1)
    })

    it("a task deleted by hand comes back, still running, only with that person's next tick", async () => {
        await tick("logistics", roomA)
        const { id } = await taskOf("logistics")
        const gone = await (await clientFor("logistics")).from("tasks").update({ status: "DELETED" }).eq("id", id)
        expect(gone.error).toBeNull()
        await tick("warehouse", roomB)
        expect((await taskOf("logistics")).status).toBe("DELETED")

        await untick("logistics", roomA)
        await tick("logistics", roomA)
        expect((await taskOf("logistics")).status).toBe("INCOMPLETE")
        expect(await notices(id)).toEqual([])
        await tick("logistics", roomC)
        expect((await taskOf("logistics")).status).toBe("AWAITING APPROVAL")
        expect((await notices(id)).map((n) => n.recipient_id)).toEqual([ids.subHead])
        expect(await approvals(id)).toEqual([{ state: "waiting", round: 1 }])
    })
})

describe("the person's own tasks", () => {
    it("can still be logged by hand, and nobody signed in sets the day of a task", async () => {
        await tick("logistics", roomA)
        const client = await clientFor("logistics")
        const insert = (extra) =>
            client.from("tasks").insert({ logged_by: ids.logistics, category_id: "CLEAN UP", task_description: "Errand", status: "INCOMPLETE", ...extra }).select("id").single()
        const own = await insert({})
        expect(own.error).toBeNull()
        expect((await insert({ facility_date: yesterday })).error?.code).toBe("42501")
        expect((await client.from("tasks").update({ facility_date: today }).eq("id", own.data.id)).error?.code).toBe("42501")
        const { id } = await taskOf("logistics")
        expect((await client.from("tasks").update({ facility_date: null }).eq("id", id)).error?.code).toBe("42501")
        expect((await client.from("tasks").update({ priority: "HIGH" }).eq("id", id)).error).toBeNull()
        await sql().query(`delete from public.notifications where reference_id = $1`, [own.data.id])
        await sql().query(`delete from public.approvals where record_id = $1`, [own.data.id])
        await sql().query(`delete from public.task_activity where task_id = $1`, [own.data.id])
        await sql().query(`delete from public.tasks where id = $1`, [own.data.id])
    })
})
