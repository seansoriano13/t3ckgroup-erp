/**
 * A decided Negligence Case lowers the share on that SOR, or the next release once it was paid (#1910, spec #1898).
 * 20270130210000_1910_negligence_cut.sql
 *
 * Three releases, in the order they are approved: May 2026, November 2026 and May 2027. The day cuts start is the
 * first day of the first one's cycle, so all three have cuts. Everyone has a KPI Score that takes nothing off, the sales
 * target is reached, and the day of the KPI rules is after the third cycle.
 * Every percentage here is made up. dealOwner owns every SOR (80% of Sales) and head is its Sales Director (20%).
 * In Operations, technical is the Rigger (70%) and outsider the Lead and head (30%). ipasSigner decides first,
 * warehouse is the second Final Approver, checkByTwo is on the Commission Management list.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { makeSor } from "./support/rows.js"
import { approveWholeRelease, clearFinalApproval, finalYes, ok, setFinalApprovers, useCommissionSetup } from "./support/commission.js"
import { BUCKET, TYPE, upload } from "./support/negligence.js"
import { purgeEngine } from "./support/approvalContract.js"

const svc = () => serviceClient()
const START = "2025-10-01"
const BEFORE = "2025-09-30"
const CYCLES = [START, "2026-04-01", "2026-10-01"]
const FAULT = "2026-05-20"
const TICKS = ["full_collection", "finance_validation", "project_completion", "hr_clearance"]
const RATES = { operations: { minor: 5, moderate: 12.5, major: 33.33, critical: 100 }, sales: { minor: 10, moderate: 20, major: 40, critical: 90 } }
const [FIRST, SECOND] = ["ipasSigner", "warehouse"]
/** Contract Date and collected day of a sale that joins each release. */
const RELEASES = {
    may: { year: 2026, contract: "2026-02-10", collected: "2026-04-10" },
    november: { year: 2026, contract: "2026-05-11", collected: "2026-06-05" },
    third: { kind: "may", year: 2027, contract: "2026-10-05", collected: "2026-11-20" },
}

let restore
let realStart
let realToday
let realCycles
const departments = {}
const positions = {}
const made = []
const files = []

const call = async (key, fn, args = {}) => (await clientFor(key)).rpc(fn, args)
const done = async (result) => {
    const { data, error } = await result
    expect(error).toBeNull()
    return data
}
const run = async (text, values) => (await sql().query(text, values)).rows
const startOn = (day) => run("update public.commission_cut_start set starts_on = $1", [day])
const setRates = (department, rates, key = "superAdmin") =>
    call(key, "commission_set_negligence_rates", { p_department_id: departments[department], p_rates: Object.entries(rates).map(([level, percent]) => ({ level, percent })) })

async function readySor(values = {}, release = "may") {
    const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, salesDirectorId: ids.head })
    made.push(id)
    await ok(svc().from("sales_opportunities").update({ project_type: "SSP", contract_date: RELEASES[release].contract, ...values }).eq("id", id), "sor")
    for (const condition of TICKS) {
        await done(call("superAdmin", "commission_tick_condition", { p_opportunity_id: id, p_condition: condition, p_collected_on: condition === "full_collection" ? RELEASES[release].collected : null }))
    }
    return id
}
const linesOf = (releaseId) => ok(svc().from("commission_release_lines").select("id, opportunity_id").eq("release_id", releaseId).eq("status", "in_release"), "lines")
const approveLine = (lineId) => done(call("checkByTwo", "approval_answer", { p_type: "commission_line", p_record: lineId, p_step: "approve", p_answer: "approved" }))
const adjust = (lineId, person, percent) =>
    done(call("checkByTwo", "commission_set_adjustment", { p_line_id: lineId, p_employee_id: ids[person], p_percent: percent, p_reason: "Lost the papers" }))
/** A Draft with its lines approved, and the SORs made for it. */
async function ready({ release = "may", sors = [{}], adjusted = {} } = {}) {
    const opportunities = []
    for (const values of sors) opportunities.push(await readySor(values, release))
    const releaseId = await done(call("superAdmin", "commission_create_release", { p_kind: RELEASES[release].kind ?? release, p_year: RELEASES[release].year }))
    for (const { id } of await linesOf(releaseId)) {
        for (const [person, percent] of Object.entries(adjusted)) await adjust(id, person, percent)
        await approveLine(id)
    }
    return { releaseId, sorId: opportunities[0], opportunities }
}
/** The same, Approved. */
async function paid(options) {
    const made = await ready(options)
    await approveWholeRelease(made.releaseId, FIRST, SECOND)
    return made
}
const markReleased = (releaseId) => done(call("finance", "commission_mark_released", { p_release_id: releaseId, p_reference: "CHK-1", p_released_on: "2026-12-01" }))
const shown = (releaseId, key = "finance") => done(call(key, "commission_release", { p_release_id: releaseId }))
const lineOf = (release, sorId) => release.lines.find((l) => l.opportunityId === sorId)
const personOn = (line, key) => line.people.find((p) => p.employee.id === ids[key])
const view = (key, id) => done(call(key, "commission_sor_view", { p_opportunity_id: id }))
const card = (key, releaseId, of) => call(key, "commission_release_card", { p_release_id: releaseId, ...(of && { p_employee_id: ids[of] }) })
const person = (key, of) => done(call(key, "commission_person", of ? { p_employee_id: ids[of] } : {}))
const outcome = async (key, caseId) => (await done(call(key, "commission_negligence_case", { p_case_id: caseId }))).outcome

/** Files a case as HR, about technical in Operations unless said. No person: the whole department. */
async function file(sorId, { department = "operations", about = "technical", level = "major", happenedOn = FAULT } = {}) {
    const proof = await upload("hr")
    files.push(proof.path)
    return done(call("hr", "commission_file_negligence_case", {
        p_opportunity_id: sorId, p_department_id: departments[department], p_employee_id: about && ids[about], p_level: level,
        p_happened_on: happenedOn, p_description: "Wrong crates went out.", p_files: [proof],
    }))
}
const timeOver = (id) => run("update public.commission_negligence_cases set filed_on = filed_on - 6 where id = $1", [id])
const answer = (key, id, step, value, reason, detail = {}) =>
    call(key, "approval_answer", { p_type: TYPE, p_record: id, p_step: step, p_answer: value, p_reason: reason, p_detail: detail })
