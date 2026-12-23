/**
 * The yearly sales target and the Sales Target Deduction (#1911, spec #1898).
 * 20270130220000_1911_commission_sales_target.sql
 *
 * The target year is 1 April 2026 to 31 March 2027, with the day cuts start moved to its first day, so its May 2027
 * release is the first one with the deduction. The day is set by replacing _commission_kpi_today(). Every amount and
 * percentage is made up. dealOwner owns every SOR (80% of Sales) and head is its Sales Director (20%). In Operations,
 * technical is the Rigger (70%) and outsider the Lead (30%). ipasSigner is the first Final Approver, warehouse the
 * second, checkByTwo is on the Commission Management list.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { makeSor } from "./support/rows.js"
import { approveWholeRelease, clearFinalApproval, finalYes, ok, setFinalApprovers, useCommissionSetup } from "./support/commission.js"
import { purgeEngine } from "./support/approvalContract.js"
import { bandsFromRows } from "../../components/sor/commission/bandRows.js"
import { DEDUCTION_TABLE } from "../../components/sor/commission/salesTargetView.js"

const svc = () => serviceClient()
const YEAR = "2026-04-01"
const NAME = "Apr 2026 to Mar 2027"
const TICKS = ["full_collection", "finance_validation", "project_completion", "hr_clearance"]
const POINTS = [1, 2, 3, 4, 5].map((grade) => ({ grade, points: grade * 10 }))
const KPI = [{ from: 1, to: 100, keep: 100 }, { from: 0, to: 0, keep: null }]
const band = (from, to, take) => ({ from, to, take })
const BANDS = [band(90, 99, 5), band(60, 89, 20), band(0, 59, 50)]
const [FIRST, SECOND] = ["ipasSigner", "warehouse"]
const CYCLES = ["2026-04-01", "2026-10-01"]

let restore
let realToday
let realCycles
let realStart
const departments = {}
const positions = {}
const made = []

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
const setTarget = (target, { year = YEAR, key = "superAdmin" } = {}) => call(key, "commission_set_sales_target", { p_year: year, p_target: target })
const setBands = (bands, key = "superAdmin") => call(key, "commission_set_sales_target_bands", { p_bands: bands })
const target = async (key) => done(call(key, "commission_sales_target"))
const resultOf = async (year = YEAR) => (await run("select public._commission_sales_result($1) as r", [year]))[0].r

/** A sale: 125,000 on a day in the target year, unless the values say otherwise. */
async function sale(values = {}) {
    const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, salesDirectorId: ids.head })
    made.push(id)
    await ok(svc().from("sales_opportunities").update({ project_type: "SSP", contract_date: "2026-11-11", ...values }).eq("id", id), "sor")
    return id
}
async function readySor(values = {}, collectedOn = "2026-12-05") {
    const id = await sale(values)
    for (const condition of TICKS) {
        await done(call("superAdmin", "commission_tick_condition", { p_opportunity_id: id, p_condition: condition, p_collected_on: condition === "full_collection" ? "2026-12-05" : null }))
    }
    await run("update public.commission_release_conditions set collected_on = $2 where opportunity_id = $1 and condition = 'full_collection'", [id, collectedOn])
    return id
}
const newRelease = (kind = "may", year = 2027) => done(call("superAdmin", "commission_create_release", { p_kind: kind, p_year: year }))
const linesOf = (releaseId) => ok(svc().from("commission_release_lines").select("id, opportunity_id").eq("release_id", releaseId).eq("status", "in_release"), "lines")
const approveLine = (lineId) => done(call("checkByTwo", "approval_answer", { p_type: "commission_line", p_record: lineId, p_step: "approve", p_answer: "approved" }))
/** A Draft with its lines approved. Its SORs are worth 125,000 each. */
async function ready({ sors = [{}], kind, year, adjust = {} } = {}) {
    const opportunities = []
    for (const values of sors) opportunities.push(await readySor(values))
    const releaseId = await newRelease(kind, year)
    for (const { id } of await linesOf(releaseId)) {
        for (const [person, percent] of Object.entries(adjust)) {
            await done(call("checkByTwo", "commission_set_adjustment", { p_line_id: id, p_employee_id: ids[person], p_percent: percent, p_reason: "Lost the papers" }))
        }
        await approveLine(id)
    }
    return { releaseId, sorId: opportunities[0], opportunities }
}
const shown = (releaseId, key = "finance") => done(call(key, "commission_release", { p_release_id: releaseId }))
const personOn = (line, key) => line.people.find((p) => p.employee.id === ids[key])
const view = (key, id) => done(call(key, "commission_sor_view", { p_opportunity_id: id }))
const refusal = async (releaseId, key = FIRST) => (await finalYes(key, releaseId)).error
const cents = (n) => Math.round(n * 100)
const takes = async (releaseId, key = "dealOwner") => (await shown(releaseId)).lines.map((l) => personOn(l, key).cuts.find((c) => c.key === "sales_target")?.percent ?? null)

