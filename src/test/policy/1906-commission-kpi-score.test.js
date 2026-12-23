/**
 * The KPI Score (#1906, ADR 0067): half what a person's grades are worth, half how often they marked their
 * own part of a Group Task done by its Due Date. Shown only: it moves no amount.
 * 20270130170000_1906_commission_kpi_score.sql
 *
 * The grade values here are made up: 5 is worth 90, 4 is 70, 3 is 50, 2 is 30, 1 is 10.
 * Most of it runs in one finished cycle, 1 April to 30 September 2026.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { addDays, format } from "date-fns"
import { manilaToday, parseManilaDate } from "@/lib/manilaDate"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"
import { ok, setFinalApprovers, useCommissionSetup } from "./support/commission.js"

const svc = () => serviceClient()
const CYCLE = "2026-04-01"
const POINTS = [[1, 10], [2, 30], [3, 50], [4, 70], [5, 90]].map(([grade, points]) => ({ grade, points }))
const at = (day, time = "12:00") => `${day}T${time}:00+08:00`
const plus = (day, n) => format(addDays(parseManilaDate(day), n), "yyyy-MM-dd")

let restore
const departments = {}
const positions = {}
let tasks = []
let groups = []
let sors = []

const call = async (key, fn, args = {}) => (await clientFor(key)).rpc(fn, args)
const done = async (result) => {
    const { data, error } = await result
    expect(error).toBeNull()
    return data
}
const setPoints = (key, points = POINTS) => call(key, "commission_set_grade_points", { p_points: points })
const score = (key, person = null, cycle = CYCLE) =>
    call(key, "commission_kpi_score", { ...(person && { p_employee_id: ids[person] }), p_cycle: cycle })
const mine = (cycle) => done(score("ordinary", null, cycle))
/** The helper later tickets read; it takes any day, also one in a cycle that has not started. */
const facts = async (day, person = "ordinary") =>
    (await sql().query("select public._commission_kpi_facts($1, $2::date) as f", [ids[person], day])).rows[0].f
const row = async (query, params) => (await sql().query(query, params)).rows[0]

async function task(owner, day, grade, values = {}) {
    const { id } = await ok(svc().from("tasks").insert({
        logged_by: ids[owner], task_description: `${MARKER} kpi`, project_title: `${MARKER} kpi`, end_at: at(day), grade, status: "COMPLETED", ...values,
    }).select("id").single(), "task")
    tasks.push(id)
    return id
}
/** A Group Task due on a day, with one member's part done on another (null = not done). */
async function group(due, doneOn, { person = "ordinary", grade = null, doneTime, ...values } = {}) {
    const { id } = await ok(svc().from("committee_tasks").insert({
        title: `${MARKER} kpi`, created_by: ids.head, due_date: due && at(due, "23:59"), created_at: at("2026-04-01"), ...values,
    }).select("id").single(), "group task")
    groups.push(id)
    await member(id, person, doneOn, grade, doneTime)
    return id
}
async function member(id, person, doneOn, grade = null, doneTime = "23:59") {
    const { id: memberId } = await ok(svc().from("committee_task_members").insert({
        committee_task_id: id, employee_id: ids[person], task_description: "Part", grade,
        status: doneOn ? "DONE" : "PENDING", done_at: doneOn && at(doneOn, doneTime),
    }).select("id").single(), "member")
    return memberId
}
const memberOf = (id, person = "ordinary") => row("select * from public.committee_task_members where committee_task_id = $1 and employee_id = $2", [id, ids[person]])
/** Moves the Due Date as a person does, then dates that move. */
async function move(id, to, on, by = "superAdmin") {
    const { data, error } = await (await clientFor(by)).from("committee_tasks").update({ due_date: to && at(to, "23:59") }).eq("id", id).select("id")
    expect(error).toBeNull()
    expect(data).toHaveLength(1)
    if (on) await sql().query("update public.committee_task_due_moves set moved_at = $2 where id = (select max(id) from public.committee_task_due_moves where committee_task_id = $1)", [id, at(on)])
}
const itemOf = (data, id) => data.tasks.find((t) => t.id === id)
const fiveGrades = async (person = "ordinary") => {
    for (const grade of [5, 5, 4, 4, 3]) await task(person, "2026-06-10", grade)
}