/** A decided case, by both Final Approvers where it needs both. */
async function decided(sorId, { as, reason = "The list was right.", ...options } = {}) {
    const id = await file(sorId, options)
    await timeOver(id)
    await done(answer(FIRST, id, "decide", "approved", reason, as ? { level: as } : {}))
    if (options.about === null || (as ?? options.level) === "critical") await done(answer(SECOND, id, "second", "approved", null))
    return id
}
const notRegular = async (key, act) => {
    await run("update public.employees set employment_status = 'Probationary' where id = $1", [ids[key]])
    try {
        return await act()
    } finally {
        await run("update public.employees set employment_status = 'Regular' where id = $1", [ids[key]])
    }
}

const cents = (n) => Math.round(n * 100)
const total = (list, of) => list.reduce((sum, x) => sum + of(x), 0)
/** What is left of an amount after these percentages, one after another, to the centavo. */
const after = (amount, ...percents) => Math.round(percents.reduce((left, p) => (left * (100 - p)) / 100, amount) * 100 + 1e-7) / 100
/** share - cuts = paid for each person; released + kept + not assigned + rounding = the pool, on each line and over the release. */
const expectAddsUp = (release) => {
    const lines = release.lines.filter((l) => l.status === "in_release")
    for (const line of lines) {
        for (const p of line.people) expect(cents(p.amount) - total(p.cuts, (c) => cents(c.amount)), p.employee.name).toBe(cents(p.releaseAmount))
        expect(cents(line.releaseAmount) + cents(line.keptByCompany) + cents(line.unassignedAmount) + cents(line.rounding)).toBe(cents(line.commissionPool))
    }
    const { released, keptByCompany, notAssigned, rounding } = release.totals
    expect(cents(released) + cents(keptByCompany) + cents(notAssigned) + cents(rounding)).toBe(total(lines, (l) => cents(l.commissionPool)))
    expect(cents(released)).toBe(total(lines, (l) => cents(l.releaseAmount)) - total(release.charges, (c) => cents(c.taken)))
}

/** A score for everyone in every cycle, on a table that takes nothing off for it. */
const scored = async () => {
    await run("insert into public.commission_kpi_bands (from_score, to_score, keep_percent) values (0, 49, null), (50, 100, 100)")
    await run(`insert into public.commission_kpi_records (employee_id, cycle_start, decided_score, decided_as, decided_reason, decided_at, fixed_at, facts)
               select e, c, 90, 'typed', 'Made up', now(), now(), '{}' from unnest($1::uuid[]) e, unnest($2::date[]) c`, [Object.values(ids), CYCLES])
    // May 2027 is for a target year: one that is reached.
    await run("insert into public.commission_sales_targets (year_start, target) values ('2026-04-01', 1)")
}

const clear = async () => {
    await run("delete from public.commission_negligence_cases")
    await run("delete from public.commission_releases")
    await run("delete from public.commission_release_conditions")
    for (const table of ["commission_negligence_rates", "commission_change_log", "commission_kpi_events", "commission_kpi_records", "commission_kpi_bands", "commission_sales_targets"]) await run(`delete from public.${table}`)
    await run("delete from public.notifications where type like 'NEGLIGENCE%' or type like 'COMMISSION%'")
    await purgeEngine(TYPE)
    if (made.length) await svc().from("sales_opportunities").delete().in("id", made.splice(0))
}

beforeAll(async () => {
    await ensureCastLoaded()
    restore = await useCommissionSetup()
    realStart = (await run("select starts_on::text as d from public.commission_cut_start"))[0].d
    realToday = (await run("select pg_get_functiondef('public._commission_kpi_today'::regproc) as f"))[0].f
    realCycles = await run("select cycle_start::text, told_at from public.commission_kpi_cycles")
    await run("create or replace function public._commission_kpi_today() returns date language sql stable set search_path = public as $$ select '2027-04-20'::date $$")
    await run("insert into public.commission_kpi_cycles (cycle_start) values ($1) on conflict do nothing", [START])
    await run("delete from public.commission_position_holders")
    for (const d of await ok(svc().from("commission_departments").select("id, key"), "departments")) departments[d.key] = d.id
    for (const [name, percent, holder] of [["Rigger", 70, "technical"], ["Operations Lead", 30, "outsider"]]) {
        positions[name] = (await ok(svc().from("commission_positions").insert({ department_id: departments.operations, name, allocation_percent: percent }).select("id").single(), name)).id
        await ok(svc().from("commission_position_holders").insert({ position_id: positions[name], employee_id: ids[holder] }), "holder")
    }
    await done(call("superAdmin", "commission_set_manager_position", { p_department_id: departments.operations, p_position_id: positions["Operations Lead"] }))
    await ok(svc().from("ipas_signer_lists").insert({ list_key: "commission_management", employee_id: ids.checkByTwo }), "management")
    await run("update public.employees set employment_status = 'Regular' where id = any($1) and not is_deleted", [Object.values(ids)])
})
beforeEach(async () => {
    await clear()
    await setFinalApprovers(FIRST, SECOND)
    await startOn(START)
    await scored()
    for (const [department, rates] of Object.entries(RATES)) await done(setRates(department, rates))
})
afterAll(async () => {
    await clear()
    if (files.length) await svc().storage.from(BUCKET).remove(files)
    await startOn(realStart)
    await run(realToday)
    await run("delete from public.commission_kpi_cycles")
    for (const c of realCycles) await run("insert into public.commission_kpi_cycles (cycle_start, told_at) values ($1, $2)", [c.cycle_start, c.told_at])
    await run("delete from public.commission_position_holders")
    await svc().from("ipas_signer_lists").delete().eq("list_key", "commission_management")
    await restore()
    await run("delete from public.commission_change_log")
    await purgeEngine("commission_line")
    await clearFinalApproval()
})

