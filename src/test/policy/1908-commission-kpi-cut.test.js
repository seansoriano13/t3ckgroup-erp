/**
 * The KPI Score lowers a release share, and the chain of cuts it is the first step of (#1908, ADR 0067).
 * 20270131205000_1908_commission_kpi_cut.sql
 *
 * It runs in one finished cycle, 1 April to 30 September 2026, with the day cuts start moved to its first day and
 * the day of the KPI rules set by replacing _commission_kpi_today(). Every percentage here is made up.
 * dealOwner owns every SOR (80% of Sales) and head is its Sales Director (20%). In Operations, technical is the
 * Rigger (70%) and outsider the Lead and head (30%). ipasSigner is the first Final Approver, warehouse the second,
 * checkByTwo is on the Commission Management list.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"
import { approveWholeRelease, clearFinalApproval, finalYes, ok, setFinalApprovers, useCommissionSetup } from "./support/commission.js"
import { purgeEngine } from "./support/approvalContract.js"
import { bandsFromRows } from "../../components/sor/commission/bandRows.js"
import { KPI_TABLE } from "../../components/sor/commission/kpiView.js"

const svc = () => serviceClient()
const CYCLE = "2026-04-01"
const [LAST, SEVENTH, EIGHTH, LATER] = ["2026-09-30", "2026-10-07", "2026-10-08", "2026-10-20"]
const TICKS = ["full_collection", "finance_validation", "project_completion", "hr_clearance"]
const POINTS = [[1, 10], [2, 30], [3, 50], [4, 70], [5, 90]].map(([grade, points]) => ({ grade, points }))
const band = (from, to, keep = null) => ({ from, to, keep })
const BANDS = [band(80, 100, 100), band(60, 79, 75), band(20, 59, 40), band(0, 19)]
const [FIRST, SECOND] = ["ipasSigner", "warehouse"]

let restore
let realToday
let realCycles
let realStart
const departments = {}
const positions = {}
const made = []
let tasks = []

const call = async (key, fn, args = {}) => (await clientFor(key)).rpc(fn, args)
const done = async (result) => {
    const { data, error } = await result
    expect(error).toBeNull()
    return data
}
const run = async (text, values) => (await sql().query(text, values)).rows
const today = (day) =>
    run(`create or replace function public._commission_kpi_today() returns date language sql stable set search_path = public as $$ select '${day}'::date $$`)
const startOn = (day) => run("update public.commission_cut_start set starts_on = $1", [day])
const setBands = (bands, key = "superAdmin") => call(key, "commission_set_kpi_bands", { p_bands: bands })
const score = (person, value, by = person === FIRST ? SECOND : FIRST) =>
    call(by, "commission_set_kpi_score", { p_employee_id: ids[person], p_cycle: CYCLE, p_score: value, p_reason: "Made-up reason" })
/** Everyone with a share gets a score, the cycle's 7 days are over. */
async function scores(values = {}) {
    for (const [person, value] of Object.entries({ dealOwner: 90, head: 90, technical: 90, outsider: 90, ...values })) {
        if (value != null) await done(score(person, value))
    }
}
const propose = (key, person, percent, reason = "Made-up reason") =>
    call(key, "commission_propose_kpi_keep", { p_employee_id: ids[person], p_cycle: CYCLE, p_percent: percent, p_reason: reason })
const agree = (key, person, percent) => call(key, "commission_agree_kpi_keep", { p_employee_id: ids[person], p_cycle: CYCLE, p_percent: percent })

async function readySor(values = {}) {
    const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, salesDirectorId: ids.head })
    made.push(id)
    await ok(svc().from("sales_opportunities").update({ project_type: "SSP", contract_date: "2026-05-11", ...values }).eq("id", id), "sor")
    for (const condition of TICKS) {
        await done(call("superAdmin", "commission_tick_condition", { p_opportunity_id: id, p_condition: condition, p_collected_on: condition === "full_collection" ? "2026-06-05" : null }))
    }
    return id
}
const newRelease = (kind = "november", year = 2026) => done(call("superAdmin", "commission_create_release", { p_kind: kind, p_year: year }))
const linesOf = (releaseId) => ok(svc().from("commission_release_lines").select("id, opportunity_id").eq("release_id", releaseId).eq("status", "in_release"), "lines")
const approveLine = (lineId) => done(call("checkByTwo", "approval_answer", { p_type: "commission_line", p_record: lineId, p_step: "approve", p_answer: "approved" }))
const adjust = (lineId, person, percent) =>
    done(call("checkByTwo", "commission_set_adjustment", { p_line_id: lineId, p_employee_id: ids[person], p_percent: percent, p_reason: "Lost the papers" }))
/** A Draft of the cycle's release with its lines approved, and the SORs on it. */
async function ready({ sors = [{}], adjusted = {}, kind, year } = {}) {
    const opportunities = []
    for (const values of sors) opportunities.push(await readySor(values))
    const releaseId = await newRelease(kind, year)
    for (const { id } of await linesOf(releaseId)) {
        for (const [person, percent] of Object.entries(adjusted)) await adjust(id, person, percent)
        await approveLine(id)
    }
    return { releaseId, sorId: opportunities[0], opportunities }
}
const shown = (releaseId, key = "finance") => done(call(key, "commission_release", { p_release_id: releaseId }))
const personOn = (line, key) => line.people.find((p) => p.employee.id === ids[key])
const paidTo = async (releaseId, key) => personOn((await shown(releaseId)).lines[0], key).releaseAmount
const view = (key, id) => done(call(key, "commission_sor_view", { p_opportunity_id: id }))
const nameOf = async (key) => (await run("select name from public.employees where id = $1", [ids[key]]))[0].name
const refusal = async (releaseId, key = FIRST) => (await finalYes(key, releaseId)).error
const cents = (n) => Math.round(n * 100)
const total = (list, of) => list.reduce((sum, x) => sum + of(x), 0)
/** The sum rules, to the centavo: share - cuts = paid for each person, and released + kept + not assigned + rounding = the pool. */
const expectAddsUp = (line) => {
    for (const p of line.people) expect(cents(p.amount) - total(p.cuts, (c) => cents(c.amount)), p.employee.name).toBe(cents(p.releaseAmount))
    expect(cents(line.releaseAmount)).toBe(total(line.people, (p) => cents(p.releaseAmount)))
    expect(cents(line.releaseAmount) + cents(line.keptByCompany) + cents(line.unassignedAmount) + cents(line.rounding)).toBe(cents(line.commissionPool))
    expect(line.keptByCompany).toBeGreaterThanOrEqual(0)
}

const clear = async () => {
    await run("delete from public.commission_releases")
    await run("delete from public.commission_release_conditions")
    for (const table of ["commission_kpi_reviews", "commission_kpi_events", "commission_kpi_records", "commission_kpi_bands", "commission_change_log"]) await run(`delete from public.${table}`)
    await run("delete from public.notifications where type like 'KPI_SCORE%' or type like 'COMMISSION%'")
    if (tasks.length) await svc().from("tasks").delete().in("id", tasks.splice(0))
    if (made.length) await svc().from("sales_opportunities").delete().in("id", made.splice(0))
}