const clear = async () => {
    if (tasks.length) await svc().from("tasks").delete().in("id", tasks)
    if (groups.length) for (const table of ["committee_task_logs", "committee_task_members"]) await svc().from(table).delete().in("committee_task_id", groups)
    if (groups.length) await svc().from("committee_tasks").delete().in("id", groups)
    if (sors.length) await svc().from("sales_opportunities").delete().in("id", sors)
    tasks = []
    groups = []
    sors = []
    await sql().query("delete from public.commission_grade_points")
    await sql().query("delete from public.commission_change_log")
}

beforeAll(async () => {
    await ensureCastLoaded()
    restore = await useCommissionSetup()
    await sql().query("delete from public.commission_position_holders")
    for (const d of await ok(svc().from("commission_departments").select("id, key"), "departments")) departments[d.key] = d.id
    for (const [name, department, percent, holder, manager] of [
        ["Office Lead", "administration", 60, "outsider", true], ["Clerk", "administration", 40, "ordinary"],
        ["Site Lead", "operations", 60, "logistics", true], ["Packer", "operations", 40, "technical"],
    ]) {
        positions[name] = (await ok(svc().from("commission_positions").insert({ department_id: departments[department], name, allocation_percent: percent }).select("id").single(), name)).id
        await ok(svc().from("commission_position_holders").insert({ position_id: positions[name], employee_id: ids[holder] }), "holder")
        if (manager) await done(call("superAdmin", "commission_set_manager_position", { p_department_id: departments[department], p_position_id: positions[name] }))
    }
})
beforeEach(async () => {
    await clear()
    await done(setPoints("superAdmin"))
    await sql().query("delete from public.commission_change_log")
})
afterAll(async () => {
    await clear()
    await sql().query("delete from public.commission_position_holders")
    await restore()
    await sql().query("delete from public.commission_change_log")
})

describe("what a grade is worth", () => {
    it("is set by a Super Admin only, all five at once, and leaves a history line", async () => {
        for (const key of ["ordinary", "hr", "finance", "outsider"]) expect((await setPoints(key)).error?.code, key).toBe("42501")
        const next = POINTS.map((p) => (p.grade === 5 ? { ...p, points: 95.5 } : p))
        await done(setPoints("superAdmin", next))
        // The same again changes nothing, and says nothing.
        await done(setPoints("superAdmin", next))
        const { data } = await svc().from("commission_change_log").select("subject, actor_id, old_value, new_value")
        expect(data).toEqual([{
            subject: "grade_points", actor_id: ids.superAdmin,
            old_value: [...POINTS].reverse(), new_value: [...next].reverse(),
        }])
        // Everyone may read them; nobody writes them directly.
        const client = await clientFor("ordinary")
        expect((await client.from("commission_grade_points").select("grade")).data).toHaveLength(5)
        expect((await (await clientFor("superAdmin")).from("commission_grade_points").update({ points: 1 }).eq("grade", 1)).error?.code).toBe("42501")
    })

    it("refuses a missing or repeated grade, words, and a value outside 0 to 100", async () => {
        const with5 = (points) => POINTS.map((p) => (p.grade === 5 ? { ...p, points } : p))
        for (const bad of [null, [], POINTS.slice(1), [...POINTS.slice(1), POINTS[1]], [...POINTS, { grade: 6, points: 1 }], with5("90"), with5(null), with5(-1), with5(100.01)]) {
            expect((await setPoints("superAdmin", bad)).error?.code, JSON.stringify(bad)).toBe("22023")
        }
        await done(setPoints("superAdmin", with5(100)))
        await done(setPoints("superAdmin", with5(0)))
    })

    it("gives no score, and says why, until it is set", async () => {
        await sql().query("delete from public.commission_grade_points")
        await fiveGrades()
        const data = await mine()
        expect(data).toMatchObject({ score: null, scoreExact: null, reason: "no_grade_points", gradesHalf: null, grades: { count: 5 } })
        // None is written by the migration.
        expect((await row("select count(*)::int as n from public.commission_grade_points")).n).toBe(0)
    })
})