const clear = async () => {
    await run("delete from public.commission_releases")
    await run("delete from public.commission_release_conditions")
    for (const table of ["commission_sales_targets", "commission_sales_target_bands", "commission_change_log"]) await run(`delete from public.${table}`)
    await run("delete from public.notifications where type like 'KPI_SCORE%' or type like 'COMMISSION%'")
    if (made.length) await svc().from("sales_opportunities").delete().in("id", made.splice(0))
}

beforeAll(async () => {
    await ensureCastLoaded()
    restore = await useCommissionSetup()
    realToday = (await run("select pg_get_functiondef('public._commission_kpi_today'::regproc) as f"))[0].f
    realCycles = await run("select cycle_start::text, told_at from public.commission_kpi_cycles")
    realStart = (await run("select starts_on::text as d from public.commission_cut_start"))[0].d
    await run("delete from public.commission_position_holders")
    for (const d of await ok(svc().from("commission_departments").select("id, key"), "departments")) departments[d.key] = d.id
    for (const [name, percent, holder] of [["Rigger", 70, "technical"], ["Operations Lead", 30, "outsider"]]) {
        positions[name] = (await ok(svc().from("commission_positions").insert({ department_id: departments.operations, name, allocation_percent: percent }).select("id").single(), name)).id
        await ok(svc().from("commission_position_holders").insert({ position_id: positions[name], employee_id: ids[holder] }), "holder")
    }
    await ok(svc().from("ipas_signer_lists").insert({ list_key: "commission_management", employee_id: ids.checkByTwo }), "management")
    await run("update public.employees set employment_status = 'Regular' where id = any($1) and not is_deleted", [Object.values(ids)])
    // Everyone has a KPI Score that lowers nothing, so the only cut is the one this file is about.
    await done(call("superAdmin", "commission_set_grade_points", { p_points: POINTS }))
    await done(call("superAdmin", "commission_set_kpi_bands", { p_bands: KPI }))
    await setFinalApprovers(FIRST, SECOND)
    await today("2027-04-20")
    for (const cycle of CYCLES) {
        await run("insert into public.commission_kpi_cycles (cycle_start) values ($1) on conflict do nothing", [cycle])
        for (const person of ["dealOwner", "head", "technical", "outsider"]) {
            await done(call(FIRST, "commission_set_kpi_score", { p_employee_id: ids[person], p_cycle: cycle, p_score: 80, p_reason: "Made-up reason" }))
        }
    }
})
beforeEach(async () => {
    await clear()
    await setFinalApprovers(FIRST, SECOND)
    await today("2027-04-20")
    await startOn(YEAR)
    await done(setBands(BANDS))
    await run("delete from public.commission_change_log")
})
afterAll(async () => {
    await clear()
    await run(realToday)
    await startOn(realStart)
    for (const table of ["commission_kpi_reviews", "commission_kpi_events", "commission_kpi_records", "commission_kpi_bands", "commission_kpi_cycles", "commission_grade_points", "commission_position_holders"]) {
        await run(`delete from public.${table}`)
    }
    for (const c of realCycles) await run("insert into public.commission_kpi_cycles (cycle_start, told_at) values ($1, $2)", [c.cycle_start, c.told_at])
    await svc().from("ipas_signer_lists").delete().eq("list_key", "commission_management")
    await restore()
    await run("delete from public.commission_change_log")
    await purgeEngine("commission_line")
    await clearFinalApproval()
})