describe("the rates", () => {
    const saved = (department) => run("select level, percent::float from public.commission_negligence_rates where department_id = $1 order by percent", [departments[department]])

    it("are typed by a Super Admin only, per department, read by everyone, with old and new on record", async () => {
        for (const key of ["finance", FIRST, "checkByTwo", "hr", "outsider", "ordinary", "deleted"]) expect((await setRates("operations", { minor: 1 }, key)).error?.code, key).toBe("42501")
        await run("delete from public.commission_change_log")
        await done(setRates("operations", { critical: 80, minor: 0, major: null }))
        await done(setRates("operations", { minor: 0, critical: 80 })) // the same again is no change
        expect(await saved("operations")).toEqual([{ level: "minor", percent: 0 }, { level: "critical", percent: 80 }])
        expect(await saved("sales")).toHaveLength(4)
        expect(await run("select subject, label, old_value, new_value, actor_id from public.commission_change_log")).toEqual([{
            subject: "negligence_rates", label: "Negligence rates, Operations", actor_id: ids.superAdmin,
            old_value: Object.entries(RATES.operations).map(([level, percent]) => ({ level, percent })),
            new_value: [{ level: "minor", percent: 0 }, { level: "critical", percent: 80 }],
        }])
        const client = await clientFor("ordinary")
        expect((await client.from("commission_negligence_rates").select("level")).data).toHaveLength(6)
        expect((await (await clientFor("superAdmin")).from("commission_negligence_rates").delete().eq("level", "minor")).error?.code).toBe("42501")
    })

    it.each([
        ["more than 100", [{ level: "minor", percent: 100.01 }]],
        ["less than 0", [{ level: "minor", percent: -1 }]],
        ["three decimals", [{ level: "minor", percent: 1.005 }]],
        ["words", [{ level: "minor", percent: "a" }]],
        ["a level that is not one", [{ level: "huge", percent: 1 }]],
        ["a level twice", [{ level: "minor", percent: 1 }, { level: "minor", percent: 2 }]],
        ["nothing", null],
    ])("refuse %s, and keep the old ones", async (_what, rates) => {
        expect((await call("superAdmin", "commission_set_negligence_rates", { p_department_id: departments.operations, p_rates: rates })).error?.code).toBe("22023")
        expect(await saved("operations")).toHaveLength(4)
    })
})