describe("the score", () => {
    it("is half grades and half on time, rounded to the nearest whole number", async () => {
        await fiveGrades() // 90 + 90 + 70 + 70 + 50 = 74 on average
        await group("2026-06-20", "2026-06-20")
        await group("2026-06-20", "2026-06-19")
        await group("2026-06-20", "2026-06-21")
        const data = await mine()
        expect(data).toMatchObject({
            cycleStart: "2026-04-01", cycleEnd: "2026-09-30", reason: null, isMine: true, employee: { id: ids.ordinary },
            gradesHalf: 74, onTimeHalf: 66.666667, scoreExact: 70.333333, score: 70,
            grades: { count: 5, needed: 5 }, groupTasks: { onTime: 2, dated: 3, needed: 3, used: true },
        })
        expect(data.tasks).toHaveLength(8)
        // The next cycle has none of it.
        expect(await facts("2026-10-01")).toMatchObject({ score: null, reason: "few_grades", grades: { count: 0 }, tasks: [] })
    })

    it("rounds a true half up", async () => {
        for (const grade of [5, 5, 5, 5, 4, 4]) await task("ordinary", "2026-06-10", grade) // 83.333333
        for (const day of [20, 20, 21, 21, 21, 21]) await group("2026-06-20", `2026-06-${day}`) // 33.333333
        expect(await mine()).toMatchObject({ scoreExact: 58.333333, score: 58 })
        await done(setPoints("superAdmin", POINTS.map((p) => (p.grade === 5 ? { ...p, points: 89.5 } : p)))) // (4 x 89.5 + 140) / 6 = 83, with 33.33
        await group("2026-06-20", "2026-06-20") // 3 of 7
        await group("2026-06-20", "2026-06-20") // 4 of 8 = 50
        expect(await mine()).toMatchObject({ gradesHalf: 83, onTimeHalf: 50, scoreExact: 66.5, score: 67 })
    })

    it("needs 5 grades: a Group Task's grade is one, an ungraded task is not", async () => {
        for (const grade of [5, 5, 5]) await task("ordinary", "2026-06-10", grade)
        await task("ordinary", "2026-06-10", 0)
        await group(null, null, { grade: 1, created_at: at("2026-06-10") })
        expect(await mine()).toMatchObject({ score: null, scoreExact: null, reason: "few_grades", gradesHalf: 70, grades: { count: 4, needed: 5, ungraded: 1 } })
        await task("ordinary", "2026-06-10", 1)
        expect(await mine()).toMatchObject({ score: 58, reason: null, gradesHalf: 58, grades: { count: 5 } })
    })

    it("counts grades alone under 3 dated Group Tasks", async () => {
        await fiveGrades()
        await group("2026-06-20", "2026-06-25")
        await group("2026-06-20", "2026-06-25")
        // One without a Due Date is not a dated one.
        await group(null, "2026-06-25", { created_at: at("2026-06-10") })
        expect(await mine()).toMatchObject({ score: 74, onTimeHalf: 0, groupTasks: { onTime: 0, dated: 2, used: false } })
        await group("2026-06-20", "2026-06-25")
        expect(await mine()).toMatchObject({ score: 37, groupTasks: { dated: 3, used: true } })
    })

    it("uses the cycle's own tasks: by their end day, Group Tasks by their Due Date, a day each side", async () => {
        const inside = [await task("ordinary", "2026-04-01", 5, { end_at: at("2026-04-01", "00:00") }), await task("ordinary", "2026-09-30", 5, { end_at: at("2026-09-30", "23:59") })]
        await task("ordinary", "2026-03-31", 1, { end_at: at("2026-03-31", "23:59") })
        const next = await task("ordinary", "2026-10-01", 1, { end_at: at("2026-10-01", "00:00") })
        // With no end day, the day it was made.
        inside.push(await task("ordinary", "2026-04-01", 4, { end_at: null, created_at: at("2026-04-01", "00:00") }))
        await task("ordinary", "2026-04-01", 1, { end_at: null, created_at: at("2026-03-31", "23:59") })
        inside.push(await group("2026-04-01", "2026-03-20", { grade: 3 }), await group("2026-09-30", "2026-10-01", { grade: 3 }))
        await group("2026-03-31", "2026-04-05", { grade: 1 })
        const nextGroup = await group("2026-10-01", "2026-09-30", { grade: 1 })
        inside.push(await group(null, null, { grade: 3, created_at: at("2026-09-30", "23:59") }))
        expect((await mine()).tasks.map((t) => t.id).sort()).toEqual(inside.sort())
        expect((await facts("2026-12-31")).tasks.map((t) => t.id).sort()).toEqual([next, nextGroup].sort())
    })

    it("leaves out a cancelled, deleted or converted task, and someone taken off a Group Task", async () => {
        await fiveGrades()
        for (const status of ["CANCELLED", "DELETED"]) await task("ordinary", "2026-06-10", 1, { status })
        const kept = await group("2026-06-20", "2026-06-20", { grade: 5 })
        await task("ordinary", "2026-06-10", 1, { converted_to_group_task_id: kept })
        await group("2026-06-20", "2026-06-25", { grade: 1, status: "CANCELLED" })
        const left = await group("2026-06-20", "2026-06-25", { grade: 1 })
        await member(left, "technical", "2026-06-20", 4)
        expect((await mine()).grades.count).toBe(7)
        await ok((await clientFor("superAdmin")).from("committee_task_members").delete().eq("id", (await memberOf(left)).id), "remove")
        const data = await mine()
        expect(data).toMatchObject({ grades: { count: 6 }, groupTasks: { dated: 1, onTime: 1 } })
        expect(data.tasks.map((t) => t.id)).not.toContain(left)
        expect((await facts(CYCLE, "technical")).groupTasks).toMatchObject({ dated: 1, onTime: 1 })
    })
})