describe("typing the target", () => {
    it("is for a Super Admin only, keeps who changed it, and is read by the full view only", async () => {
        for (const key of ["finance", FIRST, "checkByTwo", "hr", "dealOwner", "head", "ordinary", "deleted"]) expect((await setTarget(500000, { key })).error?.code, key).toBe("42501")
        await done(setTarget(500000))
        await done(setTarget(500000))
        await done(setTarget(612345.67))
        expect(await run("select subject, label, old_value, new_value, actor_id from public.commission_change_log order by created_at")).toEqual([
            { subject: "sales_target", label: `Sales target ${NAME}`, old_value: [], new_value: [{ target: 500000 }], actor_id: ids.superAdmin },
            { subject: "sales_target", label: `Sales target ${NAME}`, old_value: [{ target: 500000 }], new_value: [{ target: 612345.67 }], actor_id: ids.superAdmin },
        ])
        for (const key of ["superAdmin", "dealOwner", "ordinary"]) {
            const client = await clientFor(key)
            expect((await client.from("commission_sales_targets").select("*")).error?.code, key).toBe("42501")
            expect((await client.from("commission_sales_targets").insert({ year_start: "2027-04-01", target: 1 })).error?.code, key).toBe("42501")
        }
        // The history has the amounts, so it stays with the full view.
        expect((await (await clientFor("dealOwner")).from("commission_change_log").select("*")).data).toEqual([])
    })

    it.each([
        ["no year", { p_year: null, p_target: 1 }, "starts on 1 April"], ["another day of the year", { p_year: "2026-04-02", p_target: 1 }, "starts on 1 April"],
        ["the last day of a year", { p_year: "2027-03-31", p_target: 1 }, "starts on 1 April"], ["a day without end", { p_year: "infinity", p_target: 1 }, "starts on 1 April"],
        ["no amount", { p_year: YEAR, p_target: null }, "above 0"], ["zero", { p_year: YEAR, p_target: 0 }, "above 0"], ["less than zero", { p_year: YEAR, p_target: -5 }, "above 0"],
        ["parts of a centavo", { p_year: YEAR, p_target: 1.005 }, "above 0"], ["no number", { p_year: YEAR, p_target: "NaN" }, "above 0"], ["an amount without end", { p_year: YEAR, p_target: "Infinity" }, "above 0"],
        ["a year before cuts start", { p_year: "2025-04-01", p_target: 5 }, "Cuts start on Apr 1, 2026"],
    ])("refuses %s", async (_what, args, says) => {
        expect((await call("superAdmin", "commission_set_sales_target", args)).error).toMatchObject({ code: "22023", message: expect.stringContaining(says) })
        expect(await run("select 1 from public.commission_sales_targets")).toEqual([])
    })
})