beforeAll(async () => {
    await ensureCastLoaded()
    restore = await useCommissionSetup()
    realToday = (await run("select pg_get_functiondef('public._commission_kpi_today'::regproc) as f"))[0].f
    realCycles = await run("select cycle_start::text, told_at from public.commission_kpi_cycles")
    realStart = (await run("select starts_on::text as d from public.commission_cut_start"))[0].d
    await run("insert into public.commission_kpi_cycles (cycle_start) values ($1) on conflict do nothing", [CYCLE])
    await run("delete from public.commission_position_holders")
    for (const d of await ok(svc().from("commission_departments").select("id, key"), "departments")) departments[d.key] = d.id
    for (const [name, percent, holder] of [["Rigger", 70, "technical"], ["Operations Lead", 30, "outsider"]]) {
        positions[name] = (await ok(svc().from("commission_positions").insert({ department_id: departments.operations, name, allocation_percent: percent }).select("id").single(), name)).id
        await ok(svc().from("commission_position_holders").insert({ position_id: positions[name], employee_id: ids[holder] }), "holder")
    }
    await done(call("superAdmin", "commission_set_manager_position", { p_department_id: departments.operations, p_position_id: positions["Operations Lead"] }))
    await done(call("superAdmin", "commission_set_grade_points", { p_points: POINTS }))
    await ok(svc().from("ipas_signer_lists").insert({ list_key: "commission_management", employee_id: ids.checkByTwo }), "management")
    await run("update public.employees set employment_status = 'Regular' where id = any($1) and not is_deleted", [Object.values(ids)])
})
beforeEach(async () => {
    await clear()
    await setFinalApprovers(FIRST, SECOND)
    await today(LATER)
    await startOn(CYCLE)
    await done(setBands(BANDS))
})
afterAll(async () => {
    await clear()
    await run(realToday)
    await startOn(realStart)
    await run("delete from public.commission_kpi_cycles")
    for (const c of realCycles) await run("insert into public.commission_kpi_cycles (cycle_start, told_at) values ($1, $2)", [c.cycle_start, c.told_at])
    await run("delete from public.commission_grade_points")
    await run("delete from public.commission_position_holders")
    await svc().from("ipas_signer_lists").delete().eq("list_key", "commission_management")
    await restore()
    await run("delete from public.commission_change_log")
    await purgeEngine("commission_line")
    await clearFinalApproval()
})

describe("the KPI table", () => {
    it.each([
        ["a gap of one", [band(61, 100, 90), band(0, 59)], "no row holds 60"],
        ["a wider gap", [band(66, 100, 90), band(0, 59)], "no row holds 60 to 65"],
        ["an overlap", [band(59, 100, 90), band(0, 59)], "both hold 59"],
        ["two of the same row", [band(60, 100, 90), band(60, 100, 90), band(0, 59)], "both hold 60"],
        ["nothing for 0", [band(60, 100, 90), band(1, 59, 50)], "no row holds 0"],
        ["nothing for 100", [band(60, 99, 90), band(0, 59)], "no row holds 100"],
        ["nothing above 89", [band(60, 89, 90), band(0, 59)], "no row holds 90 to 100"],
        ["a score that is not whole", [band(59.5, 100, 90), band(0, 59)], "whole numbers"],
        ["a score above 100", [band(60, 101, 90), band(0, 59)], "whole numbers"],
        ["a row the wrong way round", [band(100, 60, 90), band(0, 59)], "wrong way"],
        ["a percentage on the lowest row", [band(60, 100, 90), band(0, 59, 10)], "lowest row takes no percentage"],
        ["no percentage on another row", [band(60, 100), band(0, 59)], "Type what a person keeps"],
        ["more than 100 percent", [band(60, 100, 101), band(0, 59)], "Type what a person keeps"],
        ["one row", [band(0, 100)], "at least two rows"],
        ["words", [{ from: "a", to: 100, keep: 3 }, band(0, 59)], "Each row needs"],
        ["nothing", null, "at least two rows"],
    ])("refuses %s, and keeps the old one", async (_what, bands, says) => {
        expect((await setBands(bands)).error).toMatchObject({ code: "22023", message: expect.stringContaining(says) })
        expect(await run("select from_score as from, to_score as to, keep_percent::float as keep from public.commission_kpi_bands order by 1 desc")).toEqual(BANDS)
    })

    it("is typed by a Super Admin only, read by everyone, and keeps who changed it", async () => {
        for (const key of ["finance", FIRST, "checkByTwo", "hr", "ordinary", "deleted"]) expect((await setBands(BANDS, key)).error?.code, key).toBe("42501")
        const client = await clientFor("ordinary")
        expect((await client.from("commission_kpi_bands").select("from_score")).data).toHaveLength(4)
        expect((await (await clientFor("superAdmin")).from("commission_kpi_bands").delete().eq("from_score", 0)).error?.code).toBe("42501")
        // In any order. The same table again is no change.
        await done(setBands([band(0, 49), band(50, 100, 62.5)]))
        await done(setBands([band(50, 100, 62.5), band(0, 49)]))
        const log = await run("select subject, old_value, new_value, actor_id from public.commission_change_log order by created_at")
        expect(log).toHaveLength(2)
        expect(log[1]).toEqual({ subject: "kpi_bands", old_value: BANDS, new_value: [band(50, 100, 62.5), band(0, 49)], actor_id: ids.superAdmin })
    })

    it("takes what the form on the Formula tab sends, which leaves no gap", async () => {
        for (const rows of [[["100", "90"]], [["1", "90"]], [["90", "100"], ["89", "62.5"], ["7", "0"]]]) {
            const { bands } = bandsFromRows([...rows.map(([from, value]) => ({ from, value })), { from: "0", value: "" }], KPI_TABLE)
            await done(setBands(bands))
            expect(await run("select from_score as from, to_score as to, keep_percent::float as keep from public.commission_kpi_bands order by 1 desc")).toEqual(bands)
        }
    })

    it("is read after the score is rounded to a whole number", async () => {
        for (let i = 0; i < 5; i++) {
            tasks.push((await ok(svc().from("tasks").insert({ logged_by: ids.technical, task_description: `${MARKER} cut`, project_title: `${MARKER} cut`, end_at: "2026-06-10T12:00:00+08:00", grade: 3, status: "COMPLETED" }).select("id").single(), "task")).id)
        }
        await today(SEVENTH) // not fixed yet, so it follows the grades
        const { releaseId } = await ready()
        try {
            for (const [worth, whole, keeps] of [[59.49, 59, 40], [59.5, 60, 75], [79.49, 79, 75], [79.5, 80, 100]]) {
                await done(call("superAdmin", "commission_set_grade_points", { p_points: POINTS.map((p) => (p.grade === 3 ? { grade: 3, points: worth } : p)) }))
                const person = personOn((await shown(releaseId)).lines[0], "technical")
                expect(cents(person.releaseAmount), String(worth)).toBe(cents((person.amount * keeps) / 100))
                if (keeps < 100) expect(person.cuts[0]).toMatchObject({ key: "kpi", percent: 100 - keeps, detail: { score: whole } })
                else expect(person.cuts).toEqual([])
            }
        } finally {
            await done(call("superAdmin", "commission_set_grade_points", { p_points: POINTS }))
        }
    })
})