describe("on time", () => {
    it("is their own part done on the Due Date, in Manila days; a day later is late, whatever co-workers do", async () => {
        const id = await group("2026-06-20", "2026-06-20", { due_date: at("2026-06-20", "00:00"), doneTime: "23:59" })
        await member(id, "technical", "2026-06-21", null, "00:01")
        await member(id, "support", "2026-06-28")
        await member(id, "logistics", null)
        for (const [person, timing, doneOn] of [["ordinary", "on_time", "2026-06-20"], ["technical", "late", "2026-06-21"], ["support", "late", "2026-06-28"], ["logistics", "late", null]]) {
            expect(itemOf(await facts(CYCLE, person), id), person).toMatchObject({ kind: "group_task", timing, doneOn, due: "2026-06-20" })
        }
    })

    it("does not count one that is not done and not past its Due Date yet", async () => {
        const today = manilaToday()
        for (const [due, timing] of [[plus(today, -1), "late"], [today, "not_yet"], [plus(today, 1), "not_yet"]]) {
            const id = await group(due, null)
            const data = await facts(due)
            expect(itemOf(data, id).timing, due).toBe(timing)
            const early = await group(due, plus(today, -3))
            expect(itemOf(await facts(due), early).timing, due).toBe("on_time")
        }
    })

    it("does not count one on hold past its Due Date, or an older one with no record of the day", async () => {
        const held = await group("2026-06-20", null, { status: "ON_HOLD", held_at: at("2026-06-10") })
        const old = await group("2026-06-20", "2026-06-20")
        await sql().query("update public.committee_task_members set done_at = null where committee_task_id = $1", [old])
        const data = await mine()
        expect(itemOf(data, held).timing).toBe("on_hold")
        expect(itemOf(data, old)).toMatchObject({ timing: "no_record", doneOn: null })
        expect(data).toMatchObject({ onTimeHalf: null, groupTasks: { dated: 0, onHold: 1, noRecord: 1 } })
    })

    it("counts a task that names someone twice once, done with their last part", async () => {
        const id = await group("2026-06-20", "2026-06-15", { grade: 3 })
        const second = await member(id, "ordinary", "2026-06-22", 5)
        expect(await mine()).toMatchObject({ grades: { count: 1 }, groupTasks: { dated: 1, onTime: 0 } })
        await sql().query("update public.committee_task_members set done_at = $2 where id = $1", [second, at("2026-06-20")])
        expect((await mine()).groupTasks).toMatchObject({ dated: 1, onTime: 1 })
    })
})