describe("before the SOR is paid", () => {
    it("lowers the share of the person named on that SOR only, and nobody else's", async () => {
        const { releaseId, opportunities } = await ready({ sors: [{ expected_value: 77777.77 }, { expected_value: 77777.77 }] })
        const before = await shown(releaseId)
        const id = await decided(opportunities[0])
        const now = await shown(releaseId)
        const cut = personOn(lineOf(now, opportunities[0]), "technical")
        expect(cut.cuts).toMatchObject([{
            key: "negligence", percent: 33.33, reason: "Major case, for May 20, 2026: The list was right.", detail: { caseId: id, level: "major", wholeDepartment: false },
        }])
        expect(cut.releaseAmount).toBeCloseTo(after(cut.amount, 33.33), 1)
        expect(lineOf(now, opportunities[1])).toEqual(lineOf(before, opportunities[1]))
        for (const key of ["dealOwner", "head", "outsider"]) expect(personOn(lineOf(now, opportunities[0]), key), key).toEqual(personOn(lineOf(before, opportunities[0]), key))
        expect(now.charges).toEqual([])
        expectAddsUp(now)

        // Approved, it is fixed: a later rate or start day changes nothing.
        await approveWholeRelease(releaseId, FIRST, SECOND)
        const fixed = await shown(releaseId)
        expect(personOn(lineOf(fixed, opportunities[0]), "technical")).toMatchObject({ cuts: cut.cuts, releaseAmount: cut.releaseAmount })
        await done(setRates("operations", { major: 1 }))
        await startOn("2027-04-01")
        expect((await shown(releaseId)).lines).toEqual(fixed.lines)
        expect((await outcome("technical", id)).percent).toBe(33.33)
        const [{ cut_inputs: kept }] = await run("select cut_inputs from public.commission_releases where id = $1", [releaseId])
        expect(kept.negligence.cases).toMatchObject([{ id, level: "major", percent: 33.33, employeeId: ids.technical }])
        expect(await run("select 1 from public.commission_negligence_charges")).toEqual([])
    })

    it("uses the rate of the share's department for the level that was decided, not the one filed", async () => {
        // technical has a share in Sales and one in Operations here.
        const { releaseId, sorId } = await ready({ sors: [{ project_type: "CP", support_sales_1_id: ids.technical }] })
        await decided(sorId, { level: "minor", as: "moderate" })
        await decided(sorId, { department: "sales", level: "moderate", as: "minor" })
        const [line] = (await shown(releaseId)).lines
        const parts = personOn(line, "technical").parts
        expect(parts.find((p) => p.position).cuts.map((c) => c.percent)).toEqual([RATES.operations.moderate])
        expect(parts.find((p) => p.role).cuts.map((c) => c.percent)).toEqual([RATES.sales.minor])
        expect(personOn(line, "dealOwner").cuts).toEqual([])
        expectAddsUp(await shown(releaseId))
    })

    it("takes several cases one after another, in the order they were decided, also with one on the whole department", async () => {
        const { releaseId, sorId } = await ready({ sors: [{ expected_value: 1234567.89 }] })
        const later = await file(sorId, { level: "moderate" })
        await decided(sorId, { level: "minor", reason: "First." })
        await decided(sorId, { about: null, level: "major", reason: "Second." })
        await timeOver(later)
        await done(answer(FIRST, later, "decide", "approved", "Third."))
        const release = await shown(releaseId)
        const technical = personOn(release.lines[0], "technical")
        expect(technical.cuts.map((c) => [c.percent, c.reason])).toEqual([
            [5, "Minor case, for May 20, 2026: First."], [33.33, "Major case on everyone in Operations, for May 20, 2026: Second."], [12.5, "Moderate case, for May 20, 2026: Third."],
        ])
        // 95%, then 66.67% of that, then 87.5% of that: not 100 - 5 - 33.33 - 12.5.
        const [{ x }] = await run("select round((x->>'amount')::numeric * 0.95 * 0.6667 * 0.875, 2)::float as x from public.commission_release_lines l, jsonb_array_elements(l.approved_figures->'people') p, jsonb_array_elements(p->'parts') x where p->'employee'->>'id' = $1", [ids.technical])
        expect(technical.releaseAmount).toBe(x)
        expect(personOn(release.lines[0], "outsider").cuts.map((c) => c.percent)).toEqual([33.33])
        for (const key of ["dealOwner", "head"]) expect(personOn(release.lines[0], key).cuts, key).toEqual([])
        expectAddsUp(release)
    })

    it("lowers every share of a whole department, also of someone it did not name when it was filed", async () => {
        const { releaseId, sorId } = await ready()
        const id = await file(sorId, { about: null, level: "minor" })
        // ordinary takes over the Rigger's place on this SOR after that.
        const [{ id: lineId }] = await linesOf(releaseId)
        await done(call("checkByTwo", "approval_take_back", { p_type: "commission_line", p_record: lineId, p_step: "approve", p_reason: "New holder" }))
        await ok(svc().from("commission_position_holders").insert({ position_id: positions.Rigger, opportunity_id: sorId, employee_id: ids.ordinary }), "own holder")
        await approveLine(lineId)
        await timeOver(id)
        await done(answer(FIRST, id, "decide", "approved", "Nobody checked."))
        await done(answer(SECOND, id, "second", "approved", null))
        const [line] = (await shown(releaseId)).lines
        for (const key of ["ordinary", "outsider"]) expect(personOn(line, key).cuts.map((c) => c.percent), key).toEqual([5])
        // Someone it did not name reads why on their own share, and cannot open the case.
        expect((await view("ordinary", sorId)).mine.cuts).toMatchObject([{ key: "negligence", percent: 5, reason: expect.stringContaining("everyone in Operations") }])
        expect((await call("ordinary", "commission_negligence_case", { p_case_id: id })).error?.code).toBe("P0002")
        expect((await outcome("outsider", id)).people.map((p) => p.employee.id).sort()).toEqual([ids.ordinary, ids.outsider].sort())
    })

    it("comes after the KPI cut and before a typed Commission Adjustment", async () => {
        await done(call("superAdmin", "commission_set_kpi_bands", { p_bands: [{ from: 50, to: 100, keep: 80 }, { from: 0, to: 49, keep: null }] }))
        const { releaseId, sorId } = await ready({ release: "november", adjusted: { technical: 50 } })
        await decided(sorId, { level: "moderate" })
        const release = await shown(releaseId)
        const technical = personOn(release.lines[0], "technical")
        expect(technical.cuts.map((c) => [c.key, c.percent])).toEqual([["kpi", 20], ["negligence", 12.5], ["adjustment", 50]])
        expect(Math.abs(cents(technical.releaseAmount) - cents(technical.amount) * 0.8 * 0.875 * 0.5)).toBeLessThanOrEqual(1)
        expectAddsUp(release)
        await approveWholeRelease(releaseId, FIRST, SECOND)
        expectAddsUp(await shown(releaseId))
    })

    it("counts a fault from the day cuts start", async () => {
        const { releaseId, sorId } = await ready()
        const early = await decided(sorId, { happenedOn: BEFORE })
        expect(personOn((await shown(releaseId)).lines[0], "technical").cuts).toEqual([])
        for (const key of ["technical", "hr", "finance"]) expect(await outcome(key, early), key).toEqual({ state: "before_start", startsOn: START })
        await decided(sorId, { happenedOn: START, level: "minor" })
        expect(personOn((await shown(releaseId)).lines[0], "technical").cuts.map((c) => c.percent)).toEqual([5])
    })

    it("does nothing for a case that was dismissed or withdrawn", async () => {
        const { releaseId, sorId } = await ready()
        const before = (await shown(releaseId)).lines
        const dismissed = await file(sorId)
        await timeOver(dismissed)
        await done(answer(FIRST, dismissed, "decide", "declined", "The label was wrong."))
        const withdrawn = await file(sorId, { level: "critical" })
        await done(call("hr", "commission_withdraw_negligence_case", { p_case_id: withdrawn, p_reason: "Wrong SOR" }))
        const release = await shown(releaseId)
        expect(release).toMatchObject({ lines: before, open: [], charges: [] })
        for (const id of [dismissed, withdrawn]) expect(await done(call("technical", "commission_negligence_case", { p_case_id: id }))).not.toHaveProperty("outcome")
        await approveWholeRelease(releaseId, FIRST, SECOND)
        const late = await file(sorId)
        await timeOver(late)
        await done(answer(FIRST, late, "decide", "declined", "The label was wrong."))
        expect(await run("select 1 from public.commission_negligence_charges")).toEqual([])
    })
})