describe("the day cuts start", () => {
    it("is 1 April 2027: the catch-up and May 2027 have no KPI cut, November 2027 is the first with one", async () => {
        expect(realStart).toBe("2027-04-01")
        await startOn(realStart)
        await score("dealOwner", 30)
        for (const [kind, year, contract, collected, cuts] of [
            ["catch_up", 2026, "2026-05-11", "2026-06-05", false], ["may", 2027, "2027-03-31", "2027-04-05", false], ["november", 2027, "2027-04-01", "2027-04-05", true],
        ]) {
            await run("delete from public.commission_releases")
            const id = await readySor({ contract_date: contract })
            await run("update public.commission_release_conditions set collected_on = $2 where opportunity_id = $1 and condition = 'full_collection'", [id, collected])
            const releaseId = await newRelease(kind, year)
            const release = await shown(releaseId)
            expect(release.lines.some((l) => l.opportunityId === id), kind).toBe(true)
            expect(release.lines.flatMap((l) => l.people.flatMap((p) => p.cuts)), kind).toEqual([])
            // The November release waits for scores that are not there yet; the others need none.
            expect(release.open.map((o) => o.kind), `${kind} ${year}`).toEqual(cuts ? ["kpi_window"] : [])
        }
    })

    it("counts from the first day of the release's cycle, a day on each side", async () => {
        await scores({ dealOwner: 60 })
        const { releaseId } = await ready()
        const cut = async () => personOn((await shown(releaseId)).lines[0], "dealOwner").cuts.length
        for (const [day, cuts] of [["2026-03-31", 1], [CYCLE, 1], ["2026-04-02", 0]]) {
            await startOn(day)
            expect(await cut(), day).toBe(cuts)
        }
    })

    it("is moved by a Super Admin only, with history, and not to before scores are decided", async () => {
        const move = (day, key = "superAdmin") => call(key, "commission_set_cut_start", { p_day: day })
        for (const key of ["finance", FIRST, "checkByTwo", "hr", "ordinary"]) expect((await move("2027-04-01", key)).error?.code, key).toBe("42501")
        expect((await move(null)).error?.code).toBe("22023")
        expect((await move("2026-03-31")).error).toMatchObject({ code: "22023", message: expect.stringContaining("Apr 1, 2026") })
        await run("delete from public.commission_change_log")
        await done(move("2027-04-01"))
        await done(move("2027-04-01"))
        expect(await run("select subject, old_value, new_value, actor_id from public.commission_change_log")).toEqual([
            { subject: "cut_start", old_value: [{ startsOn: CYCLE }], new_value: [{ startsOn: "2027-04-01" }], actor_id: ids.superAdmin },
        ])
        expect((await (await clientFor("ordinary")).from("commission_cut_start").select("starts_on")).data).toEqual([{ starts_on: "2027-04-01" }])
        expect((await (await clientFor("superAdmin")).from("commission_cut_start").update({ starts_on: CYCLE }).eq("only_one", true)).error?.code).toBe("42501")
    })

    it("cannot move across the cycle of an Approved release", async () => {
        await scores()
        const { releaseId } = await ready()
        const move = (day) => call("superAdmin", "commission_set_cut_start", { p_day: day })
        // Still a Draft: it can.
        await done(move("2026-04-02"))
        await done(move(CYCLE))
        await approveWholeRelease(releaseId)
        expect((await move("2026-04-02")).error).toMatchObject({ code: "AP409", message: expect.stringContaining("November 2026") })
        await startOn("2026-04-02")
        expect((await move(CYCLE)).error?.code).toBe("AP409")
        await done(move("2027-04-01"))
    })
})

describe("the chain", () => {
    it("takes the KPI cut first and the Commission Adjustment from what is left, and says why for each", async () => {
        await scores({ dealOwner: 65, technical: 25 })
        const { releaseId } = await ready({ adjusted: { dealOwner: 10 } })
        const [line] = (await shown(releaseId)).lines
        const owner = personOn(line, "dealOwner")
        const kpi = Math.round(cents(owner.amount) * 0.25)
        expect(owner.cuts.map((c) => [c.key, c.percent])).toEqual([["kpi", 25], ["adjustment", 10]])
        expect(owner.cuts[0]).toMatchObject({ reason: "A score of 65 for Apr to Sep 2026. The KPI table pays 75% of the share.", detail: { score: 65, from: 60, to: 79, keep: 75 } })
        expect(owner.cuts[1].reason).toBe("Lost the papers")
        expect(Math.abs(cents(owner.cuts[0].amount) - kpi)).toBeLessThanOrEqual(1)
        // 75% and then 90% of that: not 100 - 25 - 10.
        expect(Math.abs(cents(owner.releaseAmount) - cents(owner.amount) * 0.675)).toBeLessThanOrEqual(1)
        expect(personOn(line, "technical").cuts).toMatchObject([{ key: "kpi", percent: 60 }])
        expect(personOn(line, "head").cuts).toEqual([])
        expectAddsUp(line)
    })

    it("uses the score of the release's own cycle for a sale from an earlier one too", async () => {
        await scores({ dealOwner: 65 })
        const { releaseId, opportunities } = await ready({ sors: [{}, { contract_date: "2026-02-10" }] })
        const { lines } = await shown(releaseId)
        expect(lines).toHaveLength(2)
        const early = lines.find((l) => l.opportunityId === opportunities[1])
        expect(personOn(early, "dealOwner").cuts).toMatchObject([{ key: "kpi", percent: 25, detail: { score: 65 } }])
    })

    it("gives the same as taking one cut and then the other, on awkward amounts", async () => {
        const chain = async (shares) => (await run("select public._commission_cut_chain($1) as r", [JSON.stringify(shares)]))[0].r
        const step = (n, percent) => ({ step: n, key: n < 2000 ? "kpi" : "adjustment", percent, reason: "r" })
        for (const amount of [0.01, 0.05, 33.335, 100 / 3, 410.7142857, 99999.995]) {
            for (const [a, b] of [[25, 10], [33.33, 66.67], [0.01, 99.99], [100, 50], [0, 12.5]]) {
                const both = await chain([{ amount, steps: [step(1001, a), step(4001, b)] }])
                const one = await chain([{ amount, steps: [step(1001, a)] }])
                const then = await chain([{ amount: one.left, steps: [step(4001, b)] }])
                expect(both.paid, `${amount} ${a} ${b}`).toBe(then.paid)
                expect(cents(amount) - total(both.cuts, (c) => cents(c.amount)) - cents(both.paid)).toBe(0)
                expect(both.cuts).toHaveLength([a, b].filter(Boolean).length)
            }
        }
        // A step that only one of two shares has, and one they have in common.
        const mixed = await chain([{ amount: 100, steps: [step(1001, 10), step(4001, 50)] }, { amount: 50, steps: [step(1001, 10)] }])
        expect(mixed).toMatchObject({ paid: 90, cuts: [{ key: "kpi", amount: 15 }, { key: "adjustment", amount: 45 }] })
    })

    it("adds up to the pool on every line, before and after approval, also with the whole pool assigned", async () => {
        await scores({ dealOwner: 65, technical: 25 })
        const whole = await readySor({ expected_value: 33333.33 })
        await done(call("superAdmin", "commission_set_sor_departments", {
            p_opportunity_id: whole, p_allocations: Object.entries(departments).map(([key, departmentId]) => ({ departmentId, percent: ["sales", "operations"].includes(key) ? 50 : 0 })),
        }))
        const { releaseId } = await ready({ sors: [{ expected_value: 77777.77 }, { expected_value: 1.23 }, { expected_value: 125000.01, project_type: "CP", support_sales_1_id: ids.technical }], adjusted: { technical: 33.33 } })
        const before = (await shown(releaseId)).lines
        expect(before).toHaveLength(4)
        before.forEach(expectAddsUp)
        expect(before.find((l) => l.opportunityId === whole).unassignedAmount).toBe(0)
        await run("update public.employees set employment_status = 'Probationary' where id = $1", [ids.technical])
        try {
            await approveWholeRelease(releaseId)
        } finally {
            await run("update public.employees set employment_status = 'Regular' where id = $1", [ids.technical])
        }
        const after = (await shown(releaseId)).lines
        after.forEach(expectAddsUp)
        const kept = personOn(after[0], "technical")
        expect(kept.cuts.map((c) => c.key)).toEqual(["kpi", "adjustment", "not_regular"])
        expect(kept.cuts[2].amount).toBe(kept.notRegular.keptAmount)
        expect(kept.releaseAmount).toBe(0)
    })

    it("gives a later kind of cut its place, on one department's shares only, and in the list of what is open", async () => {
        // What #1910 will do: replace the sources that are empty now.
        const names = ["_commission_cut_negligence", "_commission_inputs_negligence", "_commission_blockers_negligence"]
        const real = []
        for (const name of names) real.push((await run(`select pg_get_functiondef('public.${name}'::regproc) as f`))[0].f)
        const args = "p_release_id uuid, p_opportunity_id uuid, p_employee_id uuid, p_department_id uuid, p_is_sales boolean, p_inputs jsonb"
        await run("create or replace function public._commission_inputs_negligence(p_release_id uuid, p_people uuid[]) returns jsonb language sql stable set search_path = public as $$ select jsonb_build_object('percent', 20) $$")
        await run(`create or replace function public._commission_cut_negligence(${args}) returns table (percent numeric, reason text, detail jsonb) language sql stable set search_path = public
            as $$ select (p_inputs->>'percent')::numeric, 'Case ' || n, null::jsonb from generate_series(1, 2) n where p_department_id = '${departments.operations}' and not p_is_sales $$`)
        try {
            await scores({ technical: 65 })
            const { releaseId, sorId } = await ready({ sors: [{ project_type: "CP", support_sales_1_id: ids.technical }], adjusted: { technical: 50 } })
            const [line] = (await shown(releaseId)).lines
            const technical = personOn(line, "technical")
            const [sales, operations] = [technical.parts.find((p) => p.role), technical.parts.find((p) => p.position)]
            expect(sales.cuts.map((c) => c.key)).toEqual(["kpi", "adjustment"])
            expect(operations.cuts.map((c) => [c.key, c.reason])).toEqual([["kpi", expect.any(String)], ["negligence", "Case 1"], ["negligence", "Case 2"], ["adjustment", "Lost the papers"]])
            expect(technical.cuts.map((c) => c.key)).toEqual(["kpi", "negligence", "negligence", "adjustment"])
            expect(cents(technical.releaseAmount)).toBe(cents((sales.amount * 0.75 + operations.amount * 0.75 * 0.64) * 0.5))
            expect(personOn(line, "dealOwner").cuts).toEqual([])
            expectAddsUp(line)
            // The head of Operations sees the Operations share with its own cuts, and nothing of the Sales one.
            const byHead = (await view("outsider", sorId)).split
            const share = byHead.departmentShares.flatMap((d) => d.positions ?? []).flatMap((p) => p.holders).find((h) => h.employee.id === ids.technical)
            expect(share.cuts.map((c) => c.key)).toEqual(["kpi", "negligence", "negligence"])
            expect(byHead.salesRoleShares.find((s) => s.employee.id === ids.technical)).not.toHaveProperty("cuts")

            await run(`create or replace function public._commission_blockers_negligence(p_release_id uuid, p_people uuid[], p_inputs jsonb) returns table (kind text, employee_id uuid, opportunity_id uuid, message text)
                language sql stable set search_path = public as $$ select 'negligence_open', null::uuid, '${sorId}'::uuid, 'A case is open.' $$`)
            expect((await shown(releaseId)).open).toEqual([{ kind: "negligence_open", opportunityId: sorId, text: "A case is open." }])
            expect((await refusal(releaseId)).message).toContain("A case is open.")
            await run(real[2])
            await approveWholeRelease(releaseId)
            const [{ cut_inputs: kept }] = await run("select cut_inputs from public.commission_releases where id = $1", [releaseId])
            expect(kept).toMatchObject({ startsOn: CYCLE, negligence: { percent: 20 }, kpi: { table: BANDS } })
            expect(kept).not.toHaveProperty("sales_target")
        } finally {
            for (const f of real) await run(f)
        }
    })
})

