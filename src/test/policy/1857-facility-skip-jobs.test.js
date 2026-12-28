/**
 * #1857 (spec #782): skip an area for the day, and log an extra job.
 *
 *   only the Facilities right skips or logs a job, and only for today in Manila
 *   a skipped area counts as handled, keeps its reason, and can still be ticked
 *   an extra job is its own person's, until that day's task is graded
 *   the daily task lists both; a day with only jobs makes a task, one with only skips does not
 *
 * Rooms here are invented. The seeded areas are switched off while this file runs, so a day can be finished.
 */
import fs from "node:fs"
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"

const MIGRATION = "supabase/migrations/20270201130000_1857_facility_skip_jobs.sql"
const PEOPLE = ["logistics", "warehouse"]
const rows = async (text, params) => (await sql().query(text, params)).rows
let groupId
let today
let yesterday
let seeded
let before
let roomA
let roomB

const rpc = async (who, name, args) => {
    const client = who === "anon" ? anonymousClient() : await clientFor(who)
    const { data, error } = await client.rpc(name, args)
    if (error) return { ok: false, code: error.code, message: error.message }
    return { ok: true, data }
}
const mustRpc = async (who, name, args) => {
    const answer = await rpc(who, name, args)
    if (!answer.ok) throw new Error(`${name}: ${answer.message}`)
    return answer.data
}
const tick = (who, area) => mustRpc(who, "facilities_tick", { p_area: area, p_date: today })
const untick = (who, area) => mustRpc(who, "facilities_untick", { p_area: area, p_date: today })
const skip = (who, area, reason = null, date = today) => rpc(who, "facilities_skip", { p_area: area, p_date: date, p_reason: reason })
const unskip = (who, area) => rpc(who, "facilities_unskip", { p_area: area, p_date: today })
const addJob = (who, name, date = today) => rpc(who, "facility_job_add", { p_date: date, p_name: name })
const rename = (who, job, name) => rpc(who, "facility_job_rename", { p_job: job, p_name: name })
const remove = (who, job) => rpc(who, "facility_job_remove", { p_job: job })

const day = async (area) =>
    (await rows(`select status, done_by, skip_reason from public.facility_area_days where area_id = $1 and work_date = $2`, [area, today]))[0]
const taskOf = async (who, date = today) =>
    (await rows(`select * from public.tasks where logged_by = $1 and facility_date = $2`, [ids[who], date]))[0]
/** History lines as an ordinary employee reads them, oldest first. */
const history = async (match) => {
    const { data, error } = await (await clientFor("ordinary")).from("facility_events").select("kind, actor_id, work_date, detail").match(match).order("created_at")
    if (error) throw new Error(error.message)
    return data
}
const addArea = (name, extra = {}) =>
    mustRpc("hr", "facility_area_save", { p_id: null, p_name: name, p_floor: null, p_weekdays: null, p_map_room: null, ...extra })

async function cleanUp() {
    const areas = `select id from public.facility_areas where name like 'Test %'`
    const tasks = `select id from public.tasks where facility_date is not null`
    await sql().query(`delete from public.facility_jobs`)
    await sql().query(`delete from public.facility_events where area_id in (${areas}) or kind like 'job_%'`)
    await sql().query(`delete from public.facility_areas where name like 'Test %'`)
    await sql().query(`delete from public.notifications where reference_id in (select id::text from public.tasks where facility_date is not null)`)
    await sql().query(`delete from public.approval_answers where approval_id in (select id from public.approvals where record_id in (${tasks}))`)
    await sql().query(`delete from public.approvals where record_id in (${tasks})`)
    await sql().query(`delete from public.task_activity where task_id in (${tasks})`)
    await sql().query(`delete from public.tasks where facility_date is not null`)
}