describe("what holds up the final approval", () => {
    const refusal = async (releaseId) => (await finalYes(FIRST, releaseId)).error

    it("is a case on one of its SORs that is not decided, at every step", async () => {
        const { releaseId, sorId } = await ready()
        const other = await readySor({}, "november") // not on this release
        await file(other)
        const names = Object.fromEntries((await run("select id, name from public.employees where id = any($1)", [[ids[FIRST], ids[SECOND]]])).map((e) => [e.id, e.name]))
        const open = async () => (await shown(releaseId)).open
        expect(await open()).toEqual([])
        const id = await file(sorId, { level: "critical" })
        expect(await open()).toEqual([{ kind: "negligence_open", opportunityId: sorId, text: expect.stringMatching(/ has a Negligence Case that is not decided\. The time to answer ends on .+\.$/) }])
        expect(await refusal(releaseId)).toMatchObject({ code: "22023", message: expect.stringContaining("has a Negligence Case that is not decided") })
        await timeOver(id)
        expect((await open())[0].text).toContain(`${names[ids[FIRST]]} has to decide it.`)
        await done(answer(FIRST, id, "decide", "approved", "Yes."))
        expect((await open())[0].text).toContain(`${names[ids[SECOND]]} has to agree or send it back.`)
        expect((await refusal(releaseId)).code).toBe("22023")
        await done(answer(SECOND, id, "second", "approved", null))
        expect(await open()).toEqual([])
        await approveWholeRelease(releaseId, FIRST, SECOND)
    })

    it("is a rate that is needed and not typed, saying which", async () => {
        const { releaseId, sorId } = await ready()
        await done(setRates("operations", { minor: 5 }))
        await done(setRates("sales", {}))
        const id = await decided(sorId)
        await decided(sorId, { happenedOn: BEFORE, level: "moderate" }) // counts for nothing, so needs none
        const text = "A Negligence Case needs the Major rate of Operations, which is not typed yet. A Super Admin types it on the Formula tab."
        expect((await shown(releaseId)).open).toEqual([{ kind: "negligence_rate", text }])
        expect((await refusal(releaseId)).message).toContain(text)
        expect(await outcome("technical", id)).toEqual({ state: "no_rate", release: { kind: "may", year: 2026, status: "draft" } })
        // Nobody is paid by that rate, so nobody needs it.
        await notRegular("technical", async () => expect((await shown(releaseId)).open).toEqual([]))
        await done(setRates("operations", { minor: 5, major: 0 }))
        expect((await shown(releaseId)).open).toEqual([])
        await approveWholeRelease(releaseId, FIRST, SECOND)
        expect(personOn((await shown(releaseId)).lines[0], "technical").cuts).toEqual([])
    })
})

describe("the Final Approvers are told once no case is open (#1898)", () => {
    const told = async (releaseId) =>
        (await run("select recipient_id from public.notifications where type = 'COMMISSION_RELEASE_APPROVAL_NEEDED' and reference_id = $1", [releaseId])).map((r) => (r.recipient_id === ids[FIRST] ? FIRST : SECOND)).sort()
    const BOTH = [FIRST, SECOND].sort()
    const forget = () => run("delete from public.notifications where type like 'COMMISSION%'")

    it("when it is decided, dismissed or withdrawn, and when its rate is typed", async () => {
        const { releaseId, sorId } = await ready()
        expect(await told(releaseId)).toEqual(BOTH)
        await forget()

        const withdrawn = await file(sorId)
        expect(await told(releaseId)).toEqual([])
        await done(call("hr", "commission_withdraw_negligence_case", { p_case_id: withdrawn, p_reason: "Wrong SOR" }))
        expect(await told(releaseId)).toEqual(BOTH)
        await forget()

        const [dismissed, critical] = [await file(sorId), await file(sorId, { level: "critical" })]
        for (const id of [dismissed, critical]) await timeOver(id)
        await done(answer(FIRST, dismissed, "decide", "declined", "The label was wrong."))
        await done(answer(FIRST, critical, "decide", "approved", "Yes."))
        expect(await told(releaseId)).toEqual([])
        await done(answer(SECOND, critical, "second", "approved", null))
        expect(await told(releaseId)).toEqual(BOTH)
        await forget()

        await done(setRates("operations", { critical: 100 }))
        await decided(sorId, { level: "major" })
        expect(await told(releaseId)).toEqual([])
        await done(setRates("operations", { critical: 100, major: 40 }))
        expect(await told(releaseId)).toEqual(BOTH)
    })

    it("and not one whose yes still stands", async () => {
        const { releaseId, sorId } = await ready()
        await done(finalYes(FIRST, releaseId))
        await forget()
        const id = await file(sorId)
        await timeOver(id)
        await done(answer(FIRST, id, "decide", "declined", "The label was wrong."))
        expect(await told(releaseId)).toEqual([SECOND])
    })
})