describe("the day a part was marked done", () => {
    const status = async (key, id, value, more = {}) =>
        ok((await clientFor(key)).from("committee_task_members").update({ status: value, ...more }).eq("id", id).select("done_at").single(), "marking")

    it("is written by the database, cleared on undo, and the last one wins", async () => {
        const due = manilaToday()
        const id = await group(due, null)
        const { id: part } = await memberOf(id)
        // A time sent along is ignored.
        const first = await status("ordinary", part, "DONE", { done_at: at("2020-01-01") })
        expect(Date.now() - new Date(first.done_at).getTime()).toBeLessThan(60_000)
        expect(itemOf(await facts(due), id)).toMatchObject({ timing: "on_time", doneOn: due })
        expect((await status("ordinary", part, "DONE", { done_at: at("2020-01-01") })).done_at).toBe(first.done_at)
        expect((await status("ordinary", part, "PENDING")).done_at).toBeNull()
        expect((await status("ordinary", part, "PENDING", { done_at: at("2020-01-01") })).done_at).toBeNull()
        const again = await status("ordinary", part, "DONE")
        expect(new Date(again.done_at) > new Date(first.done_at)).toBe(true)
    })

    it("makes a task done in time, undone and done again after its Due Date late", async () => {
        const id = await group(plus(manilaToday(), -1), plus(manilaToday(), -2))
        const { id: part } = await memberOf(id)
        expect(itemOf(await facts(plus(manilaToday(), -1)), id).timing).toBe("on_time")
        await status("ordinary", part, "PENDING")
        await status("ordinary", part, "DONE")
        expect(itemOf(await facts(plus(manilaToday(), -1)), id)).toMatchObject({ timing: "late", doneOn: manilaToday() })
    })

    it("is not moved by anything else written on the part", async () => {
        const id = await group("2026-06-20", "2026-06-20")
        const { id: part } = await memberOf(id)
        await ok(svc().from("committee_task_members").update({ grade: 4, task_description: "Other words" }).eq("id", part), "grade")
        expect(itemOf(await mine(), id)).toMatchObject({ doneOn: "2026-06-20", grade: 4, points: 70 })
    })
})

