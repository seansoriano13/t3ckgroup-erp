/**
 * A KPI Score is typed, questioned, changed and then fixed (#1907, ADR 0067).
 * 20270131180000_1907_commission_kpi_decide.sql
 *
 * It runs in one finished cycle, 1 April to 30 September 2026, made the first whose scores are decided. The day
 * is set by replacing _commission_kpi_today(), the one place these rules read it. The grade values are made up.
 * ordinary has enough grades; technical has too few; outsider is a head; ipasSigner is the first Commission
 * Final Approver and warehouse the second.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"
import { ok, setFinalApprovers, useCommissionSetup } from "./support/commission.js"

const svc = () => serviceClient()
const CYCLE = "2026-04-01"
const LAST = "2026-09-30"
const POINTS = [[1, 10], [2, 30], [3, 50], [4, 70], [5, 90]].map(([grade, points]) => ({ grade, points }))
const [FIRST_DAY, SEVENTH, EIGHTH] = ["2026-10-01", "2026-10-07", "2026-10-08"]

let restore
let realToday
let realCycles
const departments = {}
const positions = {}
let tasks = []
let sors = []

const call = async (key, fn, args = {}) => (await clientFor(key)).rpc(fn, args)
const done = async (result) => {
    const { data, error } = await result
    expect(error).toBeNull()
    return data
}
const today = (day) =>
    sql().query(`create or replace function public._commission_kpi_today() returns date language sql stable set search_path = public as $$ select '${day}'::date $$`)
const daily = async () => (await sql().query("select public.commission_kpi_daily() as r")).rows[0].r
const type = (key, person, score, reason = "Made-up reason", cycle = CYCLE) =>
    call(key, "commission_set_kpi_score", { p_employee_id: ids[person], p_cycle: cycle, p_score: score, p_reason: reason })
const question = (key, note = "One grade is missing", cycle = CYCLE) => call(key, "commission_question_kpi_score", { p_cycle: cycle, p_note: note })
const answer = (key, person, note = "It was graded in the next cycle") => call(key, "commission_answer_kpi_question", { p_employee_id: ids[person], p_cycle: CYCLE, p_answer: note })
const read = (key, person = key, cycle = CYCLE) => done(call(key, "commission_kpi_score", { p_employee_id: ids[person], p_cycle: cycle }))
const list = async (key) => done(call(key, "commission_kpi_scores", { p_cycle: CYCLE }))
const inList = async (key, person) => (await list(key)).people.find((p) => p.employee.id === ids[person])
/** What #1908 reads for a release. */
const standing = async (person) =>
    (await sql().query("select score, source, fixed, open, reason from public._commission_kpi_standings(array[$1::uuid], $2)", [ids[person], CYCLE])).rows[0]
const bells = async (person) =>
    ok(svc().from("notifications").select("type, title, message, reference_id").eq("recipient_id", ids[person]).like("type", "KPI_SCORE%").order("created_at"), "bells")

async function task(owner, grade, day = "2026-06-10") {
    const { id } = await ok(svc().from("tasks").insert({
        logged_by: ids[owner], task_description: `${MARKER} kpi`, project_title: `${MARKER} kpi`, end_at: `${day}T12:00:00+08:00`, grade, status: "COMPLETED",
    }).select("id").single(), "task")
    tasks.push(id)
    return id
}
const regrade = (id, grade) => ok(svc().from("tasks").update({ grade }).eq("id", id), "regrade")

const clear = async () => {
    for (const table of ["commission_kpi_events", "commission_kpi_records"]) await sql().query(`delete from public.${table}`)
    await sql().query("delete from public.notifications where type like 'KPI_SCORE%'")
    await sql().query("update public.commission_kpi_cycles set told_at = null")
    await sql().query("delete from public.commission_kpi_cycles where cycle_start <> $1", [CYCLE])
    if (tasks.length) await svc().from("tasks").delete().in("id", tasks)
    if (sors.length) await svc().from("sales_opportunities").delete().in("id", sors)
    tasks = []
    sors = []
}

