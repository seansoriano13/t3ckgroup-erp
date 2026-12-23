/**
 * Position Holders with a start and an end day (#1900).
 * 20270131110000_1900_holder_start_and_end_days.sql
 *
 * The change of holder is on 2026-02-15: technical holds Warehouse up to and including the 14th,
 * logistics from the 15th. `before` is won on the 14th and `after` on the 15th. dealOwner owns every
 * SOR and head is its Sales Director; checkByTwo is on the Commission Management list.
 *
 * Operations gets 25% of each pool and Warehouse is 80% of it, so on 125,000 (pool 1,026.79) the
 * whole Position is 205.36.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { addDays, format } from "date-fns"
import { manilaToday, parseManilaDate } from "@/lib/manilaDate"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { makeSor } from "./support/rows.js"
import { ok, useCommissionSetup } from "./support/commission.js"
import { purgeEngine } from "./support/approvalContract.js"

const svc = () => serviceClient()
const LIST = "commission_management"
const TICKS = ["full_collection", "finance_validation", "project_completion", "hr_clearance"]
const LAST_DAY = "2026-02-14"
const FIRST_DAY = "2026-02-15"
const WHOLE = 205.36
// An SOR without a Contract Date is priced at today's Pool rate, which is double from 2026-03-01.
const WHOLE_TODAY = 410.71

let restore
const positions = {}
const made = []

const call = async (key, fn, args = {}) => (await clientFor(key)).rpc(fn, args)
const done = async (result) => {
    const { data, error } = await result
    expect(error).toBeNull()
    return data
}
const setHolders = (holders, { key = "superAdmin", position = "Warehouse", opportunityId = null } = {}) =>
    call(key, "commission_set_position_holders", { p_position_id: positions[position], p_holders: holders, p_opportunity_id: opportunityId })
const holder = (key, startsOn = null, endsOn = null, percent = null) => ({ employeeId: ids[key], percent, startsOn, endsOn })
const HANDOVER = () => [holder("technical", null, LAST_DAY), holder("logistics", FIRST_DAY)]

async function sor(contractDate, values = {}) {
    const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, salesDirectorId: ids.head })
    made.push(id)
    await ok(svc().from("sales_opportunities").update({ project_type: "SSP", contract_date: contractDate, ...values }).eq("id", id), "sor")
    return id
}
const setContractDate = (id, day) => ok(svc().from("sales_opportunities").update({ contract_date: day }).eq("id", id), "contract date")
const tickAll = async (id) => {
    for (const condition of TICKS) {
        await done(call("superAdmin", "commission_tick_condition", {
            p_opportunity_id: id, p_condition: condition, p_collected_on: condition === "full_collection" ? "2026-03-05" : null,
        }))
    }
}
const round = (n) => Math.round(n * 100) / 100

/** { employeeId: amount } of the Warehouse on one SOR, from the SOR's own commission. */
const onBreakdown = async (id) => {
    const data = await done(call("superAdmin", "commission_sor_breakdown", { p_opportunity_id: id }))
    const position = data.departmentShares.flatMap((d) => d.positions ?? []).find((p) => p.name === "Warehouse")
    return Object.fromEntries(position.holders.map((h) => [h.employee.id, round(h.amount)]))
}
const PEOPLE = ["technical", "logistics"]
/** The same from the Pool tab, for people who have no other share: only their total per person is served. */
const onPool = async (scope = "ALL") => {
    const data = await done(call("superAdmin", "commission_dashboard", { p_scope: scope }))
    return Object.fromEntries(data.salesEmployees.filter((p) => PEOPLE.some((k) => ids[k] === p.employeeId))
        .map((p) => [p.employeeId, { sors: p.dealIds.filter((id) => made.includes(id)).sort(), amount: round(p.totalCommissionShare) }]))
}
/** SOR id to amount on that person's own page, read by themselves. */
const onMyCommission = async (key) => {
    const data = await done(call(key, "commission_person"))
    return Object.fromEntries([...data.realized, ...data.projected].map((s) => [s.id, s.amount]))
}
const onMyLedger = async (key) => {
    const data = await done(call(key, "commission_dashboard", { p_scope: "ALL" }))
    expect(data.fullView).toBe(false)
    return Object.fromEntries(data.dealLedger.map((d) => [d.id, round(d.positionShares.reduce((sum, s) => sum + s.amount, 0))]))
}
const draftLine = async (releaseId, id) =>
    (await done(call("superAdmin", "commission_release", { p_release_id: releaseId }))).lines.find((l) => l.opportunityId === id)