describe("typing the deduction table", () => {
    it.each([
        ["a gap of one", [band(61, 99, 5), band(0, 59, 10)], "no row holds 60"],
        ["a wider gap", [band(66, 99, 5), band(0, 59, 10)], "no row holds 60 to 65"],
        ["an overlap", [band(59, 99, 5), band(0, 59, 10)], "both hold 59"],
        ["nothing for 0", [band(1, 99, 5)], "no row holds 0"],
        ["nothing for 99", [band(0, 98, 5)], "no row holds 99"],
        ["nothing above 89", [band(0, 89, 5)], "no row holds 90 to 99"],
        ["a deduction at the target", [band(0, 100, 5)], "From 100% on nothing is taken off"],
        ["a deduction above the target", [band(0, 99, 5), band(110, 120, 1)], "From 100% on nothing is taken off"],
        ["a percent that is not whole", [band(59.5, 99, 5), band(0, 59, 10)], "whole percents"],
        ["a row the wrong way round", [band(99, 60, 5), band(0, 59, 10)], "wrong way"],
        ["no deduction on a row", [{ from: 0, to: 99, take: null }], "Each row needs"],
        ["more than all of it", [band(0, 99, 100.5)], "Type what is taken off"],
        ["less than nothing", [band(0, 99, -1)], "Type what is taken off"],
        ["three decimals", [band(0, 99, 1.005)], "Type what is taken off"],
        ["no rows", [], "at least one row"],
        ["nothing", null, "at least one row"],
    ])("refuses %s, and keeps the old one", async (_what, bands, says) => {
        expect((await setBands(bands)).error).toMatchObject({ code: "22023", message: expect.stringContaining(says) })
        expect((await resultOf()).table).toEqual(BANDS)
    })

    it("is for a Super Admin only, read by everyone, and keeps who changed it", async () => {
        for (const key of ["finance", FIRST, "checkByTwo", "hr", "dealOwner", "ordinary", "deleted"]) expect((await setBands(BANDS, key)).error?.code, key).toBe("42501")
        expect((await (await clientFor("ordinary")).from("commission_sales_target_bands").select("from_percent")).data).toHaveLength(3)
        expect((await (await clientFor("superAdmin")).from("commission_sales_target_bands").delete().eq("from_percent", 0)).error?.code).toBe("42501")
        await done(setBands([band(0, 99, 12.5)]))
        await done(setBands([band(0, 99, 12.5)]))
        expect(await run("select subject, old_value, new_value, actor_id from public.commission_change_log")).toEqual([
            { subject: "sales_target_bands", old_value: BANDS, new_value: [band(0, 99, 12.5)], actor_id: ids.superAdmin },
        ])
    })

    it("takes what the form on the Formula tab sends, which leaves no gap", async () => {
        for (const rows of [[{ from: "0", value: "9" }], [{ from: "99", value: "0" }, { from: "0", value: "62.5" }], [{ from: "80", value: "3" }, { from: "7", value: "4" }, { from: "0", value: "100" }]]) {
            const { bands } = bandsFromRows(rows, DEDUCTION_TABLE)
            await done(setBands(bands))
            expect((await resultOf()).table).toEqual(bands)
        }
    })
})

describe("what counts toward the target", () => {
    it("is the contract value of every sale with a Contract Date from 1 April to 31 March, a day on each side", async () => {
        await done(setTarget(1000))
        await sale({ contract_date: "2026-03-31", expected_value: 1 })
        await sale({ contract_date: "2026-04-01", expected_value: 20 })
        await sale({ contract_date: "2027-03-31", expected_value: 300 })
        await sale({ contract_date: "2027-04-01", expected_value: 4000 })
        await sale({ contract_date: null, expected_value: 50000 })
        expect(await resultOf()).toMatchObject({ sold: 320, result: 32, year: NAME })
        expect(await resultOf("2025-04-01")).toMatchObject({ sold: 1, result: null, target: null, take: null })
        expect(await resultOf("2027-04-01")).toMatchObject({ sold: 4000 })
    })

    it("leaves out lost, deleted, practice and Retail sales, and counts one from an online store lead", async () => {
        await done(setTarget(1000))
        await sale({ expected_value: 100, lead_source: "Website" })
        const ways = [{ status: "CLOSED_LOST", sales_reference: "S01911" }, { is_deleted: true }, { is_scratch: true }, { is_retail: true, lead_source: "Website" }]
        for (const values of ways) await sale({ expected_value: 7, ...values })
        expect((await run("select count(*)::int as n from public.sales_opportunities where id = any($1) and (status = 'CLOSED_LOST' or is_deleted or is_scratch or is_retail)", [made]))[0].n).toBe(ways.length)
        expect((await resultOf()).sold).toBe(100)
    })

    it("turns to the next year on 1 April", async () => {
        await sale()
        for (const [day, years] of [["2027-03-31", [YEAR]], ["2027-04-01", ["2027-04-01", YEAR]], ["2028-03-31", ["2027-04-01", YEAR]], ["2028-04-01", ["2028-04-01", "2027-04-01"]]]) {
            await today(day)
            expect((await target("finance")).years.map((y) => y.yearStart), day).toEqual(years)
        }
    })
})