beforeAll(async () => {
    await ensureCastLoaded()
    restore = await useCommissionSetup()
    realToday = (await sql().query("select pg_get_functiondef('public._commission_kpi_today'::regproc) as f")).rows[0].f
    realCycles = (await sql().query("select cycle_start::text, told_at from public.commission_kpi_cycles")).rows
    await sql().query("insert into public.commission_kpi_cycles (cycle_start) values ($1) on conflict do nothing", [CYCLE])
    await sql().query("delete from public.commission_position_holders")
    for (const d of await ok(svc().from("commission_departments").select("id, key"), "departments")) departments[d.key] = d.id
    for (const [name, percent, holder] of [["Office Lead", 60, "outsider"], ["Clerk", 40, "ordinary"]]) {
        positions[name] = (await ok(svc().from("commission_positions").insert({ department_id: departments.administration, name, allocation_percent: percent }).select("id").single(), name)).id
        await ok(svc().from("commission_position_holders").insert({ position_id: positions[name], employee_id: ids[holder] }), "holder")
    }
    await done(call("superAdmin", "commission_set_manager_position", { p_department_id: departments.administration, p_position_id: positions["Office Lead"] }))
    await done(call("superAdmin", "commission_set_grade_points", { p_points: POINTS }))
})
beforeEach(async () => {
    await clear()
    await setFinalApprovers("ipasSigner", "warehouse")
    for (const grade of [5, 5, 4, 4, 3]) for (const person of ["ordinary", "outsider"]) await task(person, grade) // 74
    for (let i = 0; i < 4; i++) await task("technical", 5)
    await today(FIRST_DAY)
})
afterAll(async () => {
    await clear()
    await sql().query(realToday)
    await sql().query("delete from public.commission_kpi_cycles")
    for (const c of realCycles) await sql().query("insert into public.commission_kpi_cycles (cycle_start, told_at) values ($1, $2)", [c.cycle_start, c.told_at])
    await setFinalApprovers()
    await sql().query("delete from public.commission_grade_points")
    await sql().query("delete from public.commission_position_holders")
    await restore()
    await sql().query("delete from public.commission_change_log")
})

describe("who has their score typed", () => {
    it("is a head, whose score is never worked out by itself, and anyone with too few grades", async () => {
        // While the cycle runs too, with the facts still there.
        for (const day of [LAST, FIRST_DAY]) {
            await today(day)
            const head = await read("outsider")
            expect(head, day).toMatchObject({ score: null, reason: "head", gradesHalf: 74, grades: { count: 5 } })
            expect(head, day).not.toHaveProperty("scoreExact")
            expect((await read("ordinary")).score, day).toBe(74)
        }
        expect(await standing("outsider")).toEqual({ score: null, source: null, fixed: false, open: "to_type", reason: "head" })
        expect(await standing("technical")).toEqual({ score: null, source: null, fixed: false, open: "to_type", reason: "few_grades" })
        expect(await standing("ordinary")).toEqual({ score: 74, source: "computed", fixed: false, open: null, reason: null })
        // A 5th grade in time is enough.
        await task("technical", 5)
        expect(await standing("technical")).toMatchObject({ score: 90, open: null })
    })

    it("counts as a head whoever held the manager position on any day of the cycle, and in Sales by an SOR won in it", async () => {
        const manager = (starts_on, ends_on) =>
            ok(svc().from("commission_position_holders").update({ starts_on, ends_on }).eq("position_id", positions["Office Lead"]), "days")
        const head = async () => (await standing("outsider")).reason === "head"
        for (const [from, to, is] of [[null, "2026-03-31", false], [null, CYCLE, true], ["2026-06-10", "2026-06-10", true], [null, "2026-09-29", true], [LAST, null, true], ["2026-10-01", null, false]]) {
            await manager(from, to)
            expect(await head(), `${from} to ${to}`).toBe(is)
        }
        // While the cycle runs, not before the day they start.
        await today("2026-06-09")
        await manager("2026-06-10", null)
        expect(await head()).toBe(false)
        await today("2026-06-10")
        expect(await head()).toBe(true)
        // Replaced in the middle: both of them.
        await today(FIRST_DAY)
        await manager(null, "2026-08-31")
        await ok(svc().from("commission_position_holders").insert({ position_id: positions["Office Lead"], employee_id: ids.technical, starts_on: "2026-09-01" }), "next head")
        expect([(await standing("outsider")).reason, (await standing("technical")).reason]).toEqual(["head", "head"])
        await svc().from("commission_position_holders").delete().eq("position_id", positions["Office Lead"]).eq("employee_id", ids.technical)
        await manager(null, null)
        expect((await standing("head")).reason).toBe("few_grades")
        for (const [day, is] of [["2026-03-31", false], [CYCLE, true], [LAST, true], ["2026-10-01", false]]) {
            const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, salesDirectorId: ids.head })
            sors.push(id)
            await ok(svc().from("sales_opportunities").update({ project_type: "CP", contract_date: day }).eq("id", id), "sor")
            expect((await standing("head")).reason === "head", day).toBe(is)
            await svc().from("sales_opportunities").delete().eq("id", id)
        }
    })
})