beforeAll(async () => {
    await ensureCastLoaded()
    const { data } = await serviceClient().from("access_groups").select("id").eq("key", "facilities").single()
    groupId = data.id
    for (const who of PEOPLE) await mustRpc("hr", "access_add_member", { p_employee: ids[who], p_group: groupId })
    today = await mustRpc("ordinary", "facilities_today")
    ;[{ yesterday }] = await rows(`select ($1::date - 1)::text as yesterday`, [today])
    before = await rows(`select department, sub_department from public.employees where id = $1`, [ids.logistics])
    await sql().query(`update public.employees set department = 'SALES', sub_department = 'NGO' where id = $1`, [ids.logistics])
    await cleanUp()
    seeded = (await rows(`update public.facility_areas set active = false where active returning id`)).map((r) => r.id)
})

beforeEach(async () => {
    await cleanUp()
    roomA = await addArea("Test Room A")
    roomB = await addArea("Test Room B")
})

afterAll(async () => {
    await cleanUp()
    await sql().query(`update public.facility_areas set active = true where id = any($1::uuid[])`, [seeded])
    await sql().query(`update public.employees set department = $2, sub_department = $3 where id = $1`, [ids.logistics, before[0].department, before[0].sub_department])
    for (const who of PEOPLE) await mustRpc("hr", "access_remove_member", { p_employee: ids[who], p_group: groupId })
})

describe("skipping an area", () => {
    it("records who and why, and leaves a line for the skip and the undo", async () => {
        expect((await skip("logistics", roomA, "  In use  ")).ok).toBe(true)
        expect(await day(roomA)).toEqual({ status: "skipped", done_by: ids.logistics, skip_reason: "In use" })
        // The first person keeps it.
        expect((await skip("warehouse", roomA, "Locked")).ok).toBe(true)
        expect((await day(roomA)).done_by).toBe(ids.logistics)

        expect((await unskip("warehouse", roomA)).ok).toBe(true)
        expect(await day(roomA)).toBeUndefined()
        expect((await unskip("warehouse", roomA)).ok).toBe(true)
        expect(await history({ area_id: roomA, work_date: today })).toEqual([
            { kind: "skipped", actor_id: ids.logistics, work_date: today, detail: { from: "not_yet", to: "skipped", reason: "In use" } },
            { kind: "unskipped", actor_id: ids.warehouse, work_date: today, detail: { from: "skipped", to: "not_yet", done_by: ids.logistics, reason: "In use" } },
        ])
    })

    it("needs no reason, and the area can still be ticked that day", async () => {
        expect((await skip("logistics", roomA)).ok).toBe(true)
        await tick("warehouse", roomA)
        expect(await day(roomA)).toEqual({ status: "clean", done_by: ids.warehouse, skip_reason: null })
        expect((await history({ area_id: roomA, kind: "ticked" }))[0].detail).toEqual({ from: "skipped", to: "clean" })
    })

    it("is refused for others, another day, a clean or retired area, and a long reason", async () => {
        for (const who of ["ordinary", "hr", "superAdmin", "head"]) expect(await skip(who, roomA), who).toMatchObject({ code: "42501" })
        expect((await skip("anon", roomA)).ok).toBe(false)
        expect((await unskip("ordinary", roomA)).code).toBe("42501")
        expect(await skip("logistics", roomA, null, yesterday)).toMatchObject({ code: "22023", message: "The day has changed. Refresh the page." })
        expect((await skip("logistics", roomA, "x".repeat(201))).code).toBe("22023")
        await tick("logistics", roomA)
        expect(await skip("logistics", roomA)).toMatchObject({ code: "22023", message: "That area is already clean. Refresh the page." })
        // Undoing a skip does not undo a tick.
        expect((await unskip("logistics", roomA)).ok).toBe(true)
        expect((await day(roomA)).status).toBe("clean")
        await mustRpc("hr", "facility_area_set_active", { p_id: roomB, p_active: false })
        expect((await skip("logistics", roomB)).code).toBe("22023")
        expect((await skip("logistics", "00000000-0000-0000-0000-000000000000")).code).toBe("P0002")
    })

    it("counts as handled, so the list finishes, and shows in the task", async () => {
        await tick("logistics", roomA)
        expect((await taskOf("logistics")).status).toBe("INCOMPLETE")
        await skip("logistics", roomB, "In use")
        expect(await taskOf("logistics")).toMatchObject({
            status: "AWAITING APPROVAL",
            task_description: "Cleaned: Test Room A.\nSkipped: Test Room B (In use).",
        })
    })

    it("alone makes no task", async () => {
        await skip("logistics", roomA)
        await skip("logistics", roomB)
        expect(await taskOf("logistics")).toBeUndefined()
    })

    it("leaves a report open", async () => {
        await mustRpc("ordinary", "facilities_report", { p_area: roomA, p_note: null, p_photos: null })
        await skip("logistics", roomA)
        expect((await rows(`select status from public.facility_reports where area_id = $1`, [roomA]))[0].status).toBe("open")
        await tick("logistics", roomA)
        expect((await rows(`select status from public.facility_reports where area_id = $1`, [roomA]))[0].status).toBe("closed")
    })
})