describe("the result and the table", () => {
    it.each([
        [0, 0, 50], [59.99, 59, 50], [60, 60, 20], [89.99, 89, 20], [90, 90, 5], [99, 99, 5], [99.99, 99, 5], [100, 100, 0], [100.01, 100, 0], [250, 250, 0],
    ])("%d of 100 is %d percent and takes off %d", async (sold, result, take) => {
        await done(setTarget(100))
        await sale({ expected_value: sold })
        expect(await resultOf()).toMatchObject({ sold, result, take })
    })

    it("never rounds a result just under the target up to it, on the largest amounts", async () => {
        await done(setTarget(999999999999999))
        await sale({ expected_value: 999999999999998.9 })
        expect(await resultOf()).toMatchObject({ result: 99, take: 5 })
    })

    it("needs no table at or above the target", async () => {
        await run("delete from public.commission_sales_target_bands")
        await done(setTarget(100))
        const id = await sale({ expected_value: 99.99 })
        expect(await resultOf()).toMatchObject({ result: 99, take: null })
        await svc().from("sales_opportunities").update({ expected_value: 100 }).eq("id", id)
        expect(await resultOf()).toMatchObject({ result: 100, take: 0 })
    })
})

describe("the deduction on a release", () => {
    it("lowers every Sales share on the May release, also of an earlier sale, after the KPI Score and before the adjustment", async () => {
        await done(setTarget(200000)) // 125,000 of it is 62%
        const { releaseId, opportunities } = await ready({ sors: [{}, { contract_date: "2026-03-31" }], adjust: { dealOwner: 10 } })
        const kpi = (keep) => call("superAdmin", "commission_set_kpi_bands", { p_bands: [{ from: 1, to: 100, keep }, { from: 0, to: 0, keep: null }] })
        await done(kpi(50))
        try {
            const { lines } = await shown(releaseId)
            expect(lines.map((l) => l.opportunityId).sort()).toEqual([...opportunities].sort())
            for (const line of lines) {
                const owner = personOn(line, "dealOwner")
                expect(owner.cuts.map((c) => [c.key, c.percent])).toEqual([["kpi", 50], ["sales_target", 20], ["adjustment", 10]])
                expect(owner.cuts[1]).toMatchObject({
                    reason: `The company reached 62% of its sales target for ${NAME}. The deduction table takes 20% off every Sales share.`,
                    detail: { target: 200000, sold: 125000, result: 62, from: 60, to: 89, take: 20 },
                })
                expect(Math.abs(cents(owner.releaseAmount) - cents(owner.amount) * 0.5 * 0.8 * 0.9)).toBeLessThanOrEqual(1)
                expect(personOn(line, "head").cuts.map((c) => c.key)).toEqual(["kpi", "sales_target"])
                expect(personOn(line, "technical").cuts.map((c) => c.key)).toEqual(["kpi"])
                expect(cents(line.releaseAmount) + cents(line.keptByCompany) + cents(line.unassignedAmount)).toBe(cents(line.commissionPool))
            }
        } finally {
            await done(kpi(100))
        }
    })

    it("never lowers another department's share, also of someone who has a Sales share on the same sale", async () => {
        await done(setTarget(200000))
        const { releaseId } = await ready({ sors: [{ project_type: "CP", support_sales_1_id: ids.technical }] })
        const [line] = (await shown(releaseId)).lines
        const technical = personOn(line, "technical")
        const [sales, operations] = [technical.parts.find((p) => p.role), technical.parts.find((p) => p.position)]
        expect(sales.cuts).toMatchObject([{ key: "sales_target", percent: 20 }])
        expect(operations.cuts).toEqual([])
        expect(operations.paid).toBe(operations.amount)
        expect(cents(technical.releaseAmount)).toBe(cents(sales.amount * 0.8 + operations.amount))
        expect(personOn(line, "outsider").cuts).toEqual([])
    })

    it("takes nothing off at the target, and does a centavo below it", async () => {
        const { releaseId } = await ready()
        await done(setTarget(125000))
        expect(await takes(releaseId)).toEqual([null])
        expect((await shown(releaseId)).open).toEqual([])
        await done(setTarget(125000.01))
        expect(await takes(releaseId)).toEqual([5])
        await done(setTarget(100000))
        expect(await takes(releaseId)).toEqual([null])
    })

    it("is never on a November release or the catch-up, and those wait for no target", async () => {
        for (const [kind, year, contract, collected] of [["november", 2026, "2026-05-11", "2026-06-05"], ["catch_up", 2026, "2026-05-11", "2026-06-05"]]) {
            await clear()
            const id = await readySor({ contract_date: contract }, collected)
            const releaseId = await newRelease(kind, year)
            for (const line of await linesOf(releaseId)) await approveLine(line.id)
            const waits = await shown(releaseId)
            expect(waits.lines.map((l) => l.opportunityId), kind).toEqual([id])
            expect(waits.open, kind).toEqual([])
            // Also with a target that was missed by far.
            await done(setBands(BANDS))
            await done(setTarget(1e9))
            expect(await takes(releaseId), kind).toEqual([null])
            await approveWholeRelease(releaseId)
            expect((await run("select cut_inputs from public.commission_releases where id = $1", [releaseId]))[0].cut_inputs, kind).not.toHaveProperty("sales_target")
        }
    })

    it("starts with the year of 1 April 2027: May 2027 has none and May 2028 is the first", async () => {
        expect(realStart).toBe("2027-04-01")
        await startOn(realStart)
        for (const [year, contract, collected, kinds] of [[2027, "2026-11-11", "2026-12-05", []], [2028, "2027-04-01", "2027-05-05", ["sales_target"]]]) {
            await run("delete from public.commission_releases")
            await readySor({ contract_date: contract }, collected)
            const releaseId = await newRelease("may", year)
            const { open, lines } = await shown(releaseId)
            expect(lines.length, String(year)).toBeGreaterThan(0)
            expect(open.map((o) => o.kind).filter((k) => k.startsWith("sales_target")), String(year)).toEqual(kinds)
        }
        // A day later, and the year that starts on 1 April 2027 has none either.
        await startOn("2027-04-02")
        const [{ id }] = await run("select id from public.commission_releases")
        expect((await shown(id)).open.map((o) => o.kind)).not.toContain("sales_target")
        expect((await setTarget(5, { year: "2027-04-01" })).error?.code).toBe("22023")
    })
})