describe("typing and changing a score", () => {
    it("is for the first Final Approver, and for the second on the first one's own; not a Super Admin, not a head", async () => {
        for (const key of ["superAdmin", "warehouse", "outsider", "hr", "finance", "ordinary", "deleted"]) {
            expect((await type(key, "outsider", 60)).error?.code, key).toBe("42501")
            expect((await type(key, "ordinary", 60)).error?.code, key).toBe("42501")
        }
        await done(type("ipasSigner", "outsider", 60))
        await done(type("ipasSigner", "warehouse", 61))
        const { error } = await type("ipasSigner", "ipasSigner", 100)
        expect(error).toMatchObject({ code: "42501", message: expect.stringContaining("your own score") })
        await done(type("warehouse", "ipasSigner", 62))
        expect([await standing("outsider"), await standing("warehouse"), await standing("ipasSigner")].map((s) => s.score)).toEqual([60, 61, 62])
        expect((await inList("ipasSigner", "outsider")).canDecide).toBe(true)
        expect((await inList("ipasSigner", "ipasSigner")).canDecide).toBe(false)
        expect((await inList("warehouse", "ipasSigner")).canDecide).toBe(true)
        expect((await list("superAdmin")).people.some((p) => p.canDecide)).toBe(false)
    })

    it("says what to set when a place on the list is empty", async () => {
        await setFinalApprovers("ipasSigner")
        const missing = { code: "22023", message: expect.stringContaining("Settings > Approvers") }
        expect((await type("ipasSigner", "ipasSigner", 60)).error).toMatchObject(missing)
        await done(type("ipasSigner", "outsider", 60))
        await setFinalApprovers(null, "warehouse")
        expect((await type("warehouse", "outsider", 61)).error).toMatchObject(missing)
        expect((await type("ordinary", "outsider", 61)).error?.code).toBe("42501")
    })

    it("waits until the cycle is over", async () => {
        await today(LAST)
        expect((await type("ipasSigner", "outsider", 60)).error?.code).toBe("22023")
        expect((await inList("ipasSigner", "outsider"))).toMatchObject({ open: null, canDecide: false })
        await today(FIRST_DAY)
        await done(type("ipasSigner", "outsider", 60))
    })

    it("takes a whole number from 0 to 100 and a reason", async () => {
        for (const bad of [-1, 101, 70.5, null]) expect((await type("ipasSigner", "outsider", bad)).error?.code, String(bad)).toBe("22023")
        for (const reason of [null, "", "  "]) expect((await type("ipasSigner", "ordinary", 60, reason)).error?.code).toBe("22023")
        expect(await standing("ordinary")).toMatchObject({ score: 74, source: "computed" })
        await done(type("ipasSigner", "outsider", 0))
        await done(type("ipasSigner", "outsider", 100))
        expect((await type("ipasSigner", "outsider", 100)).error?.code).toBe("22023")
        expect((await call("ipasSigner", "commission_set_kpi_score", { p_employee_id: ids.deleted, p_cycle: CYCLE, p_score: 1, p_reason: "x" })).error?.code).toBe("P0002")
    })

    it("keeps every old score, with who and why, and tells the person", async () => {
        await done(type("ipasSigner", "ordinary", 80, "Two grades came in late"))
        await done(type("ipasSigner", "ordinary", 78, "Typing mistake"))
        // A grade that comes in now moves nothing: a person decided it.
        await task("ordinary", 1)
        const data = await read("ordinary")
        expect(data).toMatchObject({ score: 78, standing: { source: "changed", fixed: false, open: null, decider: { id: ids.ipasSigner } } })
        expect(data.standing.history.map(({ action, old, new: now, note, by }) => [action, old, now, note, by.id])).toEqual([
            ["changed", 74, 80, "Two grades came in late", ids.ipasSigner], ["changed", 80, 78, "Typing mistake", ids.ipasSigner],
        ])
        const told = await bells("ordinary")
        expect(told.map((b) => b.title)).toEqual(["Your KPI Score went from 74 to 80", "Your KPI Score went from 80 to 78"])
        expect(told[0]).toMatchObject({ type: "KPI_SCORE_DECIDED", reference_id: CYCLE, message: expect.stringContaining("Two grades came in late") })
        await done(type("ipasSigner", "outsider", 60, "Good results"))
        expect((await read("outsider")).standing).toMatchObject({ source: "typed", history: [{ action: "typed", old: null, new: 60 }] })
    })

    it("has nothing to change while the grade values are not set", async () => {
        await sql().query("delete from public.commission_grade_points")
        try {
            expect(await standing("ordinary")).toMatchObject({ score: null, open: "grade_points", reason: "no_grade_points" })
            expect((await type("ipasSigner", "ordinary", 60)).error?.message).toContain("Formula tab")
            await done(type("ipasSigner", "technical", 60))
            await today(EIGHTH)
            await daily()
            expect(await standing("ordinary")).toMatchObject({ fixed: false, open: "grade_points" })
        } finally {
            await done(call("superAdmin", "commission_set_grade_points", { p_points: POINTS }))
        }
        await daily()
        expect(await standing("ordinary")).toMatchObject({ score: 74, fixed: true })
    })
})