describe("after the SOR was paid", () => {
    const pending = () => run("select employee_id, release_id from public.commission_negligence_charges order by created_at")

    it("leaves that release as it is and takes the cut from the person's next one, as its own line", async () => {
        const { releaseId, sorId } = await paid({ sors: [{ expected_value: 77777.77 }], adjusted: { technical: 10 } })
        await markReleased(releaseId)
        const before = await shown(releaseId)
        const id = await decided(sorId)
        expect(await shown(releaseId)).toEqual(before)
        const got = personOn(before.lines[0], "technical").releaseAmount
        const amount = (cents(got) - cents(after(got, 33.33))) / 100
        expect(await outcome("technical", id)).toMatchObject({ state: "after_payment", people: [{ employee: { id: ids.technical }, amount: expect.closeTo(amount, 1) }] })
        const { amount: exact } = (await outcome("technical", id)).people[0]
        expect((await person("technical")).charges).toEqual([
            { caseId: id, opportunityId: sorId, sorNo: before.lines[0].sorNo, percent: 33.33, amount: exact, reason: "Major case, for May 20, 2026: The list was right." },
        ])

        const next = await ready({ release: "november", sors: [{ expected_value: 1234567.89 }] })
        const draft = await shown(next.releaseId)
        const charge = {
            caseId: id, opportunityId: sorId, sorNo: before.lines[0].sorNo, paidOn: { kind: "may", year: 2026 }, percent: 33.33,
            reason: "Major case, for May 20, 2026: The list was right.", amount: exact, taken: exact, dropped: 0,
        }
        expect(draft.charges).toEqual([{ ...charge, employee: expect.objectContaining({ id: ids.technical }) }])
        // Not a cut of any share there.
        expect(draft.lines.flatMap((l) => l.people.flatMap((p) => p.cuts))).toEqual([])
        expectAddsUp(draft)
        await approveWholeRelease(next.releaseId, FIRST, SECOND)
        const fixed = await shown(next.releaseId)
        expect(fixed.charges).toEqual(draft.charges)
        expect(fixed.totals).toEqual(draft.totals)
        expectAddsUp(fixed)
        await markReleased(next.releaseId)

        const mine = await done(card("technical", next.releaseId))
        expect(mine.charges).toEqual([charge])
        expect(cents(mine.total)).toBe(cents(mine.lines[0].amount) - cents(exact))
        expect(mine).toMatchObject({ state: "waiting", canConfirm: true })
        expect((await person("technical")).charges).toEqual([])
        // It was theirs alone, and it is over: a later rate, start day or release changes nothing.
        expect((await done(card("outsider", next.releaseId))).charges).toEqual([])
        await done(setRates("operations", { major: 90 }))
        await startOn("2027-04-01")
        expect((await shown(next.releaseId)).charges).toEqual(fixed.charges)
        const last = await ready({ release: "third" })
        expect((await shown(last.releaseId)).charges).toEqual([])
        expect(await run("select detail, actor_id from public.commission_release_events where action = 'negligence_taken'")).toEqual([
            { detail: { caseId: id, employeeId: ids.technical, percent: 33.33, amount: exact, taken: exact }, actor_id: ids[SECOND] },
        ])
        expect(await outcome("technical", id)).toMatchObject({ state: "after_payment", people: [{ taken: exact, percent: 33.33, release: { kind: "november", year: 2026, status: "released" } }] })
    })

    it("goes down to zero and drops the rest, and the person still reads why", async () => {
        const { sorId } = await paid({ sors: [{ expected_value: 5000000 }] })
        await decided(sorId, { level: "critical", reason: "First." })
        await decided(sorId, { department: "sales", about: "head", level: "minor" })
        const next = await paid({ release: "november", sors: [{ expected_value: 1000.01 }] })
        const release = await shown(next.releaseId)
        const charge = release.charges.find((c) => c.employee.id === ids.technical)
        const had = personOn(release.lines[0], "technical").releaseAmount
        expect(had).toBeGreaterThan(0)
        expect(charge).toMatchObject({ percent: 100, taken: had })
        expect(cents(charge.amount)).toBe(cents(charge.taken) + cents(charge.dropped))
        expect(charge.dropped).toBeGreaterThan(0)
        expectAddsUp(release)
        await markReleased(next.releaseId)
        const mine = await done(card("technical", next.releaseId))
        expect(mine).toMatchObject({ total: 0, state: null, canConfirm: false, charges: [{ taken: had, dropped: charge.dropped }], lines: [{ amount: had }] })
        expect((await person("technical")).releases.map((r) => r.id)).toContain(next.releaseId)
        // Nothing came, so there is nothing to confirm.
        const people = (await done(call("finance", "commission_release_confirmations", { p_release_id: next.releaseId }))).people.map((p) => p.employee.id)
        expect(people).not.toContain(ids.technical)
        expect(people).toContain(ids.outsider)
        expect((await call("technical", "commission_confirm_receipt", { p_release_id: next.releaseId, p_received: true })).error?.code).toBe("42501")
        // What was dropped does not come back.
        const last = await ready({ release: "third", sors: [{ expected_value: 5000000 }] })
        expect((await shown(last.releaseId)).charges).toEqual([])
    })

    it("takes two cases one after another, the second from what the first left, and together no more than there is", async () => {
        const { sorId, releaseId } = await paid({ sors: [{ expected_value: 333333.33 }] })
        await decided(sorId, { reason: "First." })
        await decided(sorId, { about: null, level: "moderate", reason: "Second." })
        const got = personOn((await shown(releaseId)).lines[0], "technical").releaseAmount
        const next = await ready({ release: "november", sors: [{ expected_value: 1234567.89 }] })
        const charges = (await shown(next.releaseId)).charges.filter((c) => c.employee.id === ids.technical)
        expect(charges.map((c) => c.reason)).toEqual([expect.stringContaining("First."), expect.stringContaining("Second.")])
        expect(Math.abs(total(charges, (c) => cents(c.amount)) - (cents(got) - cents(after(got, 33.33, 12.5))))).toBeLessThanOrEqual(1)
        // One charge each for a whole department, on whoever was paid there.
        expect((await shown(next.releaseId)).charges.map((c) => c.employee.id).sort()).toEqual([ids.technical, ids.technical, ids.outsider].sort())
        // A release that pays less than the first asks for leaves the second nothing.
        await run("delete from public.commission_releases where id = $1", [next.releaseId])
        const small = await paid({ release: "november", sors: [{ expected_value: 100000 }] })
        const taken = (await shown(small.releaseId)).charges.filter((c) => c.employee.id === ids.technical)
        const had = total((await shown(small.releaseId)).lines, (l) => cents(personOn(l, "technical").releaseAmount))
        expect(total(taken, (c) => cents(c.taken))).toBe(Math.min(had, total(taken, (c) => cents(c.amount))))
        expectAddsUp(await shown(small.releaseId))
    })

    it("waits for a release that pays them: one that pays them nothing takes nothing", async () => {
        const { sorId } = await paid()
        await decided(sorId)
        const second = await ready({ release: "november" })
        await notRegular("technical", () => approveWholeRelease(second.releaseId, FIRST, SECOND))
        expect((await shown(second.releaseId)).charges).toEqual([])
        expectAddsUp(await shown(second.releaseId))
        expect(await pending()).toEqual([{ employee_id: ids.technical, release_id: null }])
        const third = await paid({ release: "third" })
        expect((await shown(third.releaseId)).charges).toMatchObject([{ employee: { id: ids.technical } }])
        expect((await pending())[0].release_id).toBe(third.releaseId)
    })

    it("charges nobody who has no later release, or was paid nothing there", async () => {
        const first = await ready()
        await notRegular("outsider", () => approveWholeRelease(first.releaseId, FIRST, SECOND))
        const id = await decided(first.sorId, { about: null, level: "minor" })
        expect(await pending()).toEqual([{ employee_id: ids.technical, release_id: null }])
        expect((await outcome("finance", id)).people).toMatchObject([{ employee: { id: ids.technical } }])
        expect((await outcome("outsider", id)).people).toHaveLength(1) // as the head
        // technical holds nothing on the next one.
        const sor = await readySor({}, "november")
        await ok(svc().from("commission_position_holders").insert({ position_id: positions.Rigger, opportunity_id: sor, employee_id: ids.ordinary }), "own holder")
        const next = await done(call("superAdmin", "commission_create_release", { p_kind: "november", p_year: 2026 }))
        for (const { id: lineId } of await linesOf(next)) await approveLine(lineId)
        await approveWholeRelease(next, FIRST, SECOND)
        expect((await shown(next)).charges).toEqual([])
        expect(await pending()).toEqual([{ employee_id: ids.technical, release_id: null }])
    })

    it("counts a fault from the day cuts start, and needs its rate before the release that takes it is approved", async () => {
        const { sorId } = await paid()
        const early = await decided(sorId, { happenedOn: BEFORE })
        const next = await ready({ release: "november" })
        expect((await shown(next.releaseId)).charges).toEqual([])
        expect(await outcome("technical", early)).toEqual({ state: "before_start", startsOn: START })
        await done(setRates("operations", {}))
        const id = await decided(sorId, { happenedOn: START })
        expect((await shown(next.releaseId)).open).toMatchObject([{ kind: "negligence_rate", text: expect.stringContaining("Major rate of Operations") }])
        expect((await finalYes(FIRST, next.releaseId)).error?.code).toBe("22023")
        expect(await outcome("technical", id)).toMatchObject({ state: "no_rate", people: [{ amount: null }] })
        await done(setRates("operations", { major: 50 }))
        await approveWholeRelease(next.releaseId, FIRST, SECOND)
        expect((await shown(next.releaseId)).charges).toMatchObject([{ caseId: id, percent: 50 }])
        // The early one never counts.
        expect((await pending()).filter((c) => !c.release_id)).toHaveLength(1)
        expect(await outcome("technical", early)).toEqual({ state: "before_start", startsOn: START })
    })

    it("charges nothing for an SOR paid outside the app, and the case says so", async () => {
        const sorId = await readySor()
        const releaseId = await done(call("superAdmin", "commission_create_release", { p_kind: "may", p_year: 2026 }))
        const [{ id: lineId }] = await linesOf(releaseId)
        await done(call("checkByTwo", "commission_set_line_aside", { p_line_id: lineId, p_how: "paid_outside", p_reason: "Paid by check" }))
        const id = await decided(sorId)
        expect(await outcome("technical", id)).toEqual({ state: "paid_outside" })
        expect(await pending()).toEqual([])
        // One on no release yet lowers the share when it joins one.
        const waits = await decided(await readySor({}, "third"))
        expect(await outcome("technical", waits)).toEqual({ state: "not_on_release", percent: 33.33 })
    })
})