describe("what holds up the final approval", () => {
    const kinds = async (releaseId) => (await shown(releaseId)).open.map((o) => o.kind)

    it("is a target that is not typed, and it says what to do", async () => {
        const { releaseId } = await ready()
        const says = `The sales target for ${NAME} is not typed yet. A Super Admin types it on the Formula tab.`
        const release = await shown(releaseId, FIRST)
        expect(release.open).toEqual([{ kind: "sales_target", text: says }])
        expect(release.finalApproval.canAnswer).toBe(false)
        for (const key of [FIRST, SECOND]) expect(await refusal(releaseId, key)).toMatchObject({ code: "22023", message: expect.stringContaining(says) })
        // A target of another year does not help.
        await done(setTarget(5, { year: "2027-04-01" }))
        expect(await kinds(releaseId)).toEqual(["sales_target"])
        await done(setTarget(5))
        expect(await kinds(releaseId)).toEqual([])
        await approveWholeRelease(releaseId)
    })

    it("is a table that is not typed, but only below the target", async () => {
        const { releaseId } = await ready()
        await run("delete from public.commission_sales_target_bands")
        await done(setTarget(125000.01))
        expect(await kinds(releaseId)).toEqual(["sales_target_table"])
        expect((await refusal(releaseId)).message).toContain("the deduction table is not typed yet")
        await done(setTarget(125000))
        expect(await kinds(releaseId)).toEqual([])
        await approveWholeRelease(releaseId)
    })

    it("is nothing when nobody paid from it has a Sales share", async () => {
        const { releaseId } = await ready({ sors: [{ deal_owner_id: ids.technical, sales_director_id: null }] })
        expect(await kinds(releaseId)).toEqual(["sales_target"])
        // Not Regular, so they are paid nothing. The other shares are not Sales ones.
        await run("update public.employees set employment_status = 'Probationary' where id = $1", [ids.technical])
        try {
            expect(await kinds(releaseId)).toEqual([])
            await approveWholeRelease(releaseId)
        } finally {
            await run("update public.employees set employment_status = 'Regular' where id = $1", [ids.technical])
        }
        expect(personOn((await shown(releaseId)).lines[0], "outsider").releaseAmount).toBeGreaterThan(0)
    })
})