describe("a question", () => {
    it("is accepted from the day after the cycle to the 7th day, and refused on the 8th", async () => {
        for (const [day, accepted] of [[LAST, false], [FIRST_DAY, true], [SEVENTH, true], [EIGHTH, false]]) {
            await clear()
            for (const grade of [5, 5, 4, 4, 3]) await task("ordinary", grade)
            await today(day)
            expect((await read("ordinary")).standing.canQuestion, day).toBe(accepted)
            const { error } = await question("ordinary")
            expect(error?.code, day).toBe(accepted ? undefined : "22023")
            if (day === EIGHTH) expect(error.message).toBe("Questions about this score closed on Oct 7, 2026.")
            expect((await standing("ordinary")).open, day).toBe(accepted ? "question" : null)
        }
    })

    it("goes to the Final Approver who decides, with its note", async () => {
        expect((await question("ordinary", "  ")).error?.code).toBe("22023")
        expect((await question("deleted")).error?.code).toBe("42501")
        await done(question("ordinary", "My June task has no grade"))
        await done(question("ipasSigner", "About mine"))
        expect(await bells("ipasSigner")).toEqual([
            { type: "KPI_SCORE_QUESTION", title: expect.stringContaining("questioned their KPI Score"), message: "Apr to Sep 2026: My June task has no grade", reference_id: `${CYCLE}~${ids.ordinary}` },
        ])
        expect(await bells("warehouse")).toHaveLength(1)
        expect((await read("ipasSigner", "ordinary")).standing).toMatchObject({ open: "question", canDecide: true, canQuestion: false, question: { note: "My June task has no grade" }, answer: null })
    })

    it("is asked once: not again while it waits, and not after the answer", async () => {
        await done(question("ordinary"))
        expect((await question("ordinary")).error).toMatchObject({ code: "22023", message: expect.stringContaining("waiting for an answer") })
        for (const key of ["superAdmin", "warehouse", "outsider", "ordinary"]) expect((await answer(key, "ordinary")).error?.code, key).toBe("42501")
        expect((await answer("ipasSigner", "ordinary", " ")).error?.code).toBe("22023")
        await done(answer("ipasSigner", "ordinary", "That task ended in October"))
        expect((await question("ordinary")).error).toMatchObject({ code: "22023", message: expect.stringContaining("already answered") })
        expect((await answer("ipasSigner", "ordinary")).error?.code).toBe("AP409")
        const data = await read("ordinary")
        expect(data).toMatchObject({ score: 74, standing: { source: "computed", open: null, canQuestion: false, answer: { note: "That task ended in October", by: { id: ids.ipasSigner } } } })
        expect(data.standing.history.map((h) => [h.action, h.old, h.new, h.note])).toEqual([["questioned", null, null, "One grade is missing"], ["answered", 74, 74, "That task ended in October"]])
        expect((await bells("ordinary"))[0].message).toBe("Apr to Sep 2026, your score stays 74. Answer: That task ended in October")
    })

    it("is answered by a change too, whose reason is the answer", async () => {
        await done(question("ordinary"))
        await done(type("ipasSigner", "ordinary", 80, "You are right"))
        expect(await read("ordinary")).toMatchObject({ score: 80, standing: { open: null, canQuestion: false, answer: { note: "You are right" } } })
        expect((await question("ordinary")).error?.code).toBe("22023")
    })

    it("can be about a score that is typed, or not typed yet; typing it is then the answer", async () => {
        await done(type("ipasSigner", "outsider", 60))
        await done(question("outsider", "Why 60?"))
        expect((await standing("outsider")).open).toBe("question")
        await done(question("technical", "Two of my tasks were never graded"))
        expect((await standing("technical")).open).toBe("to_type")
        expect((await answer("ipasSigner", "technical")).error?.code).toBe("22023")
        await done(type("ipasSigner", "technical", 70, "Counted them"))
        expect((await read("technical")).standing).toMatchObject({ open: null, source: "typed", answer: { note: "Counted them" } })
    })
})