describe("a Due Date that is moved", () => {
    it("counts when moved the day before it passes or on the day itself, not the day after", async () => {
        for (const [on, timing, due] of [["2026-06-19", "on_time", "2026-06-25"], ["2026-06-20", "on_time", "2026-06-25"], ["2026-06-21", "late", "2026-06-20"]]) {
            const id = await group("2026-06-20", "2026-06-24")
            await move(id, "2026-06-25", on)
            expect(itemOf(await mine(), id), on).toMatchObject({
                timing, due, currentDue: "2026-06-25", moves: [{ from: "2026-06-20", to: "2026-06-25", on, counts: timing === "on_time" }],
            })
        }
    })

    it("keeps who moved it and when, whoever writes it, and nobody reads or writes that directly", async () => {
        const id = await group("2026-06-20", null)
        await move(id, "2026-06-25", null, "head")
        await ok(svc().from("committee_tasks").update({ due_date: at("2026-06-26") }).eq("id", id), "system")
        // Not a move.
        await ok(svc().from("committee_tasks").update({ title: `${MARKER} renamed`, due_date: at("2026-06-26") }).eq("id", id), "rename")
        const { rows } = await sql().query("select old_due, new_due, moved_by, now() - moved_at < interval '1 minute' as fresh from public.committee_task_due_moves where committee_task_id = $1 order by id", [id])
        expect(rows.map((r) => [r.old_due.toISOString(), r.new_due.toISOString(), r.moved_by, r.fresh])).toEqual([
            ["2026-06-20T15:59:00.000Z", "2026-06-25T15:59:00.000Z", ids.head, true],
            ["2026-06-25T15:59:00.000Z", "2026-06-26T04:00:00.000Z", null, true],
        ])
        const admin = await clientFor("superAdmin")
        expect((await admin.from("committee_task_due_moves").select("id")).error?.code).toBe("42501")
        expect((await admin.from("committee_task_due_moves").delete().eq("committee_task_id", id)).error?.code).toBe("42501")
    })

    it("goes by the date that counted at each move", async () => {
        // In time to the 25th, then again in time to the 28th.
        const extended = await group("2026-06-20", "2026-06-28")
        await move(extended, "2026-06-25", "2026-06-18")
        await move(extended, "2026-06-28", "2026-06-25")
        // Too late to the 30th; a second move while that date still runs doesn't bring it back.
        const hidden = await group("2026-06-20", "2026-06-28")
        await move(hidden, "2026-06-30", "2026-06-21")
        await move(hidden, "2026-07-10", "2026-06-22")
        // Brought forward in time: the earlier day is the one to meet.
        const sooner = await group("2026-06-20", "2026-06-18")
        await move(sooner, "2026-06-17", "2026-06-10")
        const data = await mine()
        expect(itemOf(data, extended)).toMatchObject({ timing: "on_time", due: "2026-06-28" })
        expect(itemOf(data, hidden)).toMatchObject({ timing: "late", due: "2026-06-20", currentDue: "2026-07-10" })
        expect(itemOf(data, sooner)).toMatchObject({ timing: "late", due: "2026-06-17" })
    })

    it("stays late when the date is cleared after it passed, and has no date when cleared in time", async () => {
        const late = await group("2026-06-20", null)
        await move(late, null, "2026-06-21")
        const open = await group("2026-06-20", null, { grade: 4 })
        await move(open, null, "2026-06-20")
        const data = await facts(CYCLE)
        expect(itemOf(data, late)).toMatchObject({ timing: "late", due: "2026-06-20", currentDue: null })
        expect(itemOf(data, open)).not.toHaveProperty("timing")
        // A date given later counts from then on.
        await move(open, "2026-07-01", "2026-06-25")
        expect(itemOf(await mine(), open)).toMatchObject({ timing: "late", due: "2026-07-01" })
    })

    it("can't take a late task into the next cycle", async () => {
        const id = await group("2026-09-30", null)
        await move(id, "2026-10-20", "2026-10-01")
        expect(itemOf(await mine(), id)).toMatchObject({ timing: "late", day: "2026-09-30" })
        expect(itemOf(await facts("2026-10-01"), id)).toBeUndefined()
        const moved = await group("2026-09-30", null)
        await move(moved, "2026-10-20", "2026-09-30")
        expect(itemOf(await mine(), moved)).toBeUndefined()
        expect(itemOf(await facts("2026-10-01"), moved)).toMatchObject({ day: "2026-10-20" })
    })

    it("counts the time on hold when the hold began by the Due Date, not when it began after", async () => {
        const today = manilaToday()
        for (const [heldOn, counts] of [[-10, true], [-9, false]]) {
            const id = await group(plus(today, -10), null, { status: "ON_HOLD", held_prev_status: "ACTIVE", held_at: at(plus(today, heldOn)) })
            await done(call("superAdmin", "group_task_reopen", { p_group_task_id: id }))
            const { due } = await row("select due from public._commission_due_moves($1)", [id])
            expect(format(due, "yyyy-MM-dd"), String(heldOn)).toBe(counts ? format((await row("select (due_date at time zone 'Asia/Manila')::date as d from public.committee_tasks where id = $1", [id])).d, "yyyy-MM-dd") : plus(today, -10))
        }
    })
})