describe("an extra job", () => {
    it("alone makes the day's task, which goes to grading at the end of the day", async () => {
        const { data: id } = await addJob("logistics", "  Bought   soap ")
        const [job] = await rows(`select name, created_at from public.facility_jobs where id = $1`, [id])
        expect(job.name).toBe("Bought soap")
        const task = await taskOf("logistics")
        expect(task).toMatchObject({
            status: "INCOMPLETE",
            category_id: "CLEAN UP",
            reported_to: ids.subHead,
            task_description: "Extra jobs: Bought soap.\nNot done: Test Room A, Test Room B.",
        })
        expect(task.start_at).toEqual(job.created_at)
        expect(task.end_at).toEqual(job.created_at)

        await sql().query(`insert into public.facility_jobs (work_date, employee_id, name) values ($1, $2, 'Moved chairs')`, [yesterday, ids.logistics])
        await sql().query(`select public.facilities_close_day()`)
        // The rooms were added today, so yesterday's list did not have them.
        expect(await taskOf("logistics", yesterday)).toMatchObject({ status: "AWAITING APPROVAL", task_description: "Extra jobs: Moved chairs." })
        expect((await taskOf("logistics")).status).toBe("INCOMPLETE")
    })

    it("joins the ticks in one task, and its rename and removal show there", async () => {
        await tick("logistics", roomA)
        const { data: id } = await addJob("logistics", "Bought soap")
        const { data: other } = await addJob("logistics", "Watered plants")
        expect((await taskOf("logistics")).task_description).toBe("Cleaned: Test Room A.\nExtra jobs: Bought soap, Watered plants.\nNot done: Test Room B.")
        expect((await rename("logistics", id, "Bought soap and mops")).ok).toBe(true)
        expect((await remove("logistics", other)).ok).toBe(true)
        expect((await taskOf("logistics")).task_description).toBe("Cleaned: Test Room A.\nExtra jobs: Bought soap and mops.\nNot done: Test Room B.")

        expect((await history({ work_date: today })).filter((e) => e.kind.startsWith("job_"))).toEqual([
            { kind: "job_added", actor_id: ids.logistics, work_date: today, detail: { job_id: id, name: "Bought soap" } },
            { kind: "job_added", actor_id: ids.logistics, work_date: today, detail: { job_id: other, name: "Watered plants" } },
            { kind: "job_changed", actor_id: ids.logistics, work_date: today, detail: { job_id: id, name: { from: "Bought soap", to: "Bought soap and mops" } } },
            { kind: "job_removed", actor_id: ids.logistics, work_date: today, detail: { job_id: other, name: "Watered plants" } },
        ])
    })

    it("removed as the last work of the day takes the task away, and a new one brings it back", async () => {
        const { data: id } = await addJob("logistics", "Bought soap")
        const { id: taskId } = await taskOf("logistics")
        await remove("logistics", id)
        expect((await taskOf("logistics")).status).toBe("DELETED")
        expect((await remove("logistics", id)).code).toBe("22023")
        expect((await rename("logistics", id, "Again")).code).toBe("22023")
        await addJob("logistics", "Watered plants")
        expect(await taskOf("logistics")).toMatchObject({ id: taskId, status: "INCOMPLETE" })
    })

    it("keeps the task when every tick is undone", async () => {
        await tick("logistics", roomA)
        await addJob("logistics", "Bought soap")
        await untick("logistics", roomA)
        expect(await taskOf("logistics")).toMatchObject({ status: "INCOMPLETE", task_description: "Extra jobs: Bought soap.\nNot done: Test Room A, Test Room B." })
    })

    it("leaves a task its person deleted alone when a job is renamed", async () => {
        const { data: id } = await addJob("logistics", "Bought soap")
        const { id: taskId } = await taskOf("logistics")
        expect((await (await clientFor("logistics")).from("tasks").update({ status: "DELETED" }).eq("id", taskId)).error).toBeNull()
        expect((await rename("logistics", id, "Bought mops")).ok).toBe(true)
        expect((await taskOf("logistics")).status).toBe("DELETED")
    })

    it("is one's own, for Facilities staff, today, with a short name", async () => {
        for (const who of ["ordinary", "hr", "superAdmin"]) expect((await addJob(who, "Errand")).code, who).toBe("42501")
        expect((await addJob("anon", "Errand")).ok).toBe(false)
        expect((await addJob("logistics", "Errand", yesterday)).code).toBe("22023")
        expect(await addJob("logistics", "   ")).toMatchObject({ code: "22023", message: "Give the job a name." })
        expect((await addJob("logistics", "x".repeat(121))).code).toBe("22023")

        const { data: id } = await addJob("logistics", "Errand")
        for (const who of ["warehouse", "ordinary", "hr"]) {
            expect((await rename(who, id, "Mine")).code, who).toBe("42501")
            expect((await remove(who, id)).code, who).toBe("42501")
        }
        expect((await rename("logistics", "00000000-0000-0000-0000-000000000000", "x")).code).toBe("P0002")
        // Read by everyone, written by nobody directly.
        const client = await clientFor("ordinary")
        expect((await client.from("facility_jobs").select("name").eq("id", id)).data).toEqual([{ name: "Errand" }])
        expect((await (await clientFor("logistics")).from("facility_jobs").update({ name: "x" }).eq("id", id)).error?.code).toBe("42501")
        expect((await anonymousClient().from("facility_jobs").select("name")).data ?? []).toEqual([])
    })

    it("can be changed while the task waits for its grade, and no more once graded", async () => {
        const { data: id } = await addJob("logistics", "Bought soap")
        await tick("logistics", roomA)
        await tick("logistics", roomB)
        const { id: taskId, status } = await taskOf("logistics")
        expect(status).toBe("AWAITING APPROVAL")
        expect((await rename("logistics", id, "Bought mops")).ok).toBe(true)
        expect((await taskOf("logistics")).task_description).toBe("Cleaned: Test Room A, Test Room B.\nExtra jobs: Bought mops.")

        await mustRpc("subHead", "approval_answer", { p_type: "task", p_record: taskId, p_step: "grade", p_answer: "approved", p_reason: null, p_detail: { grade: 5 } })
        const graded = await taskOf("logistics")
        for (const answer of [await rename("logistics", id, "Late"), await remove("logistics", id), await addJob("logistics", "Late")]) {
            expect(answer).toMatchObject({ code: "22023", message: "The cleaning task of that day has been graded, so its extra jobs can no longer change." })
        }
        expect(await taskOf("logistics")).toEqual(graded)
    })
})

it("the migration runs twice", async () => {
    await sql().query(fs.readFileSync(MIGRATION, "utf8"))
    await addJob("logistics", "Bought soap")
    expect((await taskOf("logistics")).task_description).toMatch(/^Extra jobs: Bought soap\./)
})