const onLine = async (releaseId, id) =>
    Object.fromEntries((await draftLine(releaseId, id)).people
        .filter((p) => p.parts.some((part) => part.position === "Warehouse"))
        .map((p) => [p.employee.id, p.amount]))

const clearReleases = async () => {
    await sql().query("delete from public.commission_releases")
    await sql().query("delete from public.commission_release_conditions")
    await svc().from("notifications").delete().like("type", "COMMISSION%")
}

beforeAll(async () => {
    await ensureCastLoaded()
    restore = await useCommissionSetup()
    const { id: operations } = await ok(svc().from("commission_departments").select("id").eq("key", "operations").single(), "operations")
    for (const [name, percent] of [["Warehouse", 80], ["Department Reserve Fund", 20]]) {
        positions[name] = (await ok(svc().from("commission_positions").insert({ department_id: operations, name, allocation_percent: percent }).select("id").single(), name)).id
    }
    await ok(svc().from("ipas_signer_lists").insert({ list_key: LIST, employee_id: ids.checkByTwo }), "management")
})

beforeEach(async () => {
    await clearReleases()
    if (made.length) await svc().from("sales_opportunities").delete().in("id", made.splice(0))
    await ok(svc().from("commission_position_holders").delete().not("id", "is", null), "holders")
    await ok(svc().from("commission_change_log").delete().not("id", "is", null), "log")
})

afterAll(async () => {
    await clearReleases()
    if (made.length) await svc().from("sales_opportunities").delete().in("id", made)
    await svc().from("ipas_signer_lists").delete().eq("list_key", LIST)
    await restore()
    await svc().from("commission_change_log").delete().not("id", "is", null)
    await purgeEngine("commission_line")
})

