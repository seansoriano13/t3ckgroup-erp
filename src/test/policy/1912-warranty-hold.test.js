/**
 * Warranty Hold (#1912, spec #1898): the part of a contract the client keeps back until the warranty ends.
 * 20270203230000_1912_commission_warranty_hold.sql
 * The client may return it in several payments (#2028): 20270204130000_2028_commission_warranty_payments.sql
 *
 * The SORs, people and releases of 1910-negligence-cut.test.js: May 2026 (cut-off April 30), November 2026 (October 31)
 * and May 2027, approved in that order, all with cuts. dealOwner owns every SOR (80% of Sales) and head is its Sales
 * Director (20%); in Operations, technical is the Rigger (70%) and outsider the Lead and head (30%). Every number is made up.
 */
import { readFileSync } from "node:fs"
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { makeSor } from "./support/rows.js"
import { approveWholeRelease, clearFinalApproval, finalYes, ok, setFinalApprovers, useCommissionSetup } from "./support/commission.js"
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
const undoPayment = (id, payment, reason = "Wrong day") => call("finance", "commission_undo_condition", { p_opportunity_id: id, p_condition: "warranty_return", p_reason: reason, p_payment_id: payment })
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
        expect(await conditions("finance", id)).toMatchObject({ ready: true, warrantyHold: { percent: 100, held: 999.99, state: "waiting", canRecord: true, payments: [], waits: 999.99 } })
    })

    it("shows the percentage to everyone and the amount of the contract to the full view only", async () => {
        const id = await readySor({ expected_value: 77777, held: 7777.7 })
        await done(giveBack(id, "2026-06-05", 3888.85, "Two crates were never accepted."))
        for (const key of ["finance", "superAdmin", FIRST]) expect((await conditions(key, id)).warrantyHold, key).toMatchObject({ percent: 10, returnedPercent: 5, held: 7777.7, returned: 3888.85, closed: { amount: 3888.85, reason: "Two crates were never accepted." }, payments: [{ amount: 3888.85 }] })
        for (const key of ["dealOwner", "hr", "technical", "ordinary"]) {
            const data = key === "technical" || key === "ordinary" ? (await view(key, id)).conditions : await conditions(key, id)
            expect(data.warrantyHold, key).toMatchObject({ percent: 10, returnedPercent: 5, state: "returned", returnedOn: "2026-06-05", canRecord: false, payments: [{ percent: 5, canUndo: false }], closed: { percent: 5, canUndo: false } })
            for (const hidden of ["held", "returned", "waits"]) expect(data.warrantyHold, key).not.toHaveProperty(hidden)
            for (const record of [data.warrantyHold.payments[0], data.warrantyHold.closed]) expect(record, key).not.toHaveProperty("amount")
            expect(JSON.stringify(await view(key, id)), key).not.toMatch(/7777\.7|3888\.85|77777/)
        }
        // Someone who cannot open the SOR does not read what Finance typed.
        expect((await view("ordinary", id)).conditions.warrantyHold.closed).not.toHaveProperty("reason")
        const rows = (await done(call("hr", "commission_release_readiness"))).rows
        expect(rows.find((r) => r.opportunityId === id).warrantyHold).toMatchObject({ percent: 10, state: "returned" })
        expect(JSON.stringify(rows)).not.toMatch(/7777\.7|3888\.85/)
    })

    it("takes what came back by Finance, up to what was kept back, with a reason only when the rest will not come", async () => {
        const id = await readySor({ expected_value: 1000, held: 100 })
        for (const key of ["hr", "dealOwner", "checkByTwo", "ordinary"]) expect((await giveBack(id, "2026-06-05", null, null, key)).error?.code, key).toBe("42501")
        for (const [what, ...args] of [
            ["no day", null], ["before Full Collection", "2026-04-09"], ["more than was kept", "2026-06-05", 100.01, "x"], ["less than nothing", "2026-06-05", -1, "x"],
            ["less than a centavo", "2026-06-05", 0.004, "x"], ["nothing without a reason", null, 0], ["no number", "2026-06-05", "NaN", "x"], ["a reason with all of it", "2026-06-05", null, "x"],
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
        for (const h of undone.warrantyHistory) expect(h).not.toHaveProperty("closed")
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
            return [data.conditions.find((c) => c.key === "full_collection").history[0], ...data.warrantyHistory]
        }
        for (const key of ["finance", "superAdmin", FIRST, "dealOwner", "hr", "technical", "ordinary"]) {
            const [tick, back, closed] = await read(key)
            expect(tick, key).toMatchObject({ heldPercent: 10, collectedOn: "2026-04-10" })
            expect(back, key).toMatchObject({ percent: 5, returnedOn: "2026-06-05", undoneBy: { id: ids.finance } })
            if (["finance", "superAdmin", FIRST].includes(key)) {
                expect(tick, key).toMatchObject({ held: 7777.7 })
                expect(back, key).toMatchObject({ returned: 3888.85, reason: "Wrong day" })
                expect(closed, key).toMatchObject({ closed: true, percent: 5, rest: 3888.85, note: "Two crates were never accepted.", reason: "Wrong day" })
            } else {
                expect(tick, key).not.toHaveProperty("held")
                expect(back, key).not.toHaveProperty("returned")
                expect(closed, key).not.toHaveProperty("rest")
            }
        }
        expect((await read("dealOwner"))[2].note).toBe("Two crates were never accepted.")
        for (const hidden of ["note", "reason"]) for (const h of (await read("ordinary")).slice(1)) expect(h).not.toHaveProperty(hidden)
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
        expect((await conditions("finance", sorId)).warrantyHold.payments).toMatchObject([{ canUndo: false }])
        expect((await undo(sorId, "full_collection")).error?.code).toBe("AP409")
        // Neither part joins anything again.
        expect(await linesOf(await draft("third"))).toEqual([])
        expect((await shown(may)).lines[0].history.map((h) => h.action)).toEqual(["joined", "approved"])
    })

    it("never takes the first part or a payment twice, whoever writes it", async () => {
        const { releaseId: may, sorId } = await paid({ sors: [{ held: 10000 }] })
        await done(giveBack(sorId, "2026-06-05"))
        const november = await draft("november")
        await approveLines(november)
        await approveWholeRelease(november, FIRST, SECOND)
        const third = await draft("third")
        const add = (part) => run("insert into public.commission_release_lines (release_id, opportunity_id, part) values ($1, $2, $3) returning id", [third, sorId, part])
        await expect(add("main")).rejects.toMatchObject({ code: "23505" })
        // The part kept back may be on several releases, each once; the payment that is paid stays where it is.
        const [{ id: empty }] = await add("warranty")
        await expect(add("warranty")).rejects.toMatchObject({ code: "23505" })
        const [{ payment_id }] = await run("select payment_id from public.commission_release_line_payments")
        await expect(run("insert into public.commission_release_line_payments (payment_id, line_id) values ($1, $2)", [payment_id, empty])).rejects.toMatchObject({ code: "23505" })
        for (const text of ["update public.commission_release_line_payments set line_id = $1", "delete from public.commission_release_line_payments where line_id <> $1"]) await expect(run(text, [empty]), text).rejects.toMatchObject({ code: "AP409" })
        await expect(run("update public.commission_release_conditions set undone_at = now(), undone_by = ticked_by, undo_reason = 'x' where id = $1", [payment_id])).rejects.toMatchObject({ code: "AP409" })
        const shownLine = (await shown(third)).lines.find((l) => l.id === empty)
        for (const p of shownLine.people) expect(p.amount, p.employee.name).toBe(0)
        await run("delete from public.commission_release_lines where id = $1", [empty])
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
        // What was paid outside stays recorded, so its day still counts, and it is not recorded again.
        expect((await tickAgain(id, 10000, "2026-04-21")).error?.code).toBe("22023")
        await done(tickAgain(id, 10000, "2026-04-20"))
        expect((await giveBack(id, "2026-04-20")).error?.code).toBe("23505")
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

describe("a part marked paid outside keeps the whole it was cut from (#2028)", () => {
    const setSor = (id, values) => ok(svc().from("sales_opportunities").update(values).eq("id", id), "sor")
    /** What can change after money was paid outside, each with how to put back what other SORs use too. */
    const CHANGES = {
        "the rate": [() => run("update public.commission_rates set percent = percent * 2 where rate_type = 'POOL'"), () => run("update public.commission_rates set percent = percent / 2 where rate_type = 'POOL'")],
        "the project type": [(id) => setSor(id, { project_type: "CP" })],
        "the holders": [async (id) => {
            await setSor(id, { deal_owner_id: ids.ordinary })
            await run("insert into public.commission_position_holders (position_id, opportunity_id, employee_id) values ($1, $2, $3)", [positions.Rigger, id, ids.ordinary])
        }],
        "the contract value": [(id) => setSor(id, { expected_value: 20000 })],
    }
    const changing = async (what, id, act) => {
        const [change, back] = CHANGES[what]
        await change(id)
        try {
            return await act()
        } finally {
            await back?.()
        }
    }
    const amounts = (people, of) => people.map((p) => [p.employee.id, of(p)])
    const VALUES = { expected_value: 88888.88, held: 8888.88 }

    it.each(Object.keys(CHANGES))("when the first part was, and %s changes before the money comes back", async (what) => {
        const id = await readySor(VALUES)
        const may = await draft("may")
        const main = partOn(await shown(may), id, "main")
        await done(aside(main.id, "paid_outside"))
        await changing(what, id, async () => {
            await done(giveBack(id, "2026-04-20"))
            const line = await lineOn(may, id)
            expect(amounts(line.people, (p) => p.amount)).toEqual(amounts(main.people, (p) => p.split.waits))
            expect(line.hold).toMatchObject({ contract: 88888.88, percent: 10 })
            const { split } = personOn(main, "technical")
            expect((await view("technical", id)).mine).toMatchObject({ amount: split.full, paid: split.now, warranty: { waits: split.waits } })
            if (what !== "the holders") return
            // Someone new gets nothing of what was paid to the one before.
            expect((await view("ordinary", id)).mine).toBeNull()
            expect((await person("ordinary")).realized.find((r) => r.id === id)).toMatchObject({ amount: 0, paid: 0, warranty: { waits: 0, paid: 0 } })
        })
    })

    it.each(Object.keys(CHANGES))("when one of several payments was, and %s changes before the others", async (what) => {
        const id = await readySor(VALUES)
        await done(giveBack(id, "2026-04-20", 1234.56))
        const may = await draft("may")
        const { lines: [main, outside] } = await shown(may)
        await done(aside(outside.id, "paid_outside"))
        await approveLine(main.id)
        await changing(what, id, async () => {
            const now = partOn(await shown(may), id, "main")
            // Nothing it was approved for has moved.
            expect(now.approved).not.toBeNull()
            expect(amounts(now.people, (p) => p.amount)).toEqual(amounts(main.people, (p) => p.amount))
            await approveWholeRelease(may, FIRST, SECOND)
            await done(giveBack(id, "2026-06-05", 5000))
            const second = partOn(await approveAll(await draft("november")), id, "warranty")
            await done(giveBack(id, "2026-11-01"))
            await done(call("superAdmin", "commission_create_release", { p_kind: "catch_up" }))
            const [{ id: catchUp }] = await run("select id from public.commission_releases where status = 'draft'")
            const last = await lineOn(catchUp, id)
            for (const [i, p] of main.people.entries()) {
                expect(cents(p.amount) + cents(outside.people[i].amount) + cents(second.people[i].amount) + cents(last.people[i].amount), p.employee.name).toBe(cents(p.split.full))
            }
        })
    })

    it("from the first of them, when the approval of the other part is taken back", async () => {
        const id = await readySor(VALUES)
        await done(giveBack(id, "2026-04-20"))
        const may = await draft("may")
        const { lines: [main, outside] } = await shown(may)
        await approveLine(main.id)
        await done(aside(outside.id, "paid_outside"))
        await done(call("checkByTwo", "approval_take_back", { p_type: "commission_line", p_record: main.id, p_step: "approve", p_reason: "Look again" }))
        await setSor(id, { expected_value: 20000 })
        const now = partOn(await shown(may), id, "main")
        expect(now.approved).toBeNull()
        expect(amounts(now.people, (p) => p.amount)).toEqual(amounts(main.people, (p) => p.amount))
    })

    it("only while it is marked so, and one marked before there was a copy reads today's figures", async () => {
        const id = await readySor(VALUES)
        const may = await draft("may")
        const main = partOn(await shown(may), id, "main")
        await done(aside(main.id, "paid_outside"))
        const copy = async () => (await run("select outside_whole as whole from public.commission_release_lines where id = $1", [main.id]))[0].whole
        expect((await copy()).contractValue).toBe(88888.88)
        await setSor(id, { expected_value: 20000 })
        await done(giveBack(id, "2026-04-20"))
        expect((await lineOn(may, id)).hold.contract).toBe(88888.88)
        const whole = await copy()
        await run("update public.commission_release_lines set outside_whole = null where id = $1", [main.id])
        expect((await lineOn(may, id)).hold.contract).toBe(20000)
        await run("update public.commission_release_lines set outside_whole = $2 where id = $1", [main.id, JSON.stringify(whole)])
        // Nothing in the app takes the mark back. If anything does, the copy goes with it.
        await run("update public.commission_release_lines set status = 'removed' where id = $1", [main.id])
        expect(await copy()).toBeNull()
        await expect(run("update public.commission_release_lines set outside_whole = '{}' where id = $1", [main.id])).rejects.toMatchObject({ code: "23514" })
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
            expect(p.split).toMatchObject(first.people[i].split)
            expect(cents(p.split.left)).toBe(cents(p.split.waits) - cents(p.amount))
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
        expect((await conditions("dealOwner", sorId)).warrantyHold).toMatchObject({ state: "not_returned", returnedPercent: 0, returnedOn: null, payments: [], closed: { reason: "The client closed." } })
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
        expect(await outcome("technical", caseId)).toMatchObject({ state: "after_payment", warranty: [{ state: "not_on_release", percent: RATES.operations.moderate }] })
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
        expect(await outcome("technical", caseId)).toMatchObject({ state: "after_payment", warranty: [{ state: "lowered", people: [{ amount: second.cuts[0].amount }] }] })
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

// #2028 -----------------------------------------------------------------------------------------------------------
const holdOf = async (id, key = "finance") => (await conditions(key, id)).warrantyHold
const approveAll = async (releaseId) => {
    await approveLines(releaseId)
    await approveWholeRelease(releaseId, FIRST, SECOND)
    return shown(releaseId)
}
/** The May 2027 release looks at the sales target of its year: a sale in it, on that release. */
const reachTarget = () => readySor({}, "third")
const aside = (lineId, how) => call("checkByTwo", "commission_set_line_aside", { p_line_id: lineId, p_how: how, p_reason: "Paid by check" })
const lineOn = async (releaseId, id) => partOn(await shown(releaseId), id, "warranty")
/** The payments on each live line, as amounts, in the order the lines were made. */
const paidOn = async (id) =>
    (await run(`select l.status, array_agg(c.amount::float8 order by c.amount) as amounts
                  from public.commission_release_lines l join public.commission_releases r on r.id = l.release_id
                  join public.commission_release_line_payments p on p.line_id = l.id join public.commission_release_conditions c on c.id = p.payment_id
                 where l.opportunity_id = $1 group by l.id, r.created_at order by r.created_at`, [id])).map((l) => [l.status, l.amounts])

describe("several payments (#2028)", () => {
    // A third of a centavo each time, a sliver first and last, and someone with two shares.
    it.each([
        [{ expected_value: 100000.01, held: 33333.33, payments: [11111.11, 11111.11, 11111.11] }],
        [{ expected_value: 77777.77, held: 7777.77, payments: [0.01, 7777.75, 0.01] }],
        [{ expected_value: 123456.78, held: 12345.67, payments: [5000, 1.11, 7344.56], twoShares: true }],
    ])("add up to what waited for each person, to the centavo: %o", async ({ held, payments, twoShares, ...given }) => {
        const values = { ...given, ...(twoShares && { project_type: "CP", support_sales_1_id: ids.technical }) }
        await reachTarget()
        const { releaseId, opportunities: [id, whole] } = await paid({ sors: [{ ...values, held }, values] })
        const first = await shown(releaseId)
        const [main, full] = [partOn(first, id, "main"), partOn(first, whole, "main")]
        const lines = []
        // Two before one cut-off are one line; the third goes to the next release.
        await done(giveBack(id, "2026-06-05", payments[0]))
        await done(giveBack(id, "2026-10-31", payments[1]))
        await done(giveBack(id, "2026-11-01", payments[2]))
        for (const release of ["november", "third"]) {
            const shownOne = await approveAll(await draft(release))
            expectAddsUp(shownOne)
            lines.push(partOn(shownOne, id, "warranty"))
        }
        expect(lines[0].hold).toMatchObject({ returned: cents(payments[0] + payments[1]) / 100, returnedOn: "2026-10-31", payments: [{ returnedOn: "2026-06-05", amount: payments[0] }, { returnedOn: "2026-10-31", amount: payments[1] }] })
        expect(lines[1].hold).toMatchObject({ returned: payments[2], before: cents(payments[0] + payments[1]) / 100 })
        expect(lines[1].hold).not.toHaveProperty("payments")
        for (const [i, p] of full.people.entries()) {
            const each = lines.map((l) => l.people[i])
            expect(cents(main.people[i].amount) + total(each, (x) => cents(x.amount)), p.employee.name).toBe(cents(p.amount))
            expect(total(each, (x) => cents(x.amount))).toBe(cents(main.people[i].split.waits))
            expect(each[0].split.left).toBe(each[1].amount)
            expect(each[1].split.before).toBe(each[0].amount)
            expect(each[1].split).not.toHaveProperty("left")
            for (const x of each) expect(x.parts.reduce((sum, part) => sum + part.amount, 0)).toBeCloseTo(x.amount, 6)
        }
        expect(cents(main.commissionPool) + total(lines, (l) => cents(l.commissionPool))).toBe(cents(full.commissionPool))
        const seen = await view("technical", id)
        const { split } = personOn(main, "technical")
        expect(seen.mine.warranty).toMatchObject({ waits: split.waits, comesBack: split.waits, paid: split.waits, settled: true })
        expect(seen.mine.warranty.lines.map((l) => l.amount)).toEqual(lines.map((l) => personOn(l, "technical").amount))
        const row = (await person("technical")).realized.find((r) => r.id === id)
        expect(row.warranty).toMatchObject({ state: "returned", paid: split.waits, lines: seen.mine.warranty.lines })
    })

    it("are each refused above what still waits, before Full Collection, or once the rest is given up", async () => {
        const id = await readySor({ expected_value: 1000, held: 100 })
        await done(giveBack(id, "2026-04-10", 60))
        for (const [what, code, ...args] of [["a centavo too much", "22023", "2026-06-05", 40.01], ["the day before Full Collection", "22023", "2026-04-09", 10]]) expect((await giveBack(id, ...args)).error?.code, what).toBe(code)
        expect(await holdOf(id)).toMatchObject({ state: "partly_returned", returned: 60, waits: 40, returnedPercent: 6, waitsPercent: 4, canRecord: true })
        await done(giveBack(id, null, 0, "The client closed."))
        expect(await holdOf(id)).toMatchObject({ state: "returned", canRecord: false, closed: { amount: 40, percent: 4, reason: "The client closed.", canUndo: true } })
        for (const args of [["2026-06-05", 10], [null, 0, "Again"]]) expect((await giveBack(id, ...args)).error?.code).toBe("23505")
        // Undone with a reason, by Finance, and then a payment is taken again.
        for (const key of ["hr", "dealOwner", "checkByTwo"]) expect((await undo(id, "warranty_closed", key)).error?.code, key).toBe("42501")
        expect((await call("finance", "commission_undo_condition", { p_opportunity_id: id, p_condition: "warranty_closed", p_reason: " " })).error?.code).toBe("22023")
        await done(undo(id, "warranty_closed"))
        await done(giveBack(id, "2026-06-05"))
        expect(await holdOf(id)).toMatchObject({ state: "returned", returned: 100, history: [{ closed: true, rest: 40, note: "The client closed.", reason: "Wrong day" }] })
        expect(await holdOf(id)).not.toHaveProperty("closed")
    })

    it("recorded by two people at once never come to more than what was kept back", async () => {
        const { sorId } = await paid({ sors: [{ held: 100 }] })
        const november = await draft("november")
        const results = await Promise.all(["finance", "superAdmin", "finance", "superAdmin"].map((key) => giveBack(sorId, "2026-06-05", 60, null, key)))
        expect(results.filter((r) => !r.error)).toHaveLength(1)
        expect(await paidOn(sorId)).toEqual([["in_release", [60]]])
        const both = await Promise.all(["finance", "superAdmin"].map((key, i) => giveBack(sorId, "2026-06-05", 15 + i, null, key)))
        expect(both.filter((r) => !r.error)).toHaveLength(2)
        expect(await paidOn(sorId)).toEqual([["in_release", [15, 16, 60]]])
        expect((await linesOf(november)).length).toBe(1)
    })

    it("are taken once when the same day and amount is recorded again, also by two people at once", async () => {
        const { sorId } = await paid({ sors: [{ held: 100 }] })
        const both = await Promise.all(["finance", "superAdmin"].map((key) => giveBack(sorId, "2026-06-05", 20, null, key)))
        expect(both.map((r) => r.error?.code ?? null).sort()).toEqual(["23505", null])
        for (const amount of [20, 20.004]) {
            const { error } = await giveBack(sorId, "2026-06-05", amount)
            expect(error?.code).toBe("23505")
            expect(error.message).toContain("already recorded")
            expect(error.message).toContain("one payment with the total")
        }
        // Another day or another amount is another payment, and one that was undone may be recorded again.
        await done(giveBack(sorId, "2026-06-06", 20))
        await done(giveBack(sorId, "2026-06-05", 20.01))
        const [first] = (await holdOf(sorId)).payments
        await done(undoPayment(sorId, first.id))
        await done(giveBack(sorId, "2026-06-05", first.amount))
        // Also when it is more than what still waits: that is not what is wrong.
        await done(giveBack(sorId, "2026-06-07", 30))
        expect((await giveBack(sorId, "2026-06-07", 30)).error?.message).toContain("already recorded")
        expect(await holdOf(sorId)).toMatchObject({ returned: 90.01, waits: 9.99 })
    })

    it("undone after the rest was given up undo that too, with the same reason, so that they can be recorded again", async () => {
        const { sorId } = await paid({ sors: [{ held: 100 }] })
        await done(giveBack(sorId, "2026-06-05", 60))
        await done(giveBack(sorId, null, 0, "The client closed."))
        const [payment] = (await holdOf(sorId)).payments
        await done(undoPayment(sorId, payment.id, "It was 70"))
        const hold = await holdOf(sorId)
        expect(hold).toMatchObject({ state: "waiting", waits: 100, canRecord: true, payments: [] })
        expect(hold).not.toHaveProperty("closed")
        expect(hold.history).toHaveLength(2)
        expect(hold.history.find((h) => h.closed)).toMatchObject({ rest: 40, note: "The client closed.", reason: "It was 70", undoneBy: { id: ids.finance } })
        expect(hold.history.find((h) => !h.closed)).toMatchObject({ returned: 60, reason: "It was 70" })
        await done(giveBack(sorId, "2026-06-05", 70))
        await done(giveBack(sorId, null, 0, "The client closed."))
        // Only the closing: the payment stays.
        await done(undo(sorId, "warranty_closed"))
        expect(await holdOf(sorId)).toMatchObject({ state: "partly_returned", returned: 70, waits: 30 })
    })

    it("undone while the last approval is given are either paid or undone, never both", async () => {
        const { sorId } = await paid({ sors: [{ held: 10000 }] })
        await done(giveBack(sorId, "2026-06-05", 4000))
        const november = await draft("november")
        await approveLines(november)
        await done(finalYes(FIRST, november))
        const [payment] = (await holdOf(sorId)).payments
        const [undone] = await Promise.all([undoPayment(sorId, payment.id), finalYes(SECOND, november)])
        const [{ status }] = await run("select status from public.commission_releases where id = $1", [november])
        if (undone.error) {
            expect([undone.error.code, status]).toEqual(["AP409", "approved"])
            expect(await paidOn(sorId)).toEqual([["in_release", [4000]]])
        } else {
            expect(await paidOn(sorId)).toEqual([])
            expect(await linesOf(november)).toEqual([])
        }
    })

    it("recorded late, with a day before an approved release's cut-off, join the next one and move nothing that was paid", async () => {
        const { sorId } = await paid({ sors: [{ held: 9999.99 }] })
        await reachTarget()
        await done(giveBack(sorId, "2026-09-01", 3333.34))
        const november = await draft("november")
        const before = partOn(await approveAll(november), sorId, "warranty")
        // An older day than the payment that was already paid.
        await done(giveBack(sorId, "2026-05-02", 3333.32))
        expect(await paidOn(sorId)).toEqual([["in_release", [3333.34]]])
        const { payments, schedule } = await holdOf(sorId)
        expect(payments.map((p) => [p.returnedOn, p.canUndo, p.schedule.onRelease])).toEqual([["2026-05-02", true, false], ["2026-09-01", false, true]])
        expect(payments[0].schedule.waiting).toContain("release_closed")
        expect(schedule).toEqual(payments[0].schedule)
        await done(giveBack(sorId, "2026-11-20"))
        const third = partOn(await approveAll(await draft("third")), sorId, "warranty")
        expect(await lineOn(november, sorId)).toEqual(before)
        for (const [i, p] of third.people.entries()) expect(cents(p.amount) + cents(before.people[i].amount)).toBe(cents(p.split.waits))
    })

    it("clear the approval of the line they join or leave, and only the undone one goes", async () => {
        const { sorId } = await paid({ sors: [{ held: 10000 }] })
        const november = await draft("november")
        await done(giveBack(sorId, "2026-06-05", 4000))
        const alone = await lineOn(november, sorId)
        await approveLine(alone.id)
        // A centavo is enough, though it may change nobody's amount.
        await done(giveBack(sorId, "2026-06-06", 0.01))
        expect(await lineOn(november, sorId)).toMatchObject({ id: alone.id, approved: null, hold: { returned: 4000.01 } })
        await approveLine(alone.id)
        const { payments } = await holdOf(sorId)
        expect((await undo(sorId, "warranty_return")).error?.code).toBe("22023")
        await done(undoPayment(sorId, payments[1].id))
        expect((await undoPayment(sorId, payments[1].id)).error?.code).toBe("P0002")
        const left = await lineOn(november, sorId)
        expect(left).toMatchObject({ id: alone.id, approved: null, hold: { returned: 4000 } })
        expect(left.people).toEqual(alone.people)
        expect(left.history.map((h) => [h.action, h.reason])).toEqual([
            ["joined", null], ["approved", null], ["payment_joined", null], ["approval_cleared", "Another payment of the part kept back joined this line."],
            ["approved", null], ["payment_left", "Wrong day"], ["approval_cleared", "Wrong day"]])
        for (const action of ["payment_joined", "payment_left"]) expect(left.history.find((h) => h.action === action), action).toMatchObject({ by: { id: ids.finance }, detail: { returnedOn: "2026-06-06", amount: 0.01 } })
        // A release, and so its history, is for the full view only.
        for (const key of ["dealOwner", "hr", "technical"]) expect((await call(key, "commission_release", { p_release_id: november })).error?.code, key).toBe("42501")
        // The cut-off can take one of two away as well.
        await done(giveBack(sorId, "2026-10-31", 1000))
        await done(giveBack(sorId, "2026-10-30", 500))
        await approveLine(alone.id)
        await done(call("superAdmin", "commission_set_release_cutoff", { p_release_id: november, p_cutoff: "2026-11-01" }))
        expect((await lineOn(november, sorId)).approved).not.toBeNull()
        await done(call("superAdmin", "commission_set_release_cutoff", { p_release_id: november, p_cutoff: "2026-10-30" }))
        const moved = await lineOn(november, sorId)
        expect(moved).toMatchObject({ approved: null, hold: { returned: 4500 } })
        expect(moved.history.findLast((h) => h.action === "payment_left")).toMatchObject({ detail: { returnedOn: "2026-10-31", amount: 1000 }, reason: "The cut-off changed from Nov 1, 2026 to Oct 30, 2026." })
        // A payment on an approved line cannot be undone; a later one still can.
        await approveAll(november)
        const now = (await holdOf(sorId)).payments
        expect(now.map((p) => [p.amount, p.canUndo])).toEqual([[4000, false], [500, false], [1000, true]])
        expect((await undoPayment(sorId, now[0].id)).error?.code).toBe("AP409")
        await done(undoPayment(sorId, now[2].id))
        expect(await holdOf(sorId)).toMatchObject({ returned: 4500, waits: 5500 })
    })

    it("wait for the next release when their line is held back, with the one that comes after", async () => {
        const { sorId } = await paid({ sors: [{ held: 10000 }] })
        await reachTarget()
        const november = await draft("november")
        await done(giveBack(sorId, "2026-06-05", 4000))
        const line = await lineOn(november, sorId)
        await adjust(line.id, "technical", 50)
        await done(aside(line.id, "held_back"))
        await done(giveBack(sorId, "2026-06-06", 1000))
        expect(await paidOn(sorId)).toEqual([])
        expect((await holdOf(sorId)).payments.map((p) => p.schedule.waiting)).toEqual([["held_back"], ["held_back"]])
        await approveWholeRelease(november, FIRST, SECOND)
        const third = await draft("third")
        expect(await paidOn(sorId)).toEqual([["in_release", [1000, 4000]]])
        expect(personOn(await lineOn(third, sorId), "technical").cuts).toMatchObject([{ percent: 50 }])
        await approveAll(third)
        // The adjustment was for those payments: the next one does not take it along.
        await done(giveBack(sorId, "2026-06-07"))
        const catchUp = await done(call("superAdmin", "commission_create_release", { p_kind: "catch_up" }))
        expect(personOn(await lineOn(catchUp, sorId), "technical").cuts).toEqual([])
    })

    it("are never paid again once marked paid outside, whatever is undone or recorded after", async () => {
        const { sorId } = await paid({ sors: [{ expected_value: 100000, held: 10000 }] })
        const november = await draft("november")
        await done(giveBack(sorId, "2026-06-05", 4000))
        const outside = await lineOn(november, sorId)
        await done(aside(outside.id, "paid_outside"))
        await done(giveBack(sorId, "2026-06-06", 1000))
        const { payments } = await holdOf(sorId)
        expect(payments.map((p) => [p.canUndo, p.schedule.paidOutside, p.schedule.waiting])).toEqual([[false, true, []], [true, false, ["paid_outside"]]])
        expect((await undoPayment(sorId, payments[0].id)).error?.code).toBe("AP409")
        await approveWholeRelease(november, FIRST, SECOND)
        const third = await draft("third")
        const line = await lineOn(third, sorId)
        expect(await paidOn(sorId)).toEqual([["paid_outside", [4000]], ["in_release", [1000]]])
        expect(line.hold).toMatchObject({ before: 4000, returned: 1000 })
        const { mine } = await view("technical", sorId)
        const p = personOn(line, "technical")
        expect(p.split.before).toBe(personOn(outside, "technical").amount)
        expect(mine.warranty).toMatchObject({ settled: false, paid: p.split.waits, lines: [{ paidOutside: true, amount: p.split.before }, { settled: false, amount: p.amount }] })
    })

    it("go with Full Collection when it is undone, but for the one paid outside", async () => {
        const id = await readySor({ expected_value: 100000, held: 10000 })
        await done(giveBack(id, "2026-04-20", 4000))
        const may = await draft("may")
        await done(aside((await lineOn(may, id)).id, "paid_outside"))
        await done(giveBack(id, "2026-04-15", 1000))
        await done(giveBack(id, null, 0, "The client closed."))
        await done(undo(id, "full_collection"))
        expect((await conditions("finance", id)).warrantyHistory.map((h) => h.closed ?? h.returned).sort()).toEqual([1000, true])
        const again = (day) => call("finance", "commission_tick_condition", { p_opportunity_id: id, p_condition: "full_collection", p_collected_on: day, p_held_back: 10000 })
        expect((await again("2026-04-21")).error?.code).toBe("22023")
        await done(again("2026-04-20"))
        expect(await holdOf(id)).toMatchObject({ state: "partly_returned", returned: 4000, waits: 6000 })
        await done(giveBack(id, "2026-04-20"))
        expect(await paidOn(id)).toEqual([["paid_outside", [4000]]])
        await approveAll(may)
        await draft("november")
        expect(await paidOn(id)).toEqual([["paid_outside", [4000]], ["in_release", [6000]]])
    })

    it("are all cut from one whole when the contract value changes between their releases", async () => {
        const { releaseId, sorId } = await paid({ sors: [{ expected_value: 88888.88, held: 8888.88 }] })
        const main = partOn(await shown(releaseId), sorId, "main")
        await done(giveBack(sorId, "2026-06-05", 1234.56))
        const one = partOn(await approveAll(await draft("november")), sorId, "warranty")
        await run("update public.sales_opportunities set expected_value = 20000 where id = $1", [sorId])
        await done(giveBack(sorId, "2026-06-06"))
        const two = await lineOn(await draft("third"), sorId)
        expect(two.hold.contract).toBe(88888.88)
        for (const [i, p] of main.people.entries()) expect(cents(one.people[i].amount) + cents(two.people[i].amount)).toBe(cents(p.split.waits))
    })

    it("can be on one release with the first part, and read who is Regular and the cuts for each release", async () => {
        const id = await readySor({ held: 10000 })
        await done(giveBack(id, "2026-04-20", 4000))
        const may = await draft("may")
        expect((await shown(may)).lines.map((l) => l.part)).toEqual(["main", "warranty"])
        await approveLines(may)
        await notRegular("technical", () => approveWholeRelease(may, FIRST, SECOND))
        const first = await lineOn(may, id)
        expect(personOn(first, "technical").releaseAmount).toBe(0)
        await done(giveBack(id, "2026-06-05"))
        const second = partOn(await approveAll(await draft("november")), id, "warranty")
        expect(personOn(second, "technical").releaseAmount).toBe(personOn(second, "technical").amount)
        const { warranty } = (await view("technical", id)).mine
        expect(warranty.lines.map((l) => l.paid)).toEqual([0, personOn(second, "technical").amount])
        expect(warranty.paid).toBe(personOn(second, "technical").amount)
        expect(warranty.cuts.map((c) => c.key)).toEqual(["not_regular"])
    })

    it("show what was paid, what comes next and what the client still has, and no pesos of the contract", async () => {
        const { sorId } = await paid({ sors: [{ expected_value: 100000, held: 10000 }] })
        await reachTarget()
        await done(giveBack(sorId, "2026-06-05", 4000))
        await approveAll(await draft("november"))
        await done(giveBack(sorId, "2026-06-06", 2500))
        const { mine, conditions: read } = await view("technical", sorId)
        const { lines: [one], pending, waits, comesBack, settled } = mine.warranty
        expect(one).toMatchObject({ settled: true, paidOutside: false, release: { kind: "november", year: 2026, status: "approved" } })
        expect({ settled, comesBack }).toEqual({ settled: false, comesBack: waits })
        expect(Math.abs(cents(one.amount) - cents(waits) * 0.4)).toBeLessThanOrEqual(1)
        expect(Math.abs(cents(pending) - cents(waits) * 0.25)).toBeLessThanOrEqual(1)
        expect(read.warrantyHold).toMatchObject({ state: "partly_returned", returnedPercent: 6.5, waitsPercent: 3.5 })
        for (const key of ["technical", "ordinary", "dealOwner"]) expect(JSON.stringify(await view(key, sorId)), key).not.toMatch(/:(100000|10000|4000|2500|3500|6500)\b/)
        const row = (await person("technical")).realized.find((r) => r.id === sorId)
        expect(row.warranty).toMatchObject({ state: "partly_returned", pending, lines: [one] })
        expect(JSON.stringify(row)).not.toMatch(/"held"|:(100000|10000|4000|2500|3500|6500)\b/)
        // Given up: nothing of it is paid, and it is finished once what came back is.
        await done(giveBack(sorId, null, 0, "The client closed."))
        const third = await approveAll(await draft("third"))
        const last = personOn(partOn(third, sorId, "warranty"), "technical")
        const { warranty } = (await view("technical", sorId)).mine
        expect([warranty.settled, cents(warranty.comesBack), cents(warranty.paid)]).toEqual([true, cents(one.amount) + cents(last.amount), cents(one.amount) + cents(last.amount)])
        expect(await holdOf(sorId)).toMatchObject({ state: "returned", schedule: { onRelease: true, release: { kind: "may", year: 2027 } } })
    })

    it("lose a Negligence Case once each: a charge on the paid ones, a cut on the ones to come", async () => {
        const { sorId } = await paid({ sors: [{ held: 40000 }] })
        await reachTarget()
        await done(giveBack(sorId, "2026-06-05", 10000))
        const november = await draft("november")
        await approveAll(november)
        const caseId = await decided(sorId, { level: "moderate" })
        await done(giveBack(sorId, "2026-06-06", 10000))
        expect((await outcome("technical", caseId)).warranty.map((w) => w.state)).toEqual(["after_payment", "not_on_release"])
        const third = await approveAll(await draft("third"))
        expect(third.charges.map((c) => c.paidOn.kind).sort()).toEqual(["may", "november"])
        const paidThere = personOn(await lineOn(november, sorId), "technical").releaseAmount
        expect(Math.abs(cents(third.charges.find((c) => c.paidOn.kind === "november").amount) - cents(paidThere) * 0.125)).toBeLessThanOrEqual(1)
        expect(personOn(partOn(third, sorId, "warranty"), "technical").cuts.map((c) => [c.key, c.percent])).toEqual([["negligence", 12.5]])
        expect((await outcome("technical", caseId)).warranty.map((w) => w.state)).toEqual(["after_payment", "lowered", "not_on_release"])
        expectAddsUp(third)
        expect(await run("select count(*)::int as n from public.commission_negligence_charges where case_id = $1", [caseId])).toEqual([{ n: 2 }])
    })
})

describe("whoever may undo a Release Condition (#2028)", () => {
    const undoable = async (key, id) => (await conditions(key, id)).conditions.filter((c) => c.canUndo).map((c) => c.key)

    it("is told so only while the database would let them", async () => {
        const id = await readySor({ held: 10000 })
        expect(await undoable("finance", id)).toEqual(["full_collection", "finance_validation"])
        expect(await undoable("hr", id)).toEqual(["hr_clearance"])
        expect(await undoable("superAdmin", id)).toEqual(TICKS)
        expect(await undoable("dealOwner", id)).toEqual([])
        const may = await draft("may")
        await approveLines(may)
        expect(await undoable("finance", id)).toEqual(["full_collection", "finance_validation"])
        await approveWholeRelease(may, FIRST, SECOND)
        for (const key of ["finance", "hr", "superAdmin"]) expect(await undoable(key, id), key).toEqual([])
        for (const condition of TICKS) expect((await undo(id, condition, "superAdmin")).error?.code, condition).toBe("AP409")
    })
})

describe("the migration of #2028", () => {
    const MIGRATION = readFileSync("supabase/migrations/20270204130000_2028_commission_warranty_payments.sql", "utf8")

    it("carries a return of the old form over, and runs again without changing anything", async () => {
        const one = { expected_value: 100000, held: 10000 }
        const { releaseId, opportunities: [part, none, outside] } = await paid({ sors: [one, one, one] })
        await done(giveBack(outside, "2026-06-05"))
        await done(giveBack(part, "2026-06-05", 2500, "Two broken crates."))
        const november = await draft("november")
        await done(aside((await lineOn(november, outside)).id, "paid_outside"))
        await approveAll(november)
        await done(giveBack(none, null, 0, "The client closed."))
        const state = async (db) => ({
            records: (await db.query("select opportunity_id, condition, amount::float8, percent::float8, note, collected_on::text, undone_at from public.commission_release_conditions where condition like 'warranty%' order by opportunity_id, condition")).rows,
            links: (await db.query("select payment_id, line_id from public.commission_release_line_payments order by payment_id")).rows,
        })
        const db = await sql().connect()
        try {
            await db.query("begin")
            await db.query("set constraints all immediate")
            const before = await state(db)
            expect(before.records).toHaveLength(4)
            // As #1912 kept them: one record for each, with its reason, and no link.
            await db.query("alter table public.commission_release_conditions disable trigger commission_release_conditions_locked")
            for (const name of ["amount", "closed", "note"]) await db.query(`alter table public.commission_release_conditions drop constraint commission_release_conditions_${name}_check`)
            await db.query("alter table public.commission_release_conditions drop constraint commission_release_conditions_check")
            await db.query("update public.commission_release_conditions set note = 'Two broken crates.' where opportunity_id = $1 and condition = 'warranty_return'", [part])
            await db.query("delete from public.commission_release_conditions where opportunity_id = $1 and condition = 'warranty_closed'", [part])
            await db.query("update public.commission_release_conditions set condition = 'warranty_return', amount = 0, percent = 0 where opportunity_id = $1 and condition = 'warranty_closed'", [none])
            await db.query("drop trigger commission_release_line_payments_locked on public.commission_release_line_payments")
            await db.query("delete from public.commission_release_line_payments")
            // Paid outside, and its return undone since: nothing says which payment that was, so it stops and changes nothing.
            const undone = "undone_at = now(), undone_by = ticked_by, undo_reason = 'x'"
            for (const what of [`set ${undone}`, "set amount = 0, percent = 0"]) {
                await db.query("savepoint old_form")
                await db.query(`update public.commission_release_conditions ${what} where opportunity_id = $1 and condition = 'warranty_return'`, [outside])
                await expect(db.query(MIGRATION), what).rejects.toThrow(/1 warranty line\(s\) marked paid outside the app have no recorded payment/)
                await db.query("rollback to savepoint old_form")
            }
            for (const time of ["once", "twice"]) {
                await db.query(MIGRATION)
                expect(await state(db), time).toEqual(before)
            }
        } finally {
            await db.query("rollback")
            db.release()
        }
        expect(releaseId).not.toBe(november)
    })
})