describe("a release of a cycle from before cuts start", () => {
    // From here cuts start on the first day of November's cycle: May, paid after that day, has none.
    const LATER = "2026-04-01"
    beforeEach(() => startOn(LATER))

    it("is not lowered by a fault after that day, and the case says so; the next release that has cuts takes it", async () => {
        const { releaseId, sorId } = await ready()
        const before = await shown(releaseId)
        const id = await decided(sorId, { happenedOn: LATER })
        expect(await shown(releaseId)).toEqual(before)
        for (const key of ["technical", "hr", "finance"]) {
            expect(await outcome(key, id), key).toEqual({ state: "before_cycle", percent: 33.33, earlierCycle: true, startsOn: LATER, release: { kind: "may", year: 2026, status: "draft" } })
        }
        await approveWholeRelease(releaseId, FIRST, SECOND)
        const got = personOn((await shown(releaseId)).lines[0], "technical")
        expect(got.cuts).toEqual([])
        const amount = (cents(got.releaseAmount) - cents(after(got.releaseAmount, 33.33))) / 100
        expect(await outcome("technical", id)).toMatchObject({ state: "after_payment", earlierCycle: true, startsOn: LATER, people: [{ employee: { id: ids.technical }, amount: expect.closeTo(amount, 1) }] })
        const next = await paid({ release: "november", sors: [{ expected_value: 5000000 }] })
        expect((await shown(next.releaseId)).charges).toMatchObject([{ caseId: id, percent: 33.33, amount: expect.closeTo(amount, 1), paidOn: { kind: "may", year: 2026 } }])
        expectAddsUp(await shown(next.releaseId))
    })

    it("leaves a charge too when the case is decided after it was paid, but none that counts for a fault before that day", async () => {
        const { sorId } = await paid()
        const early = await decided(sorId, { happenedOn: "2026-03-31" })
        const counted = await decided(sorId, { happenedOn: LATER, level: "minor" })
        expect(await outcome("technical", early)).toEqual({ state: "before_start", startsOn: LATER })
        const next = await ready({ release: "november" })
        expect((await shown(next.releaseId)).charges.map((c) => c.caseId)).toEqual([counted])
    })

    it("takes no charge either, and needs no rate for one", async () => {
        const { sorId } = await paid()
        await startOn("2026-04-02") // November's cycle starts a day too early now
        await decided(sorId, { happenedOn: "2026-04-02" })
        await done(setRates("operations", {}))
        const second = await ready({ release: "november" })
        expect(await shown(second.releaseId)).toMatchObject({ charges: [], open: [] })
        await approveWholeRelease(second.releaseId, FIRST, SECOND)
        await done(setRates("operations", { major: 50 }))
        const third = await paid({ release: "third", sors: [{ expected_value: 5000000 }] })
        expect((await shown(third.releaseId)).charges).toMatchObject([{ employee: { id: ids.technical }, percent: 50 }])
    })
})