describe("a change of holder", () => {
    it("gives the same holder on the Pool tab, the SOR, My commission and a Draft's line", async () => {
        const before = await sor(LAST_DAY)
        const after = await sor(FIRST_DAY)
        for (const id of [before, after]) await tickAll(id)
        await done(setHolders(HANDOVER()))
        const releaseId = await done(call("superAdmin", "commission_create_release", { p_kind: "may", p_year: 2026 }))

        for (const [id, key, other] of [[before, "technical", "logistics"], [after, "logistics", "technical"]]) {
            const expected = { [ids[key]]: WHOLE }
            expect(await onBreakdown(id), key).toEqual(expected)
            expect(await onLine(releaseId, id), key).toEqual(expected)
            expect(await onMyCommission(key), key).toEqual({ [id]: WHOLE })
            expect(await onMyLedger(key), key).toEqual({ [id]: WHOLE })
            // The other holder has no share on it: like any employee they see its percentages, and no amount (#1905).
            expect(JSON.stringify(await done(call(other, "commission_sor_breakdown", { p_opportunity_id: id }))), other).not.toContain('"amount"')
        }
        expect(await onPool()).toEqual({
            [ids.technical]: { sors: [before], amount: WHOLE },
            [ids.logistics]: { sors: [after], amount: WHOLE },
        })
    })

    it("leaves a holder without days as from the beginning and still holding", async () => {
        await ok(svc().from("commission_position_holders").insert({ position_id: positions.Warehouse, employee_id: ids.technical }), "holder")
        const old = await sor("2020-01-02")
        const open = await sor(null)
        expect(await onBreakdown(old)).toEqual({ [ids.technical]: WHOLE })
        expect(await onBreakdown(open)).toEqual({ [ids.technical]: WHOLE_TODAY })
        expect(await onMyCommission("technical")).toEqual({ [old]: WHOLE, [open]: WHOLE_TODAY })
    })

    it("uses today's holder for an SOR without a Contract Date, on each side of both limits", async () => {
        const today = manilaToday()
        const day = (n) => format(addDays(parseManilaDate(today), n), "yyyy-MM-dd")
        const open = await sor(null)
        for (const [startsOn, endsOn, holds] of [
            [null, day(-1), false],
            [null, today, true],
            [today, null, true],
            [day(1), null, false],
        ]) {
            await done(setHolders([holder("technical", startsOn, endsOn)]))
            const label = `${startsOn} to ${endsOn}`
            const expected = holds ? { [ids.technical]: WHOLE_TODAY } : {}
            expect(await onBreakdown(open), label).toEqual(expected)
            expect(await onMyCommission("technical"), label).toEqual(holds ? { [open]: WHOLE_TODAY } : {})
            expect(await onMyLedger("technical"), label).toEqual(holds ? { [open]: WHOLE_TODAY } : {})
            expect(Object.keys(await onPool("FORECAST")), label).toEqual(Object.keys(expected))
        }
    })

    it("splits evenly among the people of that day only, and a gap stays unattributed", async () => {
        await done(setHolders([
            holder("technical", null, "2026-02-20"),
            holder("logistics", "2026-02-10", "2026-02-12"),
        ]))
        const cases = [
            ["2026-02-09", { [ids.technical]: WHOLE }],
            ["2026-02-10", { [ids.technical]: 102.68, [ids.logistics]: 102.68 }],
            ["2026-02-12", { [ids.technical]: 102.68, [ids.logistics]: 102.68 }],
            ["2026-02-13", { [ids.technical]: WHOLE }],
            ["2026-02-21", {}],
        ]
        const sors = []
        for (const [day, expected] of cases) {
            sors.push(await sor(day))
            expect(await onBreakdown(sors.at(-1)), day).toEqual(expected)
        }
        const gap = await done(call("superAdmin", "commission_sor_breakdown", { p_opportunity_id: sors.at(-1) }))
        expect(gap.departmentShares.flatMap((d) => d.positions ?? []).find((p) => p.name === "Warehouse").unattributedPercent).toBe(100)
        // The Pool tab adds up the same amounts, SOR by SOR.
        const pool = await onPool()
        expect(pool[ids.technical]).toEqual({ sors: sors.slice(0, 4).sort(), amount: 616.07 })
        expect(pool[ids.logistics]).toEqual({ sors: sors.slice(1, 3).sort(), amount: WHOLE })
    })

    it("lets one person hold it twice", async () => {
        await done(setHolders([holder("technical", null, "2026-01-31"), holder("logistics", "2026-02-01", LAST_DAY), holder("technical", FIRST_DAY)]))
        const [first, middle, again] = [await sor("2026-01-31"), await sor(LAST_DAY), await sor(FIRST_DAY)]
        expect(await onMyCommission("technical")).toEqual({ [first]: WHOLE, [again]: WHOLE })
        expect(await onMyLedger("logistics")).toEqual({ [middle]: WHOLE })
        expect(await onBreakdown(again)).toEqual({ [ids.technical]: WHOLE })
    })
})

describe("an SOR's own holders", () => {
    it("have no days and win over the company's", async () => {
        await done(setHolders(HANDOVER()))
        const id = await sor(LAST_DAY)
        const other = await sor(LAST_DAY)
        await done(setHolders([{ employeeId: ids.logistics }], { key: "checkByTwo", opportunityId: id }))
        expect(await onBreakdown(id)).toEqual({ [ids.logistics]: WHOLE })
        expect(await onMyCommission("technical")).toEqual({ [other]: WHOLE })
        expect(await onPool()).toEqual({
            [ids.technical]: { sors: [other], amount: WHOLE },
            [ids.logistics]: { sors: [id], amount: WHOLE },
        })

        const { error } = await setHolders([holder("logistics", FIRST_DAY)], { opportunityId: id })
        expect(error).toMatchObject({ code: "22023", message: expect.stringMatching(/no start or end day/) })
        expect((await svc().from("commission_position_holders").update({ ends_on: LAST_DAY }).eq("opportunity_id", id)).error?.code).toBe("23514")
    })
})