describe("what holds up the final approval", () => {
    const kinds = async (releaseId, key) => (await shown(releaseId, key)).open.map((o) => o.kind)

    it("is a KPI table that is not typed", async () => {
        await scores()
        const { releaseId } = await ready()
        await run("delete from public.commission_kpi_bands")
        const release = await shown(releaseId, FIRST)
        expect(release.open).toEqual([{ kind: "kpi_table", text: "The KPI table is not typed yet. A Super Admin types it on the Formula tab." }])
        expect(release.finalApproval.canAnswer).toBe(false)
        expect(await refusal(releaseId)).toMatchObject({ code: "22023", message: expect.stringContaining("The KPI table is not typed yet.") })
        await done(setBands(BANDS))
        expect((await shown(releaseId, FIRST)).finalApproval.canAnswer).toBe(true)
        await done(finalYes(FIRST, releaseId))
    })

    it("is a score someone has to type, naming who and by whom", async () => {
        await scores({ head: null, technical: null })
        const { releaseId } = await ready()
        const { open } = await shown(releaseId, "checkByTwo")
        expect(open.map((o) => [o.kind, o.employee.id]).sort()).toEqual([["kpi_to_type", ids.head], ["kpi_to_type", ids.technical]].sort())
        const { message } = await refusal(releaseId)
        expect(message).toMatch(/^This release can't be approved yet\. /)
        expect(message).toContain(`${await nameOf("head")} has no KPI Score yet. ${await nameOf(FIRST)} has to type it.`)
        // Neither Final Approver gets past it.
        expect((await refusal(releaseId, SECOND)).code).toBe("22023")
        await scores({ dealOwner: null, outsider: null })
        await done(finalYes(FIRST, releaseId))
    })

    it("is a question that is not answered, and the 7 days to ask one", async () => {
        await today("2026-10-05")
        await scores()
        const { releaseId } = await ready()
        await done(call("technical", "commission_question_kpi_score", { p_cycle: CYCLE, p_note: "Is this right?" }))
        expect(await kinds(releaseId)).toEqual(["kpi_window", "kpi_question"])
        await today(LAST)
        expect((await shown(releaseId)).open[0].text).toBe("The cycle Apr to Sep 2026 ends on Sep 30, 2026. Its KPI Scores are final after Oct 7, 2026.")
        await today(SEVENTH)
        expect((await shown(releaseId)).open[0].text).toBe("KPI Scores for Apr to Sep 2026 can be questioned until Oct 7, 2026. They are final after that.")
        expect((await refusal(releaseId)).code).toBe("22023")
        await today(EIGHTH)
        expect(await kinds(releaseId)).toEqual(["kpi_question"])
        expect((await refusal(releaseId)).message).toContain("asked a question about their KPI Score")
        await done(call(FIRST, "commission_answer_kpi_question", { p_employee_id: ids.technical, p_cycle: CYCLE, p_answer: "Yes" }))
        expect(await kinds(releaseId)).toEqual([])
        await approveWholeRelease(releaseId)
    })

    it("is what each grade is worth, when a score needs it", async () => {
        for (let i = 0; i < 5; i++) {
            tasks.push((await ok(svc().from("tasks").insert({ logged_by: ids.technical, task_description: `${MARKER} cut`, project_title: `${MARKER} cut`, end_at: "2026-06-10T12:00:00+08:00", grade: 5, status: "COMPLETED" }).select("id").single(), "task")).id)
        }
        await scores({ technical: null })
        const { releaseId } = await ready()
        await run("delete from public.commission_kpi_records where employee_id = $1", [ids.technical])
        await run("delete from public.commission_grade_points")
        try {
            expect(await kinds(releaseId)).toEqual(["kpi_grade_points"])
            expect((await refusal(releaseId)).message).toContain("What each grade is worth is not typed yet")
        } finally {
            await done(call("superAdmin", "commission_set_grade_points", { p_points: POINTS }))
        }
        expect(await kinds(releaseId)).toEqual([])
    })

    it("is not the score of someone who is not Regular, until they are", async () => {
        await scores({ technical: null })
        const { releaseId } = await ready()
        await run("update public.employees set employment_status = 'Probationary' where id = $1", [ids.technical])
        try {
            expect(await kinds(releaseId)).toEqual([])
            await done(finalYes(FIRST, releaseId))
        } finally {
            await run("update public.employees set employment_status = 'Regular' where id = $1", [ids.technical])
        }
        expect((await refusal(releaseId, SECOND)).message).toContain("has no KPI Score yet")
    })
})

describe("someone not Regular with a score in the lowest row", () => {
    it("needs no decision: they are paid nothing, and nothing waits for one afterwards", async () => {
        await scores({ technical: 10 })
        const { releaseId } = await ready()
        await run("update public.employees set employment_status = 'Probationary' where id = $1", [ids.technical])
        try {
            await approveWholeRelease(releaseId)
        } finally {
            await run("update public.employees set employment_status = 'Regular' where id = $1", [ids.technical])
        }
        expect(personOn((await shown(releaseId)).lines[0], "technical")).toMatchObject({ releaseAmount: 0, cuts: [{ key: "not_regular" }] })
        const data = await done(call(FIRST, "commission_kpi_score", { p_employee_id: ids.technical, p_cycle: CYCLE }))
        expect(data).toMatchObject({ pay: { used: true, keep: null }, review: { state: null, canPropose: false } })
    })
})

describe("a score in the lowest row", () => {
    const review = async (key, person = "technical") => (await done(call(key, "commission_kpi_score", { p_employee_id: ids[person], p_cycle: CYCLE }))).review
    const inList = async (key, person = "technical") =>
        (await done(call(key, "commission_kpi_scores", { p_cycle: CYCLE }))).people.find((p) => p.employee.id === ids[person])

    it("waits until both Final Approvers agree on a percentage: one proposes, the other agrees or proposes another", async () => {
        await scores({ technical: 19 })
        const { releaseId } = await ready()
        const open = async () => (await shown(releaseId)).open
        expect(await open()).toMatchObject([{ kind: "kpi_review", employee: { id: ids.technical }, text: `${await nameOf("technical")} has a KPI Score of 19, in the lowest row of the KPI table. ${await nameOf(FIRST)} and ${await nameOf(SECOND)} have to agree on what they keep.` }])
        expect(await review(FIRST)).toEqual({ state: "to_decide", alone: false, canPropose: true, canAgree: false })
        expect(await inList(FIRST)).toMatchObject({ review: "to_decide", canReview: true })
        // Nothing is cut before it is known, and nobody is paid either.
        expect(personOn((await shown(releaseId)).lines[0], "technical").cuts).toEqual([])
        expect((await refusal(releaseId)).code).toBe("22023")

        await done(propose(FIRST, "technical", 30, "First proposal"))
        expect((await open())[0].text).toContain(`${await nameOf(FIRST)} proposed 30%. ${await nameOf(SECOND)} has to agree.`)
        expect((await agree(FIRST, "technical", 30)).error?.code).toBe("42501")
        expect(await review(FIRST)).toMatchObject({ state: "to_agree", percent: 30, canAgree: false, proposedBy: { id: ids[FIRST] } })
        expect(await review(SECOND)).toMatchObject({ state: "to_agree", canAgree: true, canPropose: true })
        expect((await propose(SECOND, "technical", 30)).error).toMatchObject({ code: "22023", message: expect.stringContaining("Agree to it") })
        await done(propose(SECOND, "technical", 12.5, "Second proposal"))
        expect((await agree(FIRST, "technical", 30)).error).toMatchObject({ code: "AP409", message: expect.stringContaining("12.5%") })
        await done(agree(FIRST, "technical", 12.5))

        expect(await open()).toEqual([])
        expect(personOn((await shown(releaseId)).lines[0], "technical").cuts).toMatchObject([{
            key: "kpi", percent: 87.5, reason: "A score of 19 for Apr to Sep 2026. Both Commission Final Approvers agreed to pay 12.5% of the share.",
            detail: { review: { percent: 12.5, reason: "Second proposal", proposedBy: { id: ids[SECOND] }, agreedBy: { id: ids[FIRST] } } },
        }])
        expect(await review("technical")).toMatchObject({ state: null, percent: 12.5, reason: "Second proposal", canPropose: false, canAgree: false })
        expect((await inList(FIRST)).review).toBeNull()
        await approveWholeRelease(releaseId)
    })

    it("is not for a score one above it", async () => {
        await scores({ technical: 20 })
        expect((await propose(FIRST, "technical", 30)).error).toMatchObject({ code: "22023", message: expect.stringContaining("so the table decides") })
        expect(await review(FIRST)).toBeUndefined()
        expect((await done(call("technical", "commission_kpi_score", { p_cycle: CYCLE }))).pay).toEqual({ release: { kind: "november", year: 2026 }, used: false, from: 20, to: 59, keep: 40 })
    })

    it("is decided by nobody else, and only for a final score of a cycle with cuts", async () => {
        await today(SEVENTH)
        await scores({ technical: 10 })
        expect((await propose(FIRST, "technical", 30)).error).toMatchObject({ code: "22023", message: expect.stringContaining("not final yet") })
        await today(EIGHTH)
        for (const key of ["superAdmin", "checkByTwo", "outsider", "hr", "technical", "ordinary"]) {
            expect((await propose(key, "technical", 30)).error?.code, key).toBe("42501")
            expect((await agree(key, "technical", 30)).error?.code, key).toBe("42501")
        }
        for (const bad of [-1, 100.5, 33.333, null]) expect((await propose(FIRST, "technical", bad)).error?.code, String(bad)).toBe("22023")
        expect((await propose(FIRST, "technical", 30, " ")).error?.code).toBe("22023")
        expect((await agree(SECOND, "technical", 30)).error).toMatchObject({ code: "AP409", message: "There is no proposal to agree to." })
        await startOn("2026-04-02")
        expect((await propose(FIRST, "technical", 30)).error?.message).toContain("nothing to decide")
        await startOn(CYCLE)
        await setFinalApprovers(FIRST)
        expect((await propose(FIRST, "technical", 30)).error?.message).toContain("Settings > Approvers")
        expect(await run("select 1 from public.commission_kpi_reviews")).toEqual([])
    })

    it("of a Final Approver is decided by the other one alone, never by themselves", async () => {
        await done(score(FIRST, 5))
        await done(score(SECOND, 5))
        expect((await propose(FIRST, FIRST, 90)).error).toMatchObject({ code: "42501", message: expect.stringContaining("keep yourself") })
        await done(propose(SECOND, FIRST, 25, "Half a year away"))
        expect(await review(SECOND, FIRST)).toMatchObject({ state: null, alone: true, percent: 25, agreedBy: null })
        const told = await run("select recipient_id, title, message from public.notifications where title like '%pays%'")
        expect(told).toEqual([{ recipient_id: ids[FIRST], title: "Your KPI Score pays 25% of your share", message: "Apr to Sep 2026, KPI Score 5. Reason: Half a year away" }])
        await done(propose(FIRST, SECOND, 25))
        expect((await done(call(FIRST, "commission_kpi_score", { p_cycle: CYCLE }))).standing.history.at(-1)).toMatchObject({ action: "keep_decided", percent: 25, note: "Half a year away", by: { id: ids[SECOND] } })
    })

    it("tells the other Final Approver and then the person, who can read every step; their head gets none of it", async () => {
        await scores({ technical: 10 })
        await done(propose(FIRST, "technical", 30, "Three late months"))
        await done(agree(SECOND, "technical", 30))
        const told = await run("select recipient_id, type, title, reference_id from public.notifications where type = 'KPI_SCORE_KEEP_PROPOSED' or title like '%pays%' order by created_at")
        expect(told).toEqual([
            { recipient_id: ids[SECOND], type: "KPI_SCORE_KEEP_PROPOSED", title: expect.stringMatching(/^Agree on what .* keeps: 30% proposed$/), reference_id: `${CYCLE}~${ids.technical}` },
            { recipient_id: ids.technical, type: "KPI_SCORE_DECIDED", title: "Your KPI Score pays 30% of your share", reference_id: CYCLE },
        ])
        const own = await done(call("technical", "commission_kpi_score", { p_cycle: CYCLE }))
        expect(own.standing.history.slice(-2)).toMatchObject([{ action: "keep_proposed", percent: 30, note: "Three late months", by: { id: ids[FIRST] } }, { action: "keep_agreed", percent: 30, by: { id: ids[SECOND] } }])
        const byHead = await done(call("outsider", "commission_kpi_score", { p_employee_id: ids.technical, p_cycle: CYCLE }))
        expect(byHead).not.toHaveProperty("review")
        expect(JSON.stringify(byHead)).not.toContain("Three late months")
    })

    it("stands only for the score it was made about, and changes only until a release used it", async () => {
        await scores({ technical: 10 })
        const { releaseId } = await ready()
        await done(propose(FIRST, "technical", 30))
        await done(agree(SECOND, "technical", 30))
        await done(score("technical", 11))
        expect((await shown(releaseId)).open).toMatchObject([{ kind: "kpi_review" }])
        await done(propose(SECOND, "technical", 35))
        await done(agree(FIRST, "technical", 35))
        // Agreed, and still open to change: then both have to agree again.
        await done(propose(FIRST, "technical", 45))
        expect((await shown(releaseId)).open).toMatchObject([{ kind: "kpi_review" }])
        await done(agree(SECOND, "technical", 45))
        await approveWholeRelease(releaseId)
        for (const attempt of [propose(FIRST, "technical", 50), agree(SECOND, "technical", 45), score("technical", 90)]) expect((await attempt).error?.code).toBe("AP409")
        expect(await review(FIRST)).toMatchObject({ canPropose: false, percent: 45 })
    })

    it("does not stand on a proposal of someone who left the list", async () => {
        await scores({ technical: 10 })
        await done(propose(FIRST, "technical", 30))
        await setFinalApprovers("checkByTwo", SECOND)
        expect((await agree(SECOND, "technical", 30)).error).toMatchObject({ code: "AP409", message: expect.stringContaining("no longer a Commission Final Approver") })
        expect(await review(SECOND)).toMatchObject({ state: "to_decide", canAgree: false, canPropose: true })
        await done(propose(SECOND, "technical", 20))
        await done(agree("checkByTwo", "technical", 20))
    })
})

describe("approval fixes the cuts", () => {
    it("so a later table, score or start day changes nothing on an Approved line", async () => {
        await scores({ dealOwner: 65, technical: 25 })
        const { releaseId, sorId } = await ready({ adjusted: { dealOwner: 10 } })
        const live = (await shown(releaseId)).lines[0]
        await approveWholeRelease(releaseId)
        const fixed = await shown(releaseId)
        for (const person of fixed.lines[0].people) {
            const before = live.people.find((p) => p.employee.id === person.employee.id)
            expect(person).toMatchObject({ cuts: before.cuts, releaseAmount: before.releaseAmount })
        }
        const own = await view("dealOwner", sorId)
        await done(setBands([band(50, 100, 1), band(0, 49)]))
        await startOn("2028-04-01")
        await run("update public.commission_kpi_records set decided_score = 1 where decided_score is not null")
        expect((await shown(releaseId)).lines).toEqual(fixed.lines)
        expect(await view("dealOwner", sorId)).toEqual(own)
        await startOn(CYCLE)
        // What was used is still what the person reads.
        expect((await done(call("dealOwner", "commission_kpi_score", { p_cycle: CYCLE }))).pay).toMatchObject({ used: true, from: 60, to: 79, keep: 75 })
        await expect(run("update public.commission_releases set cut_inputs = '{}' where id = $1", [releaseId])).rejects.toMatchObject({ code: "AP409" })
    })

    it("and keeps the score, the table and the row used, also for someone who lost nothing", async () => {
        await scores({ dealOwner: 65 })
        const { releaseId } = await ready()
        await approveWholeRelease(releaseId)
        const [{ cut_inputs: kept }] = await run("select cut_inputs from public.commission_releases where id = $1", [releaseId])
        expect(kept.kpi).toMatchObject({ cycleStart: CYCLE, cycleEnd: LAST, table: BANDS })
        expect(kept.kpi.people[ids.dealOwner]).toMatchObject({ score: 65, from: 60, to: 79, keep: 75 })
        expect(kept.kpi.people[ids.head]).toMatchObject({ score: 90, keep: 100 })
        expect((await score("head", 10)).error).toMatchObject({ code: "AP409" })
        expect((await done(call(FIRST, "commission_kpi_score", { p_employee_id: ids.head, p_cycle: CYCLE }))).standing.canDecide).toBe(false)
        // Someone with no share on it: no release used their score.
        await done(score("ordinary", 50))
        await done(score("ordinary", 51))
    })

    it("leaves a release approved before this as it is", async () => {
        await scores({ dealOwner: 65 })
        await startOn("2027-04-01")
        const { releaseId, sorId } = await ready({ adjusted: { dealOwner: 10 } })
        await approveWholeRelease(releaseId)
        const now = (await shown(releaseId)).lines[0]
        // Its copy had no list of cuts.
        await run("alter table public.commission_release_lines disable trigger commission_release_lines_locked")
        await run(`update public.commission_release_lines l set approved_figures = approved_figures || jsonb_build_object('people',
            (select jsonb_agg((p - 'cuts') || jsonb_build_object('parts', (select jsonb_agg(x - 'cuts' - 'paid') from jsonb_array_elements(p->'parts') x))) from jsonb_array_elements(l.approved_figures->'people') p))`)
        await run("alter table public.commission_release_lines enable trigger commission_release_lines_locked")
        await startOn(CYCLE)
        const old = (await shown(releaseId)).lines[0]
        expect(personOn(old, "dealOwner").cuts).toMatchObject([{ key: "adjustment", percent: 10, amount: personOn(now, "dealOwner").cuts[0].amount }])
        expect(personOn(old, "dealOwner").releaseAmount).toBe(personOn(now, "dealOwner").releaseAmount)
        expect((await view("dealOwner", sorId)).mine).toMatchObject({ paid: personOn(now, "dealOwner").releaseAmount, cuts: [{ key: "adjustment" }] })
    })
})

describe("a first yes covers only the cuts it was given for", () => {
    const cleared = async (releaseId) => (await shown(releaseId)).finalApproval.history.filter((h) => h.action === "final_approval_cleared")
    const approved = async (releaseId) => (await shown(releaseId)).finalApproval.people.map((p) => p.approved)

    it.each([
        ["the KPI table", () => setBands(BANDS.map((b) => (b.from === 60 ? { ...b, keep: 70 } : b))), "The KPI table changed.", "superAdmin"],
        ["a score", () => score("dealOwner", 66), /^The KPI Score of .* changed\.$/, FIRST],
        ["the day cuts start", () => call("superAdmin", "commission_set_cut_start", { p_day: "2026-04-02" }), "The day cuts start changed.", "superAdmin"],
        // Told only once it is agreed again: until then the release waits for that.
        ["what someone keeps", async () => (await done(propose(SECOND, "technical", 60)), agree(FIRST, "technical", 60)), /^What .* keeps for their KPI Score changed\.$/, SECOND],
    ])("so a change of %s clears it, with the reason, and both are asked again", async (_what, change, says, by) => {
        await scores({ dealOwner: 65, technical: 10 })
        await done(propose(FIRST, "technical", 30))
        await done(agree(SECOND, "technical", 30))
        const { releaseId } = await ready()
        await done(finalYes(FIRST, releaseId))
        await run("delete from public.notifications where type like 'COMMISSION%'")
        await done(change())
        expect(await approved(releaseId)).toEqual([false, false])
        expect(await cleared(releaseId)).toMatchObject([{ reason: typeof says === "string" ? says : expect.stringMatching(says), by: { id: ids[by] }, detail: { approvedBy: ids[FIRST] } }])
        const asked = await run("select recipient_id from public.notifications where type = 'COMMISSION_RELEASE_APPROVAL_NEEDED' and reference_id = $1", [releaseId])
        expect(asked.map((n) => n.recipient_id).sort()).toEqual([ids[FIRST], ids[SECOND]].sort())
    })

    it("and a change that moves no cut leaves it standing", async () => {
        await scores({ dealOwner: 65 })
        const { releaseId } = await ready()
        await done(finalYes(FIRST, releaseId))
        // Nobody on the release is in this row, and head keeps everything at 91 as at 90.
        await done(setBands(BANDS.map((b) => (b.from === 20 ? { ...b, keep: 35 } : b))))
        await done(score("head", 91))
        await done(score("ordinary", 10))
        expect(await approved(releaseId)).toEqual([true, false])
        await done(finalYes(SECOND, releaseId))
        expect((await shown(releaseId)).status).toBe("approved")
    })

    it("and a change nobody announced is found by the second yes, which then counts alone", async () => {
        await scores({ dealOwner: 65 })
        const { releaseId } = await ready()
        await done(finalYes(FIRST, releaseId))
        await run("update public.commission_kpi_bands set keep_percent = 70 where from_score = 60")
        await done(finalYes(SECOND, releaseId))
        expect((await shown(releaseId)).status).toBe("draft")
        expect(await approved(releaseId)).toEqual([false, true])
        expect(await cleared(releaseId)).toMatchObject([{ reason: "The cuts on this release changed after this approval.", detail: { approvedBy: ids[FIRST] } }])
        await done(finalYes(FIRST, releaseId))
        expect((await shown(releaseId)).status).toBe("approved")
        expect(personOn((await shown(releaseId)).lines[0], "dealOwner").cuts[0]).toMatchObject({ percent: 30 })
    })

    it("and the figures on screen have to be the ones approved", async () => {
        await scores({ dealOwner: 65 })
        const { releaseId } = await ready()
        const { fingerprint } = (await shown(releaseId, FIRST)).finalApproval
        await done(score("dealOwner", 25))
        expect((await finalYes(FIRST, releaseId, { fingerprint })).error?.code).toBe("AP409")
        const now = (await shown(releaseId, FIRST)).finalApproval.fingerprint
        // The employment status is not in it (#1902).
        await run("update public.employees set employment_status = 'Probationary' where id = $1", [ids.technical])
        try {
            expect((await shown(releaseId, FIRST)).finalApproval.fingerprint).toBe(now)
        } finally {
            await run("update public.employees set employment_status = 'Regular' where id = $1", [ids.technical])
        }
        await done(finalYes(FIRST, releaseId, { fingerprint: now }))
    })
})

describe("the Final Approvers are told once the Draft waits for nothing but them (#1898)", () => {
    const told = async (releaseId) => {
        const rows = await run("select recipient_id, title from public.notifications where type = 'COMMISSION_RELEASE_APPROVAL_NEEDED' and reference_id = $1", [releaseId])
        for (const r of rows) expect(r.title).toBe("A Commission Release needs your approval")
        return rows.map((r) => (r.recipient_id === ids[FIRST] ? FIRST : SECOND)).sort()
    }
    const BOTH = [FIRST, SECOND].sort()
    const daily = () => run("select public.commission_kpi_daily()")

    it("not when the last line is approved, but when the last score is typed, once", async () => {
        await scores({ technical: null, outsider: null })
        const { releaseId } = await ready({ sors: [{}, {}] })
        expect(await told(releaseId)).toEqual([])
        await done(score("outsider", 90))
        expect(await told(releaseId)).toEqual([])
        await done(score("technical", 90))
        expect(await told(releaseId)).toEqual(BOTH)
        // Nothing more for what leaves it ready.
        await done(score("technical", 95))
        await daily()
        expect(await told(releaseId)).toEqual(BOTH)
    })

    it("when the last line is approved, where nothing else is open: once for many lines", async () => {
        await scores()
        const { releaseId } = await ready({ sors: [{}, {}, {}] })
        expect(await told(releaseId)).toEqual(BOTH)
    })

    it("when a question is answered, or the days to ask one are over", async () => {
        await today("2026-10-05")
        await scores()
        const { releaseId } = await ready()
        await done(call("technical", "commission_question_kpi_score", { p_cycle: CYCLE, p_note: "Is this right?" }))
        await today(EIGHTH)
        await daily()
        expect(await told(releaseId)).toEqual([])
        await done(call(FIRST, "commission_answer_kpi_question", { p_employee_id: ids.technical, p_cycle: CYCLE, p_answer: "Yes" }))
        expect(await told(releaseId)).toEqual(BOTH)

        await clear()
        await done(setBands(BANDS))
        await today("2026-10-05")
        await scores()
        const next = await ready()
        await today(SEVENTH)
        await daily()
        expect(await told(next.releaseId)).toEqual([])
        await today(EIGHTH)
        await daily()
        expect(await told(next.releaseId)).toEqual(BOTH)
    })

    it("when what someone keeps is agreed, and again after it was open once more, but not whoever's yes stands", async () => {
        await scores({ technical: 10 })
        const { releaseId } = await ready()
        await done(propose(FIRST, "technical", 30))
        expect(await told(releaseId)).toEqual([])
        await done(agree(SECOND, "technical", 30))
        expect(await told(releaseId)).toEqual(BOTH)
        await run("delete from public.notifications where type like 'COMMISSION%'")
        await done(propose(SECOND, "technical", 60))
        expect(await told(releaseId)).toEqual([])
        await done(agree(FIRST, "technical", 60))
        expect(await told(releaseId)).toEqual(BOTH)
    })

    it("when the table or the worth of a grade is typed", async () => {
        await scores()
        await run("delete from public.commission_kpi_bands")
        const { releaseId } = await ready()
        expect(await told(releaseId)).toEqual([])
        await done(setBands(BANDS))
        expect(await told(releaseId)).toEqual(BOTH)
        await run("delete from public.commission_releases")

        for (let i = 0; i < 5; i++) {
            tasks.push((await ok(svc().from("tasks").insert({ logged_by: ids.technical, task_description: `${MARKER} cut`, project_title: `${MARKER} cut`, end_at: "2026-06-10T12:00:00+08:00", grade: 5, status: "COMPLETED" }).select("id").single(), "task")).id)
        }
        await run("delete from public.commission_kpi_records where employee_id = $1", [ids.technical])
        await run("delete from public.commission_grade_points")
        const next = await newRelease()
        for (const { id } of await linesOf(next)) await approveLine(id)
        expect(await told(next)).toEqual([])
        await done(call("superAdmin", "commission_set_grade_points", { p_points: POINTS }))
        expect(await told(next)).toEqual(BOTH)
    })
})

describe("the centavo of rounding (#1898)", () => {
    it("is on its own, and what the company kept is never below zero", async () => {
        await scores({ dealOwner: 90, head: 90, technical: 90, outsider: 90 })
        // One department, whose two shares end in half a centavo each: rounded they are a centavo more than the pool.
        await run("update public.commission_departments set allocation_percent = case when key = 'operations' then 100 else 0 end")
        await run("update public.commission_positions set allocation_percent = 50")
        try {
            const { releaseId } = await ready({ sors: [{ expected_value: 1000 }, { expected_value: 1000.04 }, { expected_value: 1000.7 }, { expected_value: 1001.2 }] })
            const release = await shown(releaseId)
            release.lines.forEach(expectAddsUp)
            const off = release.lines.filter((l) => l.rounding !== 0)
            expect(off.length).toBeGreaterThan(0)
            for (const line of off) {
                expect(Math.abs(line.rounding)).toBe(0.01)
                expect(line).toMatchObject({ keptByCompany: 0, unassignedAmount: 0 })
            }
            expect(cents(release.totals.rounding)).toBe(total(release.lines, (l) => cents(l.rounding)))
            expect(release.totals.keptByCompany).toBe(0)
            await approveWholeRelease(releaseId)
            const fixed = await shown(releaseId)
            expect(fixed.totals).toEqual(release.totals)
            fixed.lines.forEach(expectAddsUp)
        } finally {
            for (const [key, percent] of [["sales", 50], ["operations", 25], ["administration", 15], ["human_resources", 5], ["finance_accounting", 5]]) {
                await run("update public.commission_departments set allocation_percent = $2 where key = $1", [key, percent])
            }
            await run("update public.commission_positions set allocation_percent = case name when 'Rigger' then 70 else 30 end")
        }
    })
})

describe("who sees a cut", () => {
    const mineIn = async (key, id) => (await done(call(key, "commission_won_projects", {}))).rows.find((r) => r.id === id).mine
    const rowIn = async (key, id, of) => (await done(call(key, "commission_person", of ? { p_employee_id: ids[of] } : {}))).realized.find((r) => r.id === id)

    it("on a Draft: the person as an estimate, their head and the full view; the typed adjustment only the full view", async () => {
        await scores({ technical: 65, dealOwner: 25 })
        const { releaseId, sorId } = await ready()
        const before = await view("technical", sorId)
        const coWorker = await view("head", sorId)
        expect(before).toMatchObject({ settled: false, mine: { cuts: [{ key: "kpi", percent: 25, reason: expect.stringContaining("score of 65") }] } })
        expect(before.mine.cuts[0]).not.toHaveProperty("detail")

        const [{ id: lineId }] = await linesOf(releaseId)
        await done(call("checkByTwo", "approval_take_back", { p_type: "commission_line", p_record: lineId, p_step: "approve", p_reason: "One more" }))
        await adjust(lineId, "technical", 50)
        await approveLine(lineId)
        // Not a trace of it, so it cannot be worked out from the amount.
        expect({ ...(await view("technical", sorId)), conditions: null }).toEqual({ ...before, conditions: null })
        expect(await mineIn("technical", sorId)).toEqual({ amount: before.mine.amount, paid: before.mine.paid })
        expect((await rowIn("technical", sorId)).cut).toEqual({ paid: before.mine.paid, cuts: before.mine.cuts, settled: false })
        for (const key of ["technical", "outsider"]) expect(JSON.stringify([await view(key, sorId), await rowIn(key, sorId)])).not.toMatch(/adjustment|Lost the papers/)
        expect({ ...(await view("head", sorId)), conditions: null }).toEqual({ ...coWorker, conditions: null })

        const full = await view("checkByTwo", sorId)
        const holders = full.split.departmentShares.flatMap((d) => d.positions ?? []).flatMap((p) => p.holders)
        expect(holders.find((h) => h.employee.id === ids.technical).cuts.map((c) => c.key)).toEqual(["kpi", "adjustment"])
        expect((await rowIn("checkByTwo", sorId, "technical")).cut).toMatchObject({ paid: await paidTo(releaseId, "technical"), cuts: [{ key: "kpi" }, { key: "adjustment" }] })
        // The department's total stays before cuts (#1903).
        const operations = (data) => data.split.departmentShares.find((d) => d.key === "operations").amount
        expect(operations(await view("outsider", sorId))).toBe(operations(full))
        // Someone with no share gets no cut, and a co-worker none of another's.
        expect(JSON.stringify(await view("ordinary", sorId))).not.toMatch(/"cuts"|score of/)
        expect(JSON.stringify(await view("head", sorId))).not.toContain("score of 65")
    })

    it("once released: the person on their card, with their share before the cuts, and their head only the result", async () => {
        await scores({ technical: 65 })
        const { releaseId, sorId } = await ready({ adjusted: { technical: 50 } })
        await approveWholeRelease(releaseId)
        await done(call("finance", "commission_mark_released", { p_release_id: releaseId, p_reference: "CHK-1", p_released_on: "2026-11-15" }))
        const { amount, releaseAmount } = personOn((await shown(releaseId)).lines[0], "technical")
        const card = await done(call("technical", "commission_release_card", { p_release_id: releaseId }))
        expect(card.lines).toMatchObject([{ share: amount, amount: releaseAmount, cuts: [{ key: "kpi", percent: 25 }, { key: "adjustment", percent: 50, reason: "Lost the papers" }] }])
        expect(card.lines[0].parts[0]).not.toHaveProperty("cuts")
        expect(card.total).toBe(releaseAmount)
        expect((await view("technical", sorId)).mine).toMatchObject({ paid: releaseAmount })
        expect((await rowIn("technical", sorId)).cut).toMatchObject({ settled: true, paid: releaseAmount })
        const byHead = await done(call("outsider", "commission_release_card", { p_release_id: releaseId }))
        expect(byHead.departments[0].people.find((p) => p.employee.id === ids.technical).amount).toBe(releaseAmount)
        expect(JSON.stringify(byHead)).not.toContain("score of 65")
    })

    it("and nothing behind it can be called or read directly", async () => {
        for (const table of ["commission_kpi_reviews"]) expect((await (await clientFor("superAdmin")).from(table).select("*")).error?.code, table).toBe("42501")
        const open = await run(
            `select distinct p.proname from pg_proc p, unnest(array['anon', 'authenticated']) r
              where p.pronamespace = 'public'::regnamespace and p.proname like '\\_%commission%' and has_function_privilege(r, p.oid, 'execute')`)
        expect(open).toEqual([])
    })
})
