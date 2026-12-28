/**
 * Warranty Hold (#1912, spec #1898): the part of a contract the client keeps back until the warranty ends.
 * 20270203230000_1912_commission_warranty_hold.sql
 *
 * The SORs, people and releases of 1910-negligence-cut.test.js: May 2026 (cut-off April 30), November 2026 (October 31)
 * and May 2027, approved in that order, all with cuts. dealOwner owns every SOR (80% of Sales) and head is its Sales
 * Director (20%); in Operations, technical is the Rigger (70%) and outsider the Lead and head (30%). Every number is made up.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { makeSor } from "./support/rows.js"
import { approveWholeRelease, clearFinalApproval, ok, setFinalApprovers, useCommissionSetup } from "./support/commission.js"
import { BUCKET, TYPE, upload } from "./support/negligence.js"
import { purgeEngine } from "./support/approvalContract.js"

const svc = () => serviceClient()
const START = "2025-10-01"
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

/** `held` is what the client keeps back of the contract. */
async function readySor({ held, ...values } = {}, release = "may") {
    const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, salesDirectorId: ids.head })
    made.push(id)
    await ok(svc().from("sales_opportunities").update({ project_type: "SSP", contract_date: RELEASES[release].contract, ...values }).eq("id", id), "sor")
    for (const condition of TICKS) {
        await done(call("superAdmin", "commission_tick_condition", { p_opportunity_id: id, p_condition: condition, p_collected_on: condition === "full_collection" ? RELEASES[release].collected : null, ...(held && condition === "full_collection" && { p_held_back: held }) }))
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
const personOn = (line, key) => line.people.find((p) => p.employee.id === ids[key])
const view = (key, id) => done(call(key, "commission_sor_view", { p_opportunity_id: id }))
const card = (key, releaseId, of) => call(key, "commission_release_card", { p_release_id: releaseId, ...(of && { p_employee_id: ids[of] }) })
const person = (key, of) => done(call(key, "commission_person", of ? { p_employee_id: ids[of] } : {}))
const giveBack = (id, returnedOn, amount = null, reason = null, key = "finance") =>
    call(key, "commission_record_warranty_return", { p_opportunity_id: id, p_returned_on: returnedOn, p_amount: amount, p_reason: reason })
const undo = (id, condition, key = "finance") => call(key, "commission_undo_condition", { p_opportunity_id: id, p_condition: condition, p_reason: "Wrong day" })
const conditions = (key, id) => done(call(key, "commission_sor_conditions", { p_opportunity_id: id }))
/** A Draft of one of the RELEASES, with nothing approved on it. */
const draft = (release) => done(call("superAdmin", "commission_create_release", { p_kind: RELEASES[release].kind ?? release, p_year: RELEASES[release].year }))
const approveLines = async (releaseId) => {
    for (const { id } of await linesOf(releaseId)) await approveLine(id)
}
/** Every line an SOR has: its release, its part and where it stands. */
const partsOf = (id) => run("select release_id, part, status from public.commission_release_lines where opportunity_id = $1 order by part, created_at", [id])
const partOn = (release, sorId, part) => release.lines.find((l) => l.opportunityId === sorId && l.part === part)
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

describe("recording it", () => {
    const tick = (id, held, key = "finance", condition = "full_collection") =>
        call(key, "commission_tick_condition", { p_opportunity_id: id, p_condition: condition, p_collected_on: condition === "full_collection" ? "2026-04-10" : null, p_held_back: held })

    it("is for Finance with the Full Collection tick, more than nothing and less than the contract", async () => {
        const id = await readySor({ expected_value: 1000 })
        await done(undo(id, "full_collection"))
        await done(undo(id, "finance_validation"))
        for (const held of [0, -5, 0.004, 1000, 1000.01, "NaN", "Infinity"]) expect((await tick(id, held)).error?.code, String(held)).toBe("22023")
        expect((await tick(id, 10, "finance", "finance_validation")).error?.code).toBe("22023")
        for (const key of ["hr", "dealOwner", "checkByTwo", "ordinary"]) expect((await tick(id, 10, key)).error?.code, key).toBe("42501")
        await run("update public.sales_opportunities set expected_value = 0 where id = $1", [id])
        expect((await tick(id, 10)).error?.message).toContain("contract value")
        await run("update public.sales_opportunities set expected_value = 1000 where id = $1", [id])
        await done(tick(id, 999.99))
        await done(tick(id, null, "finance", "finance_validation"))
        // It counts as collected without the part kept back.
        expect(await conditions("finance", id)).toMatchObject({ ready: true, warrantyHold: { percent: 100, held: 999.99, state: "waiting", canRecord: true, canUndo: false } })
    })

    it("shows the percentage to everyone and the amount of the contract to the full view only", async () => {
        const id = await readySor({ expected_value: 77777, held: 7777.7 })
        await done(giveBack(id, "2026-06-05", 3888.85, "Two crates were never accepted."))
        for (const key of ["finance", "superAdmin", FIRST]) expect((await conditions(key, id)).warrantyHold, key).toMatchObject({ percent: 10, returnedPercent: 5, held: 7777.7, returned: 3888.85, reason: "Two crates were never accepted." })
        for (const key of ["dealOwner", "hr", "technical", "ordinary"]) {
            const data = key === "technical" || key === "ordinary" ? (await view(key, id)).conditions : await conditions(key, id)
            expect(data.warrantyHold, key).toMatchObject({ percent: 10, returnedPercent: 5, state: "returned", returnedOn: "2026-06-05", canRecord: false, canUndo: false })
            for (const hidden of ["held", "returned"]) expect(data.warrantyHold, key).not.toHaveProperty(hidden)
            expect(JSON.stringify(await view(key, id)), key).not.toMatch(/7777\.7|3888\.85|77777/)
        }
        // Someone who cannot open the SOR does not read what Finance typed.
        expect((await view("ordinary", id)).conditions.warrantyHold).not.toHaveProperty("reason")
        const rows = (await done(call("hr", "commission_release_readiness"))).rows
        expect(rows.find((r) => r.opportunityId === id).warrantyHold).toMatchObject({ percent: 10, state: "returned" })
        expect(JSON.stringify(rows)).not.toMatch(/7777\.7|3888\.85/)
    })

    it("takes what came back once, by Finance, with a reason when it is not all of it", async () => {
        const id = await readySor({ expected_value: 1000, held: 100 })
        for (const key of ["hr", "dealOwner", "checkByTwo", "ordinary"]) expect((await giveBack(id, "2026-06-05", null, null, key)).error?.code, key).toBe("42501")
        for (const [what, ...args] of [
            ["no day", null], ["before Full Collection", "2026-04-09"], ["more than was kept", "2026-06-05", 100.01, "x"], ["less than nothing", "2026-06-05", -1, "x"],
            ["part of it without a reason", "2026-06-05", 99.99, "  "], ["nothing without a reason", null, 0], ["no number", "2026-06-05", "NaN", "x"],
        ]) expect((await giveBack(id, ...args)).error?.code, what).toBe("22023")
        await done(giveBack(id, "2026-04-10"))
        expect((await giveBack(id, "2026-06-05")).error?.code).toBe("23505")
        await done(undo(id, "warranty_return"))
        await done(giveBack(id, "2026-06-05"))
        const { warrantyHold } = await conditions("dealOwner", id)
        // The percentage is for everyone, the pesos for the full view.
        expect(warrantyHold.history[0]).toMatchObject({ percent: 10, returnedOn: "2026-04-10" })
        expect(warrantyHold.history[0]).not.toHaveProperty("returned")
        expect((await conditions("finance", id)).warrantyHold.history[0]).toMatchObject({ percent: 10, returned: 100 })
        expect(warrantyHold).toMatchObject({ state: "returned", returnedOn: "2026-06-05", history: [{ by: { id: ids.finance }, undoneBy: { id: ids.finance }, reason: "Wrong day" }] })
        // Without the tick there is nothing kept back, and so nothing that came back.
        await done(undo(id, "full_collection"))
        const undone = await conditions("finance", id)
        expect(undone).not.toHaveProperty("warrantyHold")
        expect(undone.warrantyHistory).toHaveLength(2)
        expect((await giveBack(id, "2026-06-05")).error?.code).toBe("P0002")
        expect(await run("select 1 from public.commission_release_conditions where opportunity_id = $1 and condition = 'warranty_return' and undone_at is null", [id])).toEqual([])
    })
})

describe("the history of what was undone", () => {
    it("says what was recorded: the percent and days to everyone, pesos to the full view, the note to who opens the SOR", async () => {
        const id = await readySor({ expected_value: 77777, held: 7777.7 })
        await done(giveBack(id, "2026-06-05", 3888.85, "Two crates were never accepted."))
        await done(undo(id, "full_collection"))
        // It says what was true on that day, whatever the contract value is now.
        await run("update public.sales_opportunities set expected_value = 10000 where id = $1", [id])
        const read = async (key) => {
            const data = key === "technical" || key === "ordinary" ? (await view(key, id)).conditions : await conditions(key, id)
            return [data.conditions.find((c) => c.key === "full_collection").history[0], data.warrantyHistory[0]]
        }
        for (const key of ["finance", "superAdmin", FIRST, "dealOwner", "hr", "technical", "ordinary"]) {
            const [tick, back] = await read(key)
            expect(tick, key).toMatchObject({ heldPercent: 10, collectedOn: "2026-04-10" })
            expect(back, key).toMatchObject({ percent: 5, returnedOn: "2026-06-05", undoneBy: { id: ids.finance } })
            if (["finance", "superAdmin", FIRST].includes(key)) {
                expect(tick, key).toMatchObject({ held: 7777.7 })
                expect(back, key).toMatchObject({ returned: 3888.85, note: "Two crates were never accepted.", reason: "Wrong day" })
            } else {
                expect(tick, key).not.toHaveProperty("held")
                expect(back, key).not.toHaveProperty("returned")
            }
        }
        expect((await read("dealOwner"))[1].note).toBe("Two crates were never accepted.")
        for (const hidden of ["note", "reason"]) expect((await read("ordinary"))[1]).not.toHaveProperty(hidden)
        // A tick with nothing kept back says nothing new.
        const plain = await readySor()
        await done(undo(plain, "full_collection"))
        const data = await conditions("finance", plain)
        expect(data).not.toHaveProperty("warrantyHistory")
        for (const key of ["heldPercent", "held"]) expect(data.conditions[0].history[0]).not.toHaveProperty(key)
    })
})

describe("the two parts", () => {
    // Values that do not come out even, someone with two shares, and a sliver of a contract.
    it.each([
        [{ expected_value: 123456.78, held: 12345.67 }], [{ expected_value: 77777.77, held: 0.01 }], [{ expected_value: 100000.01, held: 33333.33, project_type: "CP", support_sales_1_id: ids.technical }], [{ expected_value: 3.33, held: 1.11 }],
    ])("add up to the full share, to the centavo: %o", async ({ held, ...values }) => {
        const { releaseId, opportunities: [id, whole] } = await paid({ sors: [{ ...values, held }, values] })
        const first = await shown(releaseId)
        expectAddsUp(first)
        await done(giveBack(id, "2026-06-05"))
        const later = await draft("november")
        await approveLines(later)
        await approveWholeRelease(later, FIRST, SECOND)
        const second = await shown(later)
        expectAddsUp(second)
        const [now, waits, full] = [partOn(first, id, "main"), partOn(second, id, "warranty"), partOn(first, whole, "main")]
        expect(now.people.map((p) => p.employee.id)).toEqual(full.people.map((p) => p.employee.id))
        for (const [i, p] of full.people.entries()) {
            expect(cents(now.people[i].amount) + cents(waits.people[i].amount), p.employee.name).toBe(cents(p.amount))
            expect(now.people[i].split).toEqual({ full: p.amount, now: now.people[i].amount, waits: waits.people[i].amount })
            expect(Math.abs(cents(waits.people[i].amount) - (p.amount * held * 100) / values.expected_value)).toBeLessThanOrEqual(1)
            // Two shares of one person come to that amount too.
            for (const line of [now, waits]) expect(line.people[i].parts.reduce((sum, x) => sum + x.amount, 0)).toBeCloseTo(line.people[i].amount, 6)
        }
        expect(cents(now.commissionPool) + cents(waits.commissionPool)).toBe(cents(full.commissionPool))
        // Nothing kept back: nothing new on the line but its part.
        for (const key of ["hold", "full"]) expect(full).not.toHaveProperty(key)
        expect(full.people[0]).not.toHaveProperty("split")
        expect(JSON.stringify(first)).not.toContain('"full":{')
        expect(await conditions("finance", whole)).not.toHaveProperty("warrantyHold")
    })

    it("are cut from one whole, whatever changes between the two releases", async () => {
        const { releaseId, sorId } = await paid({ sors: [{ expected_value: 88888.88, held: 8888.88 }] })
        const before = partOn(await shown(releaseId), sorId, "main")
        await run("update public.sales_opportunities set expected_value = 20000, deal_owner_id = $2 where id = $1", [sorId, ids.ordinary])
        await run("insert into public.commission_position_holders (position_id, opportunity_id, employee_id) values ($1, $2, $3)", [positions.Rigger, sorId, ids.ordinary])
        await done(giveBack(sorId, "2026-06-05"))
        const later = await draft("november")
        const line = partOn(await shown(later), sorId, "warranty")
        expect(line.hold.percent).toBe(10)
        expect(line.people.map((p) => [p.employee.id, p.amount])).toEqual(before.people.map((p) => [p.employee.id, p.split.waits]))
        // Their own page says the same as the SOR and the release.
        const { split } = personOn(before, "outsider")
        const row = (await person("outsider")).realized.find((r) => r.id === sorId)
        expect(row).toMatchObject({ amount: split.full, paid: split.now, warranty: { percent: 10, waits: split.waits, comesBack: split.waits, paid: split.waits } })
        expect((await view("outsider", sorId)).mine).toMatchObject({ amount: split.full, paid: split.now, warranty: { waits: split.waits } })
    })
})

describe("joining a release", () => {
    it("takes a return on the last day of the cut-off, and leaves one a day later for the next release", async () => {
        const inTime = await readySor({ held: 10000 })
        const late = await readySor({ held: 10000 })
        const never = await readySor({ held: 10000 })
        await approveLines(await draft("may"))
        const [{ id: may }] = await run("select id from public.commission_releases")
        await approveWholeRelease(may, FIRST, SECOND)
        await done(giveBack(inTime, "2026-10-31"))
        await done(giveBack(late, "2026-11-01"))
        // Until the catch-up is made, what came back in 2026 is expected on it, as any SOR collected in 2026 is.
        expect((await conditions("dealOwner", inTime)).warrantyHold.schedule).toMatchObject({ onRelease: false, release: { kind: "catch_up", year: 2026 } })
        const november = await draft("november")
        expect((await linesOf(november)).map((l) => l.opportunity_id)).toEqual([inTime])
        expect(await partsOf(inTime)).toEqual([{ release_id: may, part: "main", status: "in_release" }, { release_id: november, part: "warranty", status: "in_release" }])
        expect((await conditions("dealOwner", inTime)).warrantyHold.schedule).toMatchObject({ onRelease: true, release: { id: november } })
        expect((await conditions("dealOwner", late)).warrantyHold.schedule).toMatchObject({ onRelease: false, release: { kind: "catch_up", year: 2026 } })
        expect((await conditions("dealOwner", never)).warrantyHold.schedule).toMatchObject({ onRelease: false, release: null, waiting: ["warranty"] })
        // The cut-off moves it, both ways.
        await done(call("superAdmin", "commission_set_release_cutoff", { p_release_id: november, p_cutoff: "2026-11-01" }))
        expect((await linesOf(november)).map((l) => l.opportunity_id).sort()).toEqual([inTime, late].sort())
        await done(call("superAdmin", "commission_set_release_cutoff", { p_release_id: november, p_cutoff: "2026-10-30" }))
        expect(await linesOf(november)).toEqual([])
        await done(call("superAdmin", "commission_set_release_cutoff", { p_release_id: november, p_cutoff: "2026-10-31" }))
        await approveLines(november)
        await approveWholeRelease(november, FIRST, SECOND)
        expect((await linesOf(await draft("third"))).map((l) => l.opportunity_id)).toEqual([late])
    })

    it("joins and leaves an open Draft as Finance records and undoes the return, until its line is on an approved release", async () => {
        const { releaseId: may, sorId } = await paid({ sors: [{ held: 10000 }] })
        const november = await draft("november")
        expect(await linesOf(november)).toEqual([])
        await done(giveBack(sorId, "2026-06-05"))
        const [line] = await linesOf(november)
        await approveLine(line.id)
        // An approved line on a Draft can still go, as with any condition.
        await done(undo(sorId, "warranty_return"))
        expect(await linesOf(november)).toEqual([])
        await done(giveBack(sorId, "2026-06-06"))
        await approveLines(november)
        const { lines: [{ history }] } = await shown(november)
        expect(history.map((h) => h.action)).toEqual(["joined", "approved", "approval_cleared", "left", "joined", "approved"])
        await approveWholeRelease(november, FIRST, SECOND)
        expect((await undo(sorId, "warranty_return")).error?.code).toBe("AP409")
        expect((await conditions("finance", sorId)).warrantyHold.canUndo).toBe(false)
        expect((await undo(sorId, "full_collection")).error?.code).toBe("AP409")
        // Neither part joins anything again.
        expect(await linesOf(await draft("third"))).toEqual([])
        expect((await shown(may)).lines[0].history.map((h) => h.action)).toEqual(["joined", "approved"])
    })

    it("never takes the same part twice, whoever writes it", async () => {
        const { releaseId: may, sorId } = await paid({ sors: [{ held: 10000 }] })
        await done(giveBack(sorId, "2026-06-05"))
        const november = await draft("november")
        await approveLines(november)
        await approveWholeRelease(november, FIRST, SECOND)
        const third = await draft("third")
        for (const part of ["main", "warranty"]) {
            await expect(run("insert into public.commission_release_lines (release_id, opportunity_id, part) values ($1, $2, $3)", [third, sorId, part]), part).rejects.toMatchObject({ code: "23505" })
        }
        await expect(run("insert into public.commission_release_lines (release_id, opportunity_id, part) values ($1, $2, 'third')", [third, sorId])).rejects.toMatchObject({ code: "23514" })
        expect((await partsOf(sorId)).map((l) => l.release_id)).toEqual([may, november])
    })

    it("can have both parts on one release, each with its own adjustment, and Management may set one aside alone", async () => {
        const id = await readySor({ held: 40000 })
        await done(giveBack(id, "2026-04-20"))
        const may = await draft("may")
        const lines = (await shown(may)).lines
        expect(lines.map((l) => l.part)).toEqual(["main", "warranty"])
        await adjust(lines[1].id, "technical", 50)
        const [main, warranty] = (await shown(may)).lines
        expect(personOn(main, "technical").cuts).toEqual([])
        expect(personOn(warranty, "technical").cuts).toMatchObject([{ key: "adjustment", percent: 50 }])
        expect(main.history.map((h) => h.action)).toEqual(["joined"])
        await done(call("checkByTwo", "commission_set_line_aside", { p_line_id: warranty.id, p_how: "held_back", p_reason: "Papers" }))
        await approveLines(may)
        await approveWholeRelease(may, FIRST, SECOND)
        const november = await draft("november")
        const [again] = (await shown(november)).lines
        expect(again).toMatchObject({ opportunityId: id, part: "warranty" })
        // Its adjustment came along; the first part had none.
        expect(personOn(again, "technical").cuts).toMatchObject([{ percent: 50 }])
        for (const p of again.people) expect(cents(p.amount) + cents(main.people.find((x) => x.employee.id === p.employee.id).amount)).toBe(cents(p.split.full))
    })

    it("asks again for both parts when the contract value moves under two approved lines", async () => {
        const id = await readySor({ held: 40000 })
        await done(giveBack(id, "2026-04-20"))
        const may = await draft("may")
        await approveLines(may)
        await ok(svc().from("sales_opportunities").update({ expected_value: 150000 }).eq("id", id), "sor")
        const { lines } = await shown(may)
        expect(lines.map((l) => [l.part, l.approved])).toEqual([["main", null], ["warranty", null]])
        for (const line of lines) expect(line.hold.contract).toBe(150000)
        expectAddsUp(await shown(may))
    })
})

describe("a part marked paid outside the app", () => {
    const tickAgain = (id, held, day = "2026-04-11") =>
        call("finance", "commission_tick_condition", { p_opportunity_id: id, p_condition: "full_collection", p_collected_on: day, ...(held && { p_held_back: held }) })
    /** An SOR on the May Draft with one of its lines marked paid outside, and Full Collection undone. */
    const markedOutside = async (part, held) => {
        const id = await readySor({ held })
        if (part === "warranty") await done(giveBack(id, "2026-04-20"))
        const may = await draft("may")
        const line = partOn(await shown(may), id, part)
        await done(call("checkByTwo", "commission_set_line_aside", { p_line_id: line.id, p_how: "paid_outside", p_reason: "Paid by check" }))
        await done(undo(id, "full_collection"))
        return id
    }
    const statuses = async (id) => (await partsOf(id)).map((l) => [l.part, l.status])
    const refused = async (id, held, says) => {
        const { error } = await tickAgain(id, held)
        expect(error?.code).toBe("AP409")
        expect(error.message).toContain("already marked paid outside the app")
        expect(error.message).toContain(says)
    }

    it("never pays any part of a whole SOR paid outside", async () => {
        const id = await markedOutside("main")
        await readySor()
        await refused(id, 10000, "with nothing kept back")
        await done(tickAgain(id))
        expect((await giveBack(id, "2026-04-20")).error?.code).toBe("P0002")
        expect(await statuses(id)).toEqual([["main", "paid_outside"]])
        const [{ id: may }] = await run("select id from public.commission_releases")
        await approveLines(may)
        await approveWholeRelease(may, FIRST, SECOND)
        expect(await linesOf(await draft("november"))).toEqual([])
    })

    it("does not pay the part kept back again in the first part", async () => {
        const id = await markedOutside("warranty", 10000)
        await refused(id, null, "the same amount kept back")
        await refused(id, 9999.99, "the same amount kept back")
        await done(tickAgain(id, 10000))
        await done(giveBack(id, "2026-04-20"))
        expect(await statuses(id)).toEqual([["main", "in_release"], ["warranty", "paid_outside"]])
        const [{ id: may }] = await run("select id from public.commission_releases")
        const main = partOn(await shown(may), id, "main")
        for (const p of main.people) expect(p.amount).toBe(p.split.now)
    })

    it("still pays the part kept back when the first one was paid outside", async () => {
        const id = await markedOutside("main", 10000)
        await refused(id, null, "the same amount kept back")
        // Also when the contract value no longer allows that amount: no other one can be given.
        await run("update public.sales_opportunities set expected_value = 5000 where id = $1", [id])
        await done(tickAgain(id, 10000))
        await done(giveBack(id, "2026-04-20"))
        expect(await statuses(id)).toEqual([["main", "paid_outside"], ["warranty", "in_release"]])
    })
})

describe("a contract value that comes down to the part kept back", () => {
    it("is said to the full view, and to nobody else", async () => {
        const id = await readySor({ expected_value: 100000, held: 10000 })
        const may = await draft("may")
        const covers = async (key) => (await conditions(key, id)).warrantyHold.coversContract
        const worth = (value) => run("update public.sales_opportunities set expected_value = $2 where id = $1", [id, value])
        await worth(10000.01)
        expect(await covers("finance")).toBeUndefined()
        for (const value of [10000, 9000]) {
            await worth(value)
            for (const key of ["finance", "superAdmin", FIRST]) expect(await covers(key), key).toBe(true)
            for (const key of ["dealOwner", "hr"]) expect((await conditions(key, id)).warrantyHold, key).not.toHaveProperty("coversContract")
            const { hold, releaseAmount } = partOn(await shown(may), id, "main")
            expect(hold.held).toBeGreaterThanOrEqual(hold.contract)
            expect(releaseAmount).toBe(0)
        }
    })
})

describe("when it does not all come back", () => {
    it("pays the part that did, and nothing of the rest", async () => {
        const { releaseId, sorId } = await paid({ sors: [{ expected_value: 100000, held: 10000 }] })
        const first = partOn(await shown(releaseId), sorId, "main")
        await done(giveBack(sorId, "2026-06-05", 2500, "The client kept the rest for two broken crates."))
        const november = await draft("november")
        const release = await shown(november)
        const line = partOn(release, sorId, "warranty")
        for (const [i, p] of line.people.entries()) {
            expect(Math.abs(cents(p.amount) - cents(first.people[i].split.waits) / 4)).toBeLessThanOrEqual(1)
            expect(p.split).toEqual(first.people[i].split)
        }
        expect(line.hold).toMatchObject({ held: 10000, returned: 2500, percent: 10 })
        await approveLines(november)
        await approveWholeRelease(november, FIRST, SECOND)
        expectAddsUp(await shown(november))
        expect((await view("technical", sorId)).mine.warranty).toMatchObject({ waits: personOn(line, "technical").split.waits, comesBack: personOn(line, "technical").amount, paid: personOn(line, "technical").amount, settled: true })
    })

    it("pays nothing when the client never returns it", async () => {
        const { sorId } = await paid({ sors: [{ held: 10000 }] })
        const november = await draft("november")
        await done(giveBack(sorId, null, 0, "The client closed."))
        expect(await linesOf(november)).toEqual([])
        expect((await conditions("dealOwner", sorId)).warrantyHold).toMatchObject({ state: "not_returned", returnedPercent: 0, returnedOn: null, reason: "The client closed." })
        expect((await view("technical", sorId)).mine.warranty).toMatchObject({ comesBack: 0, paid: 0 })
        const [row] = (await person("technical")).realized
        expect(row.warranty).toMatchObject({ state: "not_returned", comesBack: 0 })
        expect(row.warranty.waits).toBeGreaterThan(0)
    })
})

describe("what is read again for the later release", () => {
    it("is who is Regular: someone who no longer is does not get the waiting part, and someone who has become so does", async () => {
        const { releaseId: may, sorId } = await notRegular("head", () => paid({ sors: [{ held: 10000 }] }))
        await done(giveBack(sorId, "2026-06-05"))
        const november = await draft("november")
        await approveLines(november)
        await notRegular("technical", () => approveWholeRelease(november, FIRST, SECOND))
        const [first, second] = [partOn(await shown(may), sorId, "main"), partOn(await shown(november), sorId, "warranty")]
        expect(personOn(first, "head").releaseAmount).toBe(0)
        expect(personOn(second, "head").releaseAmount).toBe(personOn(second, "head").amount)
        expect(personOn(first, "technical").releaseAmount).toBe(personOn(first, "technical").amount)
        expect(personOn(second, "technical")).toMatchObject({ releaseAmount: 0, notRegular: { keptAmount: personOn(second, "technical").amount } })
        expectAddsUp(await shown(november))
        await markReleased(november)
        expect((await card("technical", november)).error?.code).toBe("P0002")
    })

    it("is the KPI Score: each part takes the one of its own release", async () => {
        await done(call("superAdmin", "commission_set_kpi_bands", { p_bands: [{ from: 80, to: 100, keep: 100 }, { from: 50, to: 79, keep: 60 }, { from: 0, to: 49, keep: null }] }))
        await run("update public.commission_kpi_records set decided_score = 70 where employee_id = $1 and cycle_start = $2", [ids.technical, CYCLES[1]])
        const { releaseId: may, sorId } = await paid({ sors: [{ held: 10000 }] })
        await done(giveBack(sorId, "2026-06-05"))
        const november = await draft("november")
        expect(personOn(partOn(await shown(may), sorId, "main"), "technical").cuts).toEqual([])
        expect(personOn(partOn(await shown(november), sorId, "warranty"), "technical").cuts).toMatchObject([{ key: "kpi", percent: 40 }])
        expect(personOn(partOn(await shown(november), sorId, "warranty"), "outsider").cuts).toEqual([])
    })
})

describe("a Negligence Case on an SOR paid in two parts", () => {
    it("decided before the first, lowers each part once and takes nothing back", async () => {
        const id = await readySor({ held: 10000 })
        const may = await draft("may")
        await decided(id)
        await approveLines(may)
        await approveWholeRelease(may, FIRST, SECOND)
        await done(giveBack(id, "2026-06-05"))
        const november = await draft("november")
        await approveLines(november)
        await approveWholeRelease(november, FIRST, SECOND)
        for (const release of [await shown(may), await shown(november)]) {
            expect(personOn(release.lines[0], "technical").cuts.map((c) => [c.key, c.percent])).toEqual([["negligence", RATES.operations.major]])
            expect(release.charges).toEqual([])
            expectAddsUp(release)
        }
        expect(await run("select 1 from public.commission_negligence_charges")).toEqual([])
    })

    it("decided between the two, is a cut on the waiting part and takes its part of what was already paid", async () => {
        const { releaseId: may, sorId } = await paid({ sors: [{ held: 40000 }] })
        const first = personOn((await shown(may)).lines[0], "technical")
        const caseId = await decided(sorId, { level: "moderate" })
        expect(await outcome("technical", caseId)).toMatchObject({ state: "after_payment", warranty: { state: "not_on_release", percent: RATES.operations.moderate } })
        await done(giveBack(sorId, "2026-06-05"))
        const november = await draft("november")
        await approveLines(november)
        const release = await shown(november)
        const second = personOn(release.lines[0], "technical")
        expect(second.cuts.map((c) => [c.key, c.percent])).toEqual([["negligence", 12.5]])
        // Of what the first part paid, not of the whole share.
        expect(release.charges).toMatchObject([{ caseId, paidOn: { kind: "may" }, percent: 12.5 }])
        expect(Math.abs(cents(release.charges[0].amount) - cents(first.releaseAmount) * 0.125)).toBeLessThanOrEqual(1)
        expectAddsUp(release)
        expect(await outcome("technical", caseId)).toMatchObject({ state: "after_payment", warranty: { state: "lowered", people: [{ amount: second.cuts[0].amount }] } })
        await approveWholeRelease(november, FIRST, SECOND)
        expect(await run("select count(*)::int as n from public.commission_negligence_charges where case_id = $1", [caseId])).toEqual([{ n: 1 }])
        expect((await shown(november)).charges).toEqual(release.charges)
    })

    it("decided after both, takes from each once, from the next release that pays the person", async () => {
        const { releaseId: may, sorId } = await paid({ sors: [{ held: 40000 }] })
        await done(giveBack(sorId, "2026-06-05"))
        const november = await draft("november")
        await approveLines(november)
        await approveWholeRelease(november, FIRST, SECOND)
        const paidOn = [personOn((await shown(may)).lines[0], "technical"), personOn((await shown(november)).lines[0], "technical")].map((p) => p.releaseAmount)
        const caseId = await decided(sorId, { level: "moderate" })
        const page = await person("technical")
        expect(page.charges.map((c) => c.caseId)).toEqual([caseId, caseId])
        const { releaseId: third } = await ready({ release: "third", sors: [{ expected_value: 900000 }] })
        const release = await shown(third)
        expect(release.charges.map((c) => c.paidOn.kind).sort()).toEqual(["may", "november"])
        for (const charge of release.charges) {
            expect(Math.abs(cents(charge.amount) - cents(paidOn[charge.paidOn.kind === "may" ? 0 : 1]) * 0.125)).toBeLessThanOrEqual(1)
            expect(charge.taken).toBe(charge.amount)
        }
        await approveWholeRelease(third, FIRST, SECOND)
        expectAddsUp(await shown(third))
        expect((await person("technical")).charges).toEqual([])
        expect(await run("select count(*)::int as n from public.commission_negligence_charges where release_id = $1", [third])).toEqual([{ n: 2 }])
    })

    it("lowers both parts once when they are on one release, and is one open thing there while it waits", async () => {
        const id = await readySor({ held: 40000 })
        await done(giveBack(id, "2026-04-20"))
        const may = await draft("may")
        const caseId = await file(id, { level: "moderate" })
        await approveLines(may)
        expect((await shown(may)).open.filter((o) => o.kind === "negligence_open")).toHaveLength(1)
        await timeOver(caseId)
        await done(answer(FIRST, caseId, "decide", "approved", "The list was right."))
        for (const line of (await shown(may)).lines) expect(personOn(line, "technical").cuts.map((c) => c.percent), line.part).toEqual([12.5])
    })
})

describe("what people read", () => {
    it("is the waiting part apart, in the SOR's Commission view, on My commission and on the release card", async () => {
        const { releaseId: may, sorId } = await paid({ sors: [{ expected_value: 100000, held: 10000 }] })
        const line = partOn(await shown(may), sorId, "main")
        const { split } = personOn(line, "technical")
        const seen = await view("technical", sorId)
        expect(seen).toMatchObject({ settled: true, fixed: true, conditions: { warrantyHold: { percent: 10, state: "waiting" } } })
        expect(seen.mine).toEqual({ amount: split.full, paid: split.now, cuts: [], warranty: { waits: split.waits, comesBack: split.waits, paid: split.waits, cuts: [], settled: false } })
        const holders = seen.split.departmentShares.flatMap((d) => d.positions ?? []).flatMap((p) => p.holders)
        const own = holders.find((h) => h.employee.id === ids.technical)
        expect(own).toMatchObject({ paid: split.now, warranty: { waits: split.waits } })
        expect(own.amount).toBeCloseTo(split.full, 2)
        for (const key of ["amount", "paid", "warranty"]) expect(holders.find((h) => h.employee.id === ids.outsider)).not.toHaveProperty(key)
        expect((await view("ordinary", sorId)).mine).toBeNull()
        // A head also sees it for each of their people.
        const byHead = (await view("outsider", sorId)).split.departmentShares.flatMap((d) => d.positions ?? []).flatMap((p) => p.holders)
        expect(byHead.find((h) => h.employee.id === ids.technical).warranty.waits).toBe(split.waits)

        const page = await person("technical")
        expect(page.realized[0]).toMatchObject({ amount: split.full, paid: split.now, warranty: { percent: 10, state: "waiting", waits: split.waits, comesBack: split.waits, paid: split.waits } })
        expect(JSON.stringify(page)).not.toMatch(/100000|"held"/)
        const won = (await done(call("technical", "commission_won_projects"))).rows.find((r) => r.id === sorId)
        expect(won.mine).toEqual({ amount: split.full, paid: split.now, warranty: { waits: split.waits, comesBack: split.waits, paid: split.waits, settled: false } })

        await markReleased(may)
        const { data } = await card("technical", may)
        expect(data).toMatchObject({ total: split.now, lines: [{ part: "main", heldPercent: 10, split, share: split.now, amount: split.now }] })
        expect(JSON.stringify(data)).not.toMatch(/100000|"held"/)
        await done(giveBack(sorId, "2026-06-05"))
        const november = await draft("november")
        await approveLines(november)
        await approveWholeRelease(november, FIRST, SECOND)
        await markReleased(november)
        expect((await card("technical", november)).data).toMatchObject({ total: split.waits, lines: [{ part: "warranty", split, amount: split.waits }] })
        expect((await view("technical", sorId)).mine.warranty).toMatchObject({ paid: split.waits, settled: true })
        expect((await person("technical")).releases).toHaveLength(2)
    })

    it("has a cut on the waiting part with that part, and never a typed one on a Draft outside the full view", async () => {
        const { sorId } = await paid({ sors: [{ held: 10000 }] })
        await decided(sorId, { level: "moderate" })
        await done(giveBack(sorId, "2026-06-05"))
        const november = await draft("november")
        const [{ id: lineId }] = await linesOf(november)
        await adjust(lineId, "technical", 50)
        const { mine } = await view("technical", sorId)
        expect(mine.cuts).toEqual([])
        expect(mine.warranty.cuts.map((c) => c.key)).toEqual(["negligence"])
        const [row] = (await person("technical")).realized
        expect(row).not.toHaveProperty("cut")
        expect(row.warranty.cut).toMatchObject({ settled: false, paid: mine.warranty.paid, cuts: [{ key: "negligence" }] })
        expect((await person("finance", "technical")).realized[0].warranty.cut.cuts.map((c) => c.key)).toEqual(["negligence", "adjustment"])
    })

    it("leaves the new functions to those who may call them", async () => {
        const open = await run(
            `select distinct p.proname from pg_proc p, unnest(array['anon', 'authenticated']) r
              where p.pronamespace = 'public'::regnamespace and p.proname ~ '^_(commission|approval)' and has_function_privilege(r, p.oid, 'execute')`)
        expect(open).toEqual([])
    })
})