describe("a Draft's line", () => {
    it("follows a change of holder or Contract Date; approved, it keeps its holder until the Contract Date moves", async () => {
        const id = await sor(LAST_DAY)
        await tickAll(id)
        await done(setHolders([holder("technical")]))
        const releaseId = await done(call("superAdmin", "commission_create_release", { p_kind: "may", p_year: 2026 }))
        expect(await onLine(releaseId, id)).toEqual({ [ids.technical]: WHOLE })

        await done(setHolders(HANDOVER()))
        expect(await onLine(releaseId, id)).toEqual({ [ids.technical]: WHOLE })
        await setContractDate(id, FIRST_DAY)
        expect(await onLine(releaseId, id)).toEqual({ [ids.logistics]: WHOLE })
        await done(setHolders([holder("technical", null, FIRST_DAY), holder("logistics", "2026-02-16")]))
        expect(await onLine(releaseId, id)).toEqual({ [ids.technical]: WHOLE })

        const { id: lineId } = await draftLine(releaseId, id)
        await done(call("checkByTwo", "approval_answer", { p_type: "commission_line", p_record: lineId, p_step: "approve", p_answer: "approved" }))
        await done(setHolders(HANDOVER()))
        expect(await onBreakdown(id)).toEqual({ [ids.logistics]: WHOLE })
        expect(await onLine(releaseId, id)).toEqual({ [ids.technical]: WHOLE })
        // Another day has another holder: Management is asked again (#1898).
        await setContractDate(id, "2026-02-20")
        expect(await onLine(releaseId, id)).toEqual({ [ids.logistics]: WHOLE })
        expect((await draftLine(releaseId, id)).approved).toBeNull()
    })
})