describe("a first yes covers only the cuts and charges it was given for", () => {
    const approved = async (releaseId) => (await shown(releaseId)).finalApproval.people.map((p) => p.approved)
    const cleared = async (releaseId) => (await shown(releaseId)).finalApproval.history.filter((h) => h.action === "final_approval_cleared").map((h) => h.reason)

    it("so a case decided after it clears it, and one that was dismissed does not", async () => {
        const { releaseId, sorId } = await ready()
        await done(finalYes(FIRST, releaseId))
        const id = await file(sorId)
        expect((await finalYes(SECOND, releaseId)).error?.message).toContain("Negligence Case that is not decided")
        expect(await approved(releaseId)).toEqual([true, false])
        await timeOver(id)
        await done(answer(FIRST, id, "decide", "declined", "The label was wrong."))
        expect(await approved(releaseId)).toEqual([true, false])
        const { sorNo } = (await shown(releaseId)).lines[0]
        await run("delete from public.notifications where type like 'COMMISSION%'")
        await decided(sorId)
        expect(await approved(releaseId)).toEqual([false, false])
        expect(await cleared(releaseId)).toEqual([`A Negligence Case on ${sorNo} was decided.`])
        const asked = await run("select recipient_id from public.notifications where type = 'COMMISSION_RELEASE_APPROVAL_NEEDED' and reference_id = $1", [releaseId])
        expect(asked.map((n) => n.recipient_id).sort()).toEqual([ids[FIRST], ids[SECOND]].sort())
        await done(finalYes(SECOND, releaseId))
        await done(setRates("operations", { ...RATES.operations, major: 34 }))
        expect(await cleared(releaseId)).toContain("The negligence rates of Operations changed.")
        // A rate no case here uses moves nothing.
        await done(finalYes(FIRST, releaseId))
        await done(setRates("operations", { ...RATES.operations, major: 34, minor: 6 }))
        expect(await approved(releaseId)).toEqual([true, false])
    })

    it("and so does one that will be taken from this release", async () => {
        const { sorId } = await paid()
        const next = await ready({ release: "november" })
        const { fingerprint } = (await shown(next.releaseId, SECOND)).finalApproval
        await done(finalYes(FIRST, next.releaseId))
        await decided(sorId)
        expect(await approved(next.releaseId)).toEqual([false, false])
        expect((await finalYes(SECOND, next.releaseId, { fingerprint })).error?.code).toBe("AP409")
        await approveWholeRelease(next.releaseId, FIRST, SECOND)
        expect((await shown(next.releaseId)).charges).toHaveLength(1)
    })
})

describe("who sees it", () => {
    it("on the SOR: the person, their head and the full view; a co-worker sees no trace and no total moves", async () => {
        const { releaseId, sorId } = await ready()
        const before = { coWorker: await view("head", sorId), head: await view("outsider", sorId), won: await person("dealOwner") }
        const id = await decided(sorId)
        const mine = await view("technical", sorId)
        expect(mine.mine.cuts).toMatchObject([{ key: "negligence", percent: 33.33, reason: expect.stringContaining("The list was right.") }])
        expect(mine.mine.cuts[0]).not.toHaveProperty("detail")
        expect(await view("head", sorId)).toEqual(before.coWorker)
        expect(await person("dealOwner")).toEqual(before.won)
        const byHead = await view("outsider", sorId)
        const totals = (v) => v.split.departmentShares.map((d) => d.amount)
        expect(totals(byHead)).toEqual(totals(before.head))
        expect(totals(mine)).toEqual(totals(await view("technical", sorId)))
        const holder = byHead.split.departmentShares.flatMap((d) => d.positions ?? []).flatMap((p) => p.holders).find((h) => h.employee.id === ids.technical)
        expect(holder.cuts).toMatchObject([{ key: "negligence", percent: 33.33 }])

        // In the case: amounts for the person, the head of that department and the full view; HR gets none.
        const release = { kind: "may", year: 2026, status: "draft" }
        const amount = personOn((await shown(releaseId)).lines[0], "technical").cuts[0].amount
        for (const key of ["technical", "outsider", "finance", FIRST]) {
            expect(await outcome(key, id), key).toEqual({ state: "lowered", percent: 33.33, release, people: [{ employee: { id: ids.technical, name: expect.any(String) }, amount }] })
        }
        expect(await outcome("hr", id)).toEqual({ state: "lowered", percent: 33.33, release })
    })

    it("after payment: the person and the full view on a release, the head in the case, HR without amounts", async () => {
        const { sorId } = await paid()
        const id = await decided(sorId, { about: null, level: "minor" })
        const next = await paid({ release: "november" })
        await markReleased(next.releaseId)
        for (const key of ["finance", "outsider"]) expect((await outcome(key, id)).people.map((p) => p.taken > 0), key).toEqual([true, true])
        // Named with others: only their own.
        expect((await outcome("technical", id)).people.map((p) => p.employee.id)).toEqual([ids.technical])
        expect(await outcome("hr", id)).toEqual({ state: "after_payment", percent: 5, release: { kind: "may", year: 2026, status: "approved" } })
        expect(JSON.stringify(await done(card("dealOwner", next.releaseId)))).not.toContain("Minor case")
        const byHead = await done(card("outsider", next.releaseId))
        expect(byHead.charges).toHaveLength(1)
        expect(JSON.stringify(byHead.departments)).not.toContain("Minor case")
        expect((await done(card("finance", next.releaseId, "technical"))).charges).toHaveLength(1)
        expect((await card("outsider", next.releaseId, "technical")).error?.code).toBe("42501")
        expect((await done(call("hr", "commission_release_confirmations", { p_release_id: next.releaseId })))).not.toHaveProperty("charges")
    })

    it("and nothing behind it can be called or read directly", async () => {
        expect((await (await clientFor("superAdmin")).from("commission_negligence_charges").select("*")).error?.code).toBe("42501")
        const open = await run(
            `select distinct p.proname from pg_proc p, unnest(array['anon', 'authenticated']) r
              where p.pronamespace = 'public'::regnamespace and p.proname ~ '^_(commission|approval)' and has_function_privilege(r, p.oid, 'execute')`)
        expect(open).toEqual([])
        expect(await run("select has_function_privilege('anon', 'public.commission_set_negligence_rates(uuid, jsonb)', 'execute') as anon")).toEqual([{ anon: false }])
    })
})