describe("who sees which score", () => {
    const listed = async (key, cycle = CYCLE) => (await done(call(key, "commission_kpi_scores", { p_cycle: cycle }))).people.map((p) => p.employee.id)

    it("shows an employee their own only", async () => {
        await fiveGrades()
        expect(await mine()).toMatchObject({ score: 74, isMine: true })
        for (const other of ["outsider", "technical", "superAdmin"]) expect((await score("ordinary", other)).error?.code, other).toBe("42501")
        expect((await call("ordinary", "commission_kpi_scores")).error?.code).toBe("42501")
        expect(await done(call("ordinary", "commission_kpi_access"))).toBeNull()
        // The employee's Head switch gives nothing.
        expect(await done(call("subHead", "commission_kpi_access"))).toBeNull()
        for (const fn of ["commission_kpi_score", "commission_kpi_scores"]) expect((await call("deleted", fn)).error?.code, fn).toBe("42501")
    })

    it("shows everyone's to HR and each full viewer, people with no task too", async () => {
        await setFinalApprovers("ipasSigner")
        await fiveGrades()
        for (const key of ["hr", "superAdmin", "finance", "ipasSigner"]) {
            expect(await done(call(key, "commission_kpi_access")), key).toBe("all")
            const people = await listed(key)
            expect(people, key).toEqual(expect.arrayContaining([ids.ordinary, ids.technical, ids.warehouse, ids[key]]))
            expect(people, key).not.toContain(ids.deleted)
            expect((await done(score(key, "ordinary"))).score, key).toBe(74)
        }
        await setFinalApprovers()
        const { people } = await done(call("hr", "commission_kpi_scores", { p_cycle: CYCLE }))
        expect(people.find((p) => p.employee.id === ids.ordinary)).toMatchObject({ score: 74, grades: { count: 5 } })
        expect(people.find((p) => p.employee.id === ids.warehouse)).toMatchObject({ score: null, reason: "few_grades" })
        expect((await score("hr", null, CYCLE)).error).toBeNull()
        expect((await call("hr", "commission_kpi_score", { p_employee_id: "00000000-0000-4000-8000-000000000000" })).error?.code).toBe("P0002")
    })

    it("shows a head their own people only, for as long as they head them", async () => {
        expect(await done(call("outsider", "commission_kpi_access"))).toBe("people")
        expect(await listed("outsider")).toEqual([ids.ordinary])
        expect(await listed("logistics")).toEqual([ids.technical])
        expect((await score("outsider", "ordinary")).error).toBeNull()
        expect((await score("outsider", "technical")).error?.code).toBe("42501")
        await done(call("superAdmin", "commission_set_manager_position", { p_department_id: departments.administration, p_position_id: null }))
        expect((await score("outsider", "ordinary")).error?.code).toBe("42501")
        expect((await call("outsider", "commission_kpi_scores")).error?.code).toBe("42501")
        await done(call("superAdmin", "commission_set_manager_position", { p_department_id: departments.administration, p_position_id: positions["Office Lead"] }))
    })

    it("shows a Sales Director who shares an SOR won in that cycle under them, a day each side", async () => {
        const sor = async (contract_date, values = {}) => {
            const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, supportSales1Id: ids.support, salesDirectorId: ids.head })
            await ok(svc().from("sales_opportunities").update({ project_type: "CP", contract_date, ...values }).eq("id", id), "sor")
            sors.push(id)
            return id
        }
        const none = async () => {
            expect(await listed("head")).toEqual([])
            expect((await score("head", "dealOwner")).error?.code).toBe("42501")
        }
        await sor(null)
        await sor("2026-03-31")
        await sor("2026-10-01")
        await sor("2026-06-01", { is_deleted: true })
        await none()
        for (const day of ["2026-04-01", "2026-09-30"]) {
            const id = await sor(day)
            expect((await listed("head")).sort(), day).toEqual([ids.dealOwner, ids.support].sort())
            expect((await score("head", "support")).error, day).toBeNull()
            await svc().from("sales_opportunities").delete().eq("id", id)
        }
        // The support has no share on a single-salesperson project.
        await sor("2026-06-01", { project_type: "SSP" })
        expect(await listed("head")).toEqual([ids.dealOwner])
    })

    it("picks any cycle up to the one running, and none after it", async () => {
        const data = await mine(null)
        const today = manilaToday()
        expect(data.cycleStart <= today && today <= data.cycleEnd).toBe(true)
        expect(data.cycles[0]).toEqual({ start: data.cycleStart, end: data.cycleEnd })
        const next = plus(data.cycleEnd, 1)
        expect((await score("ordinary", null, data.cycleEnd)).error).toBeNull()
        for (const fn of ["commission_kpi_score", "commission_kpi_scores"]) expect((await call("hr", fn, { p_cycle: next })).error?.code, fn).toBe("22023")
    })

    it("carries no amount, and moves none", async () => {
        const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, salesDirectorId: ids.head })
        sors.push(id)
        await ok(svc().from("sales_opportunities").update({ project_type: "CP", contract_date: "2026-06-01" }).eq("id", id), "sor")
        const before = await done(call("superAdmin", "commission_sor_breakdown", { p_opportunity_id: id }))
        for (const day of [1, 2, 3, 4, 5]) await task("dealOwner", `2026-06-0${day}`, 1)
        const payload = JSON.stringify([await done(score("dealOwner")), await done(call("hr", "commission_kpi_scores", { p_cycle: CYCLE }))])
        expect(payload).not.toMatch(/amount|value|pool|revenue/i)
        expect(await done(call("superAdmin", "commission_sor_breakdown", { p_opportunity_id: id }))).toEqual(before)
    })

    it("keeps the helpers from everyone", async () => {
        for (const [fn, args] of [
            ["_commission_kpi_facts", { p_employee_id: ids.ordinary, p_day: CYCLE }], ["_commission_kpi_scores", { p_people: null, p_day: CYCLE }],
            ["_commission_kpi_items", { p_people: null, p_day: CYCLE }], ["_commission_kpi_people", { p_head_id: ids.outsider, p_day: CYCLE }],
        ]) expect((await call("superAdmin", fn, args)).error?.code, fn).toBe("42501")
    })
})