describe("fixing", () => {
    it("happens by itself after the 7th day, with a copy, and a later grade moves nothing", async () => {
        const id = await task("ordinary", 5) // (74 x 5 + 90) / 6 = 76.67
        await today(SEVENTH)
        expect(await daily()).toMatchObject({ fixed: 0, failed: 0 })
        await regrade(id, 3) // 70
        expect(await standing("ordinary")).toMatchObject({ score: 70, fixed: false })
        await today(EIGHTH)
        expect((await daily()).fixed).toBeGreaterThan(0)
        await regrade(id, 1)
        await task("ordinary", 1)
        await done(call("superAdmin", "commission_set_grade_points", { p_points: POINTS.map((p) => ({ ...p, points: 20 })) }))
        try {
            expect(await standing("ordinary")).toMatchObject({ score: 70, source: "computed", fixed: true, open: null })
            const data = await read("ordinary")
            expect(data).toMatchObject({ score: 70, gradesHalf: 70, grades: { count: 6 } })
            expect(data.tasks.map((t) => t.points).sort()).toEqual([50, 50, 70, 70, 90, 90])
            expect(await inList("hr", "ordinary")).toMatchObject({ score: 70, fixed: true, grades: { count: 6 } })
            // Once: a second run changes and records nothing.
            expect(await daily()).toEqual({ fixed: 0, told: 0, failed: 0 })
            expect((await read("ordinary")).standing.history).toEqual([expect.objectContaining({ action: "fixed", new: 70, by: null })])
        } finally {
            await done(call("superAdmin", "commission_set_grade_points", { p_points: POINTS }))
        }
    })

    it("is done by the first reader when the daily job did not run", async () => {
        await today(EIGHTH)
        expect((await read("ordinary")).standing.fixed).toBe(true)
        await task("ordinary", 1)
        expect((await read("ordinary")).score).toBe(74)
        // The list does it for everyone on it.
        for (const grade of [5, 5, 5, 5, 5]) await task("support", grade)
        expect(await inList("hr", "support")).toMatchObject({ score: 90, fixed: true })
        await task("support", 1)
        expect(await inList("hr", "support")).toMatchObject({ score: 90, fixed: true })
    })

    it("waits for an open question, and follows its answer", async () => {
        await today(SEVENTH)
        await done(question("ordinary"))
        await today("2026-10-20")
        await daily()
        const id = await task("ordinary", 1)
        expect(await standing("ordinary")).toMatchObject({ score: 63, fixed: false, open: "question" })
        await done(answer("ipasSigner", "ordinary"))
        await regrade(id, 5)
        expect(await standing("ordinary")).toMatchObject({ score: 63, fixed: true, open: null })
        expect((await read("ordinary")).standing.history.map((h) => h.action)).toEqual(["questioned", "answered", "fixed"])
    })

    it("waits for a score to type, which grades that come later don't replace", async () => {
        await today(EIGHTH)
        await daily()
        await task("technical", 5)
        // No longer a head, but they were on the last day when the 7 days ended.
        await ok(svc().from("commission_position_holders").update({ ends_on: "2026-08-01" }).eq("position_id", positions["Office Lead"]), "days")
        try {
            expect(await standing("technical")).toMatchObject({ score: null, fixed: false, open: "to_type", reason: "few_grades" })
            expect(await standing("outsider")).toMatchObject({ score: null, open: "to_type", reason: "head" })
            await done(type("ipasSigner", "technical", 55))
            expect(await standing("technical")).toEqual({ score: 55, source: "typed", fixed: true, open: null, reason: null })
            // It came after the 7 days, so it can't be questioned any more.
            expect((await read("technical")).standing.canQuestion).toBe(false)
            expect((await question("technical")).error?.code).toBe("22023")
            expect((await bells("technical")).at(-1).message).not.toContain("question")
        } finally {
            await ok(svc().from("commission_position_holders").update({ ends_on: null }).eq("position_id", positions["Office Lead"]), "days")
        }
    })

    it("still allows a change with a reason, from the score that was fixed", async () => {
        await today(EIGHTH)
        await daily()
        await task("ordinary", 1)
        expect((await type("superAdmin", "ordinary", 80)).error?.code).toBe("42501")
        await done(type("ipasSigner", "ordinary", 80))
        expect(await standing("ordinary")).toEqual({ score: 80, source: "changed", fixed: true, open: null, reason: null })
        expect((await read("ordinary")).standing.history.map((h) => [h.action, h.old, h.new])).toEqual([["fixed", null, 74], ["changed", 74, 80]])
    })

    it("refuses a change once an Approved release used the score", async () => {
        const { rows: [{ f }] } = await sql().query("select pg_get_functiondef('public._commission_kpi_score_used'::regproc) as f")
        await sql().query("create or replace function public._commission_kpi_score_used(p_employee_id uuid, p_cycle date) returns boolean language sql stable set search_path = public as $$ select true $$")
        try {
            expect((await type("ipasSigner", "ordinary", 80)).error?.code).toBe("AP409")
            expect((await read("ipasSigner", "ordinary")).standing.canDecide).toBe(false)
        } finally {
            await sql().query(f)
        }
    })
})