describe("naming holders with days", () => {
    it("wants typed percentages to add up to 100 on every day that has one", async () => {
        const refused = [
            // Fine at first, 60 alone once the other has left.
            [holder("technical", null, null, 60), holder("logistics", null, LAST_DAY, 40)],
            // Both on the 15th: 200.
            [holder("technical", null, FIRST_DAY, 100), holder("logistics", FIRST_DAY, null, 100)],
            // One typed and one not, on the same day.
            [holder("technical", null, FIRST_DAY, 100), holder("logistics", FIRST_DAY)],
            [holder("technical", FIRST_DAY, null, 90)],
            [holder("technical", null, null, 120), holder("logistics", null, null, -20)],
        ]
        for (const holders of refused) {
            const { error } = await setHolders(holders)
            expect(error?.code, JSON.stringify(holders)).toBe("22023")
            expect(error.message).toMatch(/percentage/)
        }
        expect((await setHolders(refused[0])).error.message).toContain("Check who holds it on Feb 15, 2026.")
        expect(await ok(svc().from("commission_position_holders").select("id"), "holders")).toEqual([])

        // One hands over to the next, a gap, an overlap, and an even split after typed percentages.
        for (const holders of [
            [holder("technical", null, LAST_DAY, 100), holder("logistics", FIRST_DAY, null, 100)],
            [holder("technical", null, LAST_DAY, 100), holder("logistics", "2026-03-01", null, 100)],
            [holder("technical", null, LAST_DAY, 60), holder("logistics", null, LAST_DAY, 40), holder("logistics", FIRST_DAY, null, 100)],
            [holder("technical", null, LAST_DAY, 100), holder("technical", FIRST_DAY), holder("logistics", FIRST_DAY)],
        ]) {
            expect((await setHolders(holders)).error, JSON.stringify(holders)).toBeNull()
        }
    })

    it("refuses an end day before the start day, and the same person twice on one day", async () => {
        expect((await setHolders([holder("technical", FIRST_DAY, LAST_DAY)])).error).toMatchObject({
            code: "22023", message: "The end day can't be before the start day.",
        })
        expect((await setHolders([holder("technical", FIRST_DAY, FIRST_DAY)])).error).toBeNull()

        expect((await setHolders([holder("technical", null, FIRST_DAY), holder("technical", FIRST_DAY)])).error?.code).toBe("22023")
        expect((await setHolders([holder("technical", null, LAST_DAY), holder("technical", FIRST_DAY)])).error).toBeNull()
        // The table itself holds both rules.
        const insert = (row) => svc().from("commission_position_holders").insert({ position_id: positions.Warehouse, ...row })
        expect((await insert({ employee_id: ids.logistics, starts_on: FIRST_DAY, ends_on: LAST_DAY })).error?.code).toBe("23514")
        expect((await insert({ employee_id: ids.technical, starts_on: "2026-05-01" })).error?.code).toBe("23P01")
    })

    it("still gives the Department Reserve Fund no holder, and is for a Super Admin", async () => {
        expect((await setHolders([holder("technical", FIRST_DAY)], { position: "Department Reserve Fund" })).error?.code).toBe("22023")
        for (const key of ["checkByTwo", "finance", "hr", "head", "technical"]) {
            expect((await setHolders(HANDOVER(), { key })).error?.code, key).toBe("42501")
        }
    })

    it("keeps someone who left the company on the list for the days they held it", async () => {
        await done(setHolders([holder("technical", null, LAST_DAY, 60), holder("logistics", null, LAST_DAY, 40)]))
        await ok(svc().from("employees").update({ is_deleted: true }).eq("id", ids.technical), "left")
        try {
            const next = [holder("technical", null, LAST_DAY, 60), holder("logistics", null, LAST_DAY, 40), holder("logistics", FIRST_DAY)]
            expect((await setHolders(next)).error).toBeNull()
            expect(await onBreakdown(await sor(LAST_DAY))).toEqual({ [ids.technical]: 123.21, [ids.logistics]: 82.14 })
            await done(setHolders([holder("logistics")]))
            expect((await setHolders(next)).error?.message).toMatch(/active employee/)
        } finally {
            await ok(svc().from("employees").update({ is_deleted: false }).eq("id", ids.technical), "back")
        }
    })

    it("keeps who, when, and the old and new days", async () => {
        await done(setHolders([holder("technical")]))
        await done(setHolders([holder("technical", null, LAST_DAY)]))
        await done(setHolders([holder("technical", null, LAST_DAY)]))
        await done(setHolders(HANDOVER()))
        const rows = await ok(svc().from("commission_change_log").select("*").order("created_at"), "log")
        expect(rows).toHaveLength(3)
        const days = (value) => value.map((h) => [h.employeeId, h.startsOn, h.endsOn])
        expect(rows[1]).toMatchObject({ subject: "position_holders", actor_id: ids.superAdmin, label: "Operations: Warehouse" })
        expect(rows[1].created_at).toBeTruthy()
        expect(days(rows[1].old_value)).toEqual([[ids.technical, null, null]])
        expect(days(rows[1].new_value)).toEqual([[ids.technical, null, LAST_DAY]])
        expect(days(rows[2].new_value)).toEqual(expect.arrayContaining([[ids.technical, null, LAST_DAY], [ids.logistics, FIRST_DAY, null]]))
    })
})

describe("Project Completion", () => {
    it("is ticked by today's Operations holder, whatever the Contract Date", async () => {
        await done(setHolders(HANDOVER()))
        const id = await sor(LAST_DAY)
        const tick = (key) => call(key, "commission_tick_condition", { p_opportunity_id: id, p_condition: "project_completion", p_collected_on: null })
        expect((await tick("technical")).error?.code).toBe("42501")
        expect((await call("technical", "commission_release_readiness")).error?.code).toBe("42501")
        const list = await done(call("logistics", "commission_release_readiness"))
        expect(list.rows.map((r) => r.opportunityId)).toEqual([id])
        expect((await tick("logistics")).error).toBeNull()
    })
})