describe("the approval of the May release", () => {
    it("counts a sale typed in late until then, and after that nothing moves", async () => {
        await done(setTarget(200000))
        const { releaseId, sorId } = await ready()
        expect(await takes(releaseId)).toEqual([20])
        await sale({ contract_date: "2027-03-31", expected_value: 60000 }) // 185,000: 92%
        expect(await takes(releaseId)).toEqual([5])
        await approveWholeRelease(releaseId)
        const fixed = (await shown(releaseId)).lines
        const own = await view("dealOwner", sorId)
        const [{ cut_inputs: kept }] = await run("select cut_inputs from public.commission_releases where id = $1", [releaseId])
        expect(kept.sales_target).toEqual({ yearStart: YEAR, year: NAME, target: 200000, sold: 185000, result: 92, table: BANDS, from: 90, to: 99, take: 5 })

        await sale({ contract_date: "2027-03-31", expected_value: 1000000 })
        await done(setBands([band(0, 99, 80)]))
        expect((await setTarget(1e9)).error).toMatchObject({ code: "AP409", message: "The May 2027 release is already Approved, so this target can't change." })
        await run("update public.commission_sales_targets set target = 1000000000")
        expect((await shown(releaseId)).lines).toEqual(fixed)
        expect(await view("dealOwner", sorId)).toEqual(own)
        // The next year is still open, and the finished one is no longer shown.
        await done(setTarget(1e9, { year: "2027-04-01" }))
        const now = await target("finance")
        expect(now.years.map((y) => y.yearStart)).toEqual(["2027-04-01"])
        expect(now.targets.map((t) => [t.yearStart, t.open])).toEqual([["2028-04-01", true], ["2027-04-01", true], [YEAR, false]])
    })

    it("asks the first Final Approver again when a sale changes the result after their yes", async () => {
        await done(setTarget(200000))
        const { releaseId } = await ready()
        const { fingerprint } = (await shown(releaseId, SECOND)).finalApproval
        await done(finalYes(FIRST, releaseId))
        await sale({ expected_value: 60000 })
        // What the second one had on screen is not what it is now.
        expect((await finalYes(SECOND, releaseId, { fingerprint })).error?.code).toBe("AP409")
        await done(finalYes(SECOND, releaseId))
        const { status, finalApproval } = await shown(releaseId)
        expect(status).toBe("draft")
        expect(finalApproval.people.map((p) => p.approved)).toEqual([false, true])
        await done(finalYes(FIRST, releaseId))
        expect((await shown(releaseId)).status).toBe("approved")
        expect(await takes(releaseId)).toEqual([5])
    })

    it.each([
        ["the target", () => setTarget(125000), "The sales target changed."],
        ["the table", () => setBands([band(0, 99, 33)]), "The deduction table of the sales target changed."],
    ])("clears a first yes at once when %s changes a cut, and leaves it when none changes", async (_what, change, says) => {
        await done(setTarget(200000))
        const { releaseId } = await ready()
        await done(finalYes(FIRST, releaseId))
        const approved = async () => (await shown(releaseId)).finalApproval.people.map((p) => p.approved)
        await done(setTarget(999, { year: "2027-04-01" }))
        await done(setTarget(199999)) // still 62%
        await done(setBands([band(90, 99, 6), ...BANDS.slice(1)]))
        expect(await approved()).toEqual([true, false])
        await done(change())
        expect(await approved()).toEqual([false, false])
        expect((await shown(releaseId)).finalApproval.history.filter((h) => h.action === "final_approval_cleared")).toMatchObject([{ reason: says, by: { id: ids.superAdmin } }])
    })
})