describe("telling people", () => {
    it("happens once, the day after the cycle ends", async () => {
        await today(LAST)
        expect(await daily()).toEqual({ fixed: 0, told: 0, failed: 0 })
        await today(FIRST_DAY)
        expect((await daily()).told).toBeGreaterThan(10)
        expect(await bells("ordinary")).toEqual([{
            type: "KPI_SCORE_READY", title: "Your KPI Score for Apr to Sep 2026", reference_id: CYCLE,
            message: "It is 74 out of 100. You can send a question until Oct 7, 2026.",
        }])
        expect((await bells("outsider"))[0].message).toMatch(/^You lead a department, so .+ will type it\. You can send a question until Oct 7, 2026\.$/)
        expect((await bells("technical"))[0].message).toContain("too few grades")
        expect(await bells("deleted")).toEqual([])
        const open = (await list("ipasSigner")).people.filter((p) => p.open === "to_type")
        const toType = async (key) => (await bells(key)).filter((b) => b.type === "KPI_SCORES_TO_TYPE")
        expect(await toType("ipasSigner")).toEqual([expect.objectContaining({ title: `KPI Scores to type: ${open.length - 1}`, reference_id: CYCLE })])
        expect((await toType("warehouse"))[0].title).toBe("KPI Scores to type: 1")
        expect((await daily()).told).toBe(0)
        await today("2026-10-02")
        expect((await daily()).told).toBe(0)
        expect(await bells("ordinary")).toHaveLength(1)
    })

    it("points from the running cycle to the one that just ended", async () => {
        // Without naming a cycle, the running one is opened, by the real date. So the day is set around the real one before it.
        const own = async () => (await done(call("ordinary", "commission_kpi_score"))).before
        const all = async (key) => (await done(call(key, "commission_kpi_scores"))).before
        const { rows: [last] } = await sql().query(
            `select b.cycle_start::text as start, b.cycle_end::text as end, (b.cycle_end + 7)::text as seventh, (b.cycle_end + 8)::text as eighth
               from public._commission_cycle((now() at time zone 'Asia/Manila')::date) c cross join public._commission_cycle(c.cycle_start - 1) b`)
        await today(last.seventh)
        await done(question("ordinary", "x", last.start))
        expect(await own()).toEqual({ start: last.start, end: last.end, questionsUntil: last.seventh })
        const { people } = await done(call("hr", "commission_kpi_scores", { p_cycle: last.start }))
        const count = (open) => people.filter((p) => p.open === open).length
        expect(count("to_type")).toBeGreaterThan(0)
        expect(await all("hr")).toEqual({ start: last.start, end: last.end, toType: count("to_type"), questions: count("question"), reviews: 0 })
        expect(await all("outsider")).toBeUndefined()
        await today(last.eighth)
        expect(await own()).toBeUndefined()
        expect((await all("ipasSigner")).toType).toBe(count("to_type"))
    })

    it("carries no amount", async () => {
        await today(FIRST_DAY)
        await daily()
        await done(type("ipasSigner", "outsider", 60))
        const payload = JSON.stringify([await read("outsider"), await list("ipasSigner"), await bells("outsider")])
        expect(payload).not.toMatch(/amount|value|pool|revenue|₱/i)
    })

    it("leaves out every cycle from before this started", async () => {
        const older = "2025-10-01"
        await today("2026-10-08")
        await daily()
        const { rows } = await sql().query("select distinct cycle_start::text from public.commission_kpi_records")
        expect(rows).toEqual([{ cycle_start: CYCLE }])
        const data = await read("ordinary", "ordinary", older)
        expect(data).not.toHaveProperty("standing")
        expect((await question("ordinary", "x", older)).error?.code).toBe("22023")
        expect((await type("ipasSigner", "ordinary", 60, "x", older)).error?.message).toContain("only shown")
        // Every later cycle is in, without anyone adding it.
        await today("2027-04-01")
        await daily()
        const { rows: cycles } = await sql().query("select cycle_start::text, told_at is not null as told from public.commission_kpi_cycles order by 1")
        expect(cycles).toEqual([{ cycle_start: CYCLE, told: true }, { cycle_start: "2026-10-01", told: true }])
    })

    it("runs every day at midnight in Manila", async () => {
        expect((await sql().query("select schedule, command from cron.job where jobname = 'commission-kpi-daily'")).rows)
            .toEqual([{ schedule: "0 16 * * *", command: "select public.commission_kpi_daily();" }])
    })
})