describe("rows from before this", () => {
    it("take the last day in the task's own history, else a send to the evaluator that proves on time", async () => {
        const old = async (values, logs = []) => {
            const id = await group("2026-06-20", "2026-06-20", values)
            const part = await memberOf(id)
            for (const [action, day] of logs) await ok(svc().from("committee_task_logs").insert({ committee_task_id: id, action, details: { memberId: part.id }, created_at: at(day) }), "log")
            await sql().query("update public.committee_task_members set done_at = null where id = $1", [part.id])
            return id
        }
        const logged = await old({ awaiting_evaluation_at: at("2026-06-19") }, [["MEMBER_DONE", "2026-06-15"], ["MEMBER_PENDING", "2026-06-16"], ["MEMBER_DONE", "2026-06-22"]])
        const sent = await old({ awaiting_evaluation_at: at("2026-06-20") })
        const sentLate = await old({ awaiting_evaluation_at: at("2026-06-21") })
        const nothing = await old({})
        const { readFileSync } = await import("node:fs")
        const file = readFileSync("supabase/migrations/20270130170000_1906_commission_kpi_score.sql", "utf8")
        const backfill = file.slice(file.indexOf("update public.committee_task_members m"), file.indexOf("-- Every move of a Due Date"))
        await sql().query(backfill)
        await sql().query(backfill)
        const data = await mine()
        expect([logged, sent, sentLate, nothing].map((id) => itemOf(data, id).timing)).toEqual(["late", "on_time", "no_record", "no_record"])
        expect(itemOf(data, logged).doneOn).toBe("2026-06-22")
    })
})