describe("who reads the result", () => {
    it("Sales as a percentage only, the full view with the amounts, and nobody else", async () => {
        await done(setTarget(200000))
        await sale()
        const year = { yearStart: YEAR, year: NAME, releaseYear: 2027, isOver: true, result: 62, take: 20 }
        for (const key of ["dealOwner", "head"]) expect(await target(key), key).toEqual({ fullView: false, years: [year] })
        for (const key of ["superAdmin", "finance", "checkByTwo", FIRST, SECOND]) {
            const data = await target(key)
            expect(data.fullView, key).toBe(true)
            expect(data.years, key).toEqual([{ yearStart: "2027-04-01", year: "Apr 2027 to Mar 2028", releaseYear: 2028, isOver: false, result: null, take: null, target: null, sold: 0 }, { ...year, target: 200000, sold: 125000 }])
        }
        // support has the Sales right and no sale yet (#1898).
        expect(await target("support")).toEqual({ fullView: false, years: [year] })
        for (const key of ["technical", "outsider", "hr", "ordinary", "deleted"]) expect(await target(key), key).toBeNull()
    })

    it("counts someone as Sales by any SOR that earns commission, won or still open, in any of the Sales roles", async () => {
        const inSales = async () => (await target("technical")) !== null
        expect(await inSales()).toBe(false)
        const id = await sale({ contract_date: "2024-03-31", support_sales_2_id: ids.technical })
        const set = (values) => ok(svc().from("sales_opportunities").update(values).eq("id", id), "sor")
        expect(await inSales()).toBe(true)
        await run("alter table public.sales_opportunities disable trigger sor_lock_contract_date")
        try {
            await set({ contract_date: null })
            expect(await inSales()).toBe(true)
        } finally {
            await run("alter table public.sales_opportunities enable trigger sor_lock_contract_date")
        }
        await set({ is_retail: true })
        expect(await inSales()).toBe(false)
        for (const role of ["deal_owner_id", "closing_sales_id", "support_sales_1_id", "sales_director_id"]) {
            await set({ is_retail: false, support_sales_2_id: null, deal_owner_id: ids.dealOwner, closing_sales_id: null, support_sales_1_id: null, sales_director_id: null, [role]: ids.technical })
            expect(await inSales(), role).toBe(true)
        }
    })

    it("counts someone with a Position in the Sales Commission Department while they hold it", async () => {
        const { id } = await ok(svc().from("commission_positions").insert({ department_id: departments.sales, name: "Sales Support", allocation_percent: 5 }).select("id").single(), "position")
        try {
            for (const [starts, ends, sees] of [["2027-04-20", null, true], ["2027-04-21", null, false], [null, "2027-04-20", true], [null, "2027-04-19", false]]) {
                await run("delete from public.commission_position_holders where position_id = $1", [id])
                await ok(svc().from("commission_position_holders").insert({ position_id: id, employee_id: ids.technical, starts_on: starts, ends_on: ends }), "holder")
                expect((await target("technical")) !== null, `${starts} ${ends}`).toBe(sees)
            }
        } finally {
            await run("delete from public.commission_position_holders where position_id = $1", [id])
            await svc().from("commission_positions").delete().eq("id", id)
        }
    })

    it("has nothing for Sales while no target is typed or before cuts start, and no amount in the reason of a cut", async () => {
        const id = await readySor()
        expect(await target("dealOwner")).toEqual({ fullView: false, years: [] })
        await done(setTarget(200000))
        await newRelease()
        const own = await view("dealOwner", id)
        expect(own.mine.cuts).toMatchObject([{ key: "sales_target", percent: 20, reason: expect.stringContaining("reached 62%") }])
        expect(JSON.stringify([own, await done(call("dealOwner", "commission_person")), await target("dealOwner")])).not.toMatch(/200000|"detail"|"sold"|"target":/)
        // Someone else's cut stays theirs.
        expect(JSON.stringify(await view("technical", id))).not.toContain("sales target")
        await startOn("2027-04-02")
        await today("2027-03-31")
        expect(await target("dealOwner")).toEqual({ fullView: false, years: [] })
        const { years, targets } = await target("finance")
        expect(years).toEqual([])
        expect(targets.filter((t) => t.open).map((t) => t.yearStart)).toEqual(["2028-04-01"])
    })

    it("and nothing behind it can be called directly", async () => {
        const open = await run(
            `select distinct p.proname from pg_proc p, unnest(array['anon', 'authenticated']) r
              where p.pronamespace = 'public'::regnamespace and p.proname like '\\_commission\\_%sales%' and has_function_privilege(r, p.oid, 'execute')`)
        expect(open).toEqual([])
        expect((await run("select has_function_privilege('anon', 'public.commission_sales_target()', 'execute') as x"))[0].x).toBe(false)
    })
})