describe("who reads what was written", () => {
    it("is the person, the full view and HR; a head sees their person's score only", async () => {
        await done(question("ordinary", "My head never graded it"))
        for (const key of ["ordinary", "hr", "superAdmin", "finance", "warehouse"]) {
            expect((await read(key, "ordinary")).standing.question.note, key).toBe("My head never graded it")
        }
        const seen = await read("outsider", "ordinary")
        expect(seen).toMatchObject({ score: 74, standing: { open: "question", canDecide: false } })
        for (const field of ["question", "answer", "history"]) expect(seen.standing).not.toHaveProperty(field)
        expect(JSON.stringify([seen, await list("outsider")])).not.toContain("never graded")
        expect((await call("technical", "commission_kpi_score", { p_employee_id: ids.ordinary, p_cycle: CYCLE })).error?.code).toBe("42501")
    })

    it("goes through the functions only", async () => {
        const admin = await clientFor("superAdmin")
        for (const table of ["commission_kpi_records", "commission_kpi_events", "commission_kpi_cycles"]) {
            expect((await admin.from(table).select("*")).error?.code, table).toBe("42501")
            expect((await admin.from(table).insert({ cycle_start: CYCLE })).error?.code, table).toBe("42501")
        }
        for (const [fn, args] of [
            ["_commission_kpi_standings", { p_people: null, p_day: CYCLE }], ["_commission_kpi_settle", { p_day: CYCLE }],
            ["_commission_kpi_decider", { p_employee_id: ids.ordinary }], ["commission_kpi_daily", {}],
        ]) expect((await admin.rpc(fn, args)).error?.code, fn).toBe("42501")
    })
})
