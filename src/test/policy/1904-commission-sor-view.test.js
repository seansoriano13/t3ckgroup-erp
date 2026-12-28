/**
 * Everything the SOR window's Commission view shows (#1904, ADR 0065), for each kind of viewer: the keys
 * they get, and the keys that are not there at all.
 * 20270203150000_1904_commission_sor_view.sql
 *
 * The figures are those of 1903-commission-view-levels: a CP SOR of 125,000 with a pool of 1,026.79.
 * dealOwner owns it, support supports, head is its Sales Director. Operations: Site Lead 35% (the manager
 * position, logistics), Packer 45% (subHead 75, technical 25), the fund 20%. Administration: Office Lead 60%
 * (outsider), Clerk 40% (nobody). stageParticipant is only called into its Stage.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { dropLiveSaleType, liveSaleTypeFields, makeSor } from "./support/rows.js"
import { approveWholeRelease, clearFinalApproval, ok, useCommissionSetup } from "./support/commission.js"
import { purgeEngine } from "./support/approvalContract.js"

const svc = () => serviceClient()
const LIST = "commission_management"
const WON = "2026-02-10"
const TICKS = ["full_collection", "finance_validation", "project_completion", "hr_clearance"]
const PAID = { dealOwner: 308.04, support: 128.35, head: 77.01, logistics: 89.84, subHead: 86.64, technical: 28.88, outsider: 92.41 }
const POOL = 1026.79
const OPERATIONS = 256.7
const SALES = 513.39
const FUND = 51.34
/** Keys only the full view gets. */
const FULL_ONLY = ["contractValue", "commissionableRevenue", "commissionPool", "salesShareAmount", "unattributedSalesAmount"]

let restore
let mine
let stage
const departments = {}
const positions = {}
const extra = []

const call = async (key, fn, args = {}) => (await clientFor(key)).rpc(fn, args)
const done = async (result) => {
    const { data, error } = await result
    expect(error).toBeNull()
    return data
}
const view = (key, id = mine) => done(call(key, "commission_sor_view", { p_opportunity_id: id }))
const refused = async (key, id = mine) => (await call(key, "commission_sor_view", { p_opportunity_id: id })).error?.code
const round = (n) => Math.round(n * 100) / 100
const sorted = (...values) => [...new Set(values)].sort((a, b) => a - b)
const nameOf = (id) => Object.keys(ids).find((key) => ids[key] === id)
const objectsIn = (value) => (value && typeof value === "object" ? [value, ...Object.values(value).flatMap(objectsIn)] : [])
const pesosIn = (payload) =>
    sorted(...objectsIn(payload).flatMap((o) => Object.entries(o)
        .filter(([key, v]) => typeof v === "number" && v !== 0 && !/percent|count|year/i.test(key))
        .map(([, v]) => round(v))))
/** Every share on the SOR, whoever holds it. */
const sharesOf = (data) => [...data.split.salesRoleShares, ...data.split.departmentShares.flatMap((d) => (d.positions ?? []).flatMap((p) => p.holders))]
const shareOf = (data, key) => sharesOf(data).find((s) => s.employee.id === ids[key])
/** Whose share carries each key. */
const withKey = (data, key) => sharesOf(data).filter((s) => key in s).map((s) => nameOf(s.employee.id)).sort()
/** Exactly the people this viewer may see have an amount, what is paid and their cuts; nobody else has a trace of any. */
const expectSees = (data, ...people) => {
    for (const key of ["amount", "paid", "cuts"]) expect(withKey(data, key), key).toEqual([...people].sort())
    expect(Object.keys(data.split).filter((key) => FULL_ONLY.includes(key))).toEqual([])
    for (const repeated of ["positionShares", "teamShares"]) expect(data.split).not.toHaveProperty(repeated)
}

const holder = (key, percent = null, startsOn = null, endsOn = null) => ({ employeeId: ids[key], percent, startsOn, endsOn })
const setHolders = (position, holders) =>
    done(call("superAdmin", "commission_set_position_holders", { p_position_id: positions[position], p_holders: holders, p_opportunity_id: null }))
const usualHolders = async () => {
    await setHolders("Site Lead", [holder("logistics")])
    await setHolders("Packer", [holder("subHead", 75), holder("technical", 25)])
    await setHolders("Office Lead", [holder("outsider")])
}
const sor = async (values = {}, registeredBy = ids.dealOwner) => {
    const id = await makeSor({ registeredBy, dealOwnerId: ids.dealOwner, supportSales1Id: ids.support, salesDirectorId: ids.head, saleTypeId: stage.sale_type_id, flowStageId: stage.flow_stage_id })
    extra.push(id)
    await ok(svc().from("sales_opportunities").update({ project_type: "CP", contract_date: WON, ...values }).eq("id", id), "sor")
    return id
}
const callIn = async (key, id) => {
    const visit = await ok(svc().from("sor_stage_visits").select("id").eq("opportunity_id", id).single(), "visit")
    await ok(svc().from("sor_stage_participants").insert({ opportunity_id: id, employee_id: ids[key], source: "action", opened_visit_id: visit.id, until_rule: "stage_left" }), "called in")
}
const tick = (id, condition, collectedOn = null) =>
    done(call("superAdmin", "commission_tick_condition", { p_opportunity_id: id, p_condition: condition, p_collected_on: collectedOn }))
const readyFor = async (id, collectedOn = "2026-03-05") => {
    for (const condition of TICKS) await tick(id, condition, condition === "full_collection" ? collectedOn : null)
}

/** `mine` on a May 2026 Draft. */
const draft = async () => {
    const releaseId = await done(call("superAdmin", "commission_create_release", { p_kind: "may", p_year: 2026 }))
    await readyFor(mine)
    const { id: lineId } = await ok(svc().from("commission_release_lines").select("id").eq("release_id", releaseId).eq("opportunity_id", mine).single(), "line")
    return { releaseId, lineId }
}
const cut = (lineId, key, percent, reason) =>
    done(call("checkByTwo", "commission_set_adjustment", { p_line_id: lineId, p_employee_id: ids[key], p_percent: percent, p_reason: reason }))
const approveLine = (lineId) => done(call("checkByTwo", "approval_answer", { p_type: "commission_line", p_record: lineId, p_step: "approve", p_answer: "approved" }))

const clearReleases = async () => {
    await sql().query("delete from public.commission_releases")
    await sql().query("delete from public.commission_release_conditions")
    await svc().from("notifications").delete().like("type", "COMMISSION%")
}

beforeAll(async () => {
    await ensureCastLoaded()
    restore = await useCommissionSetup()
    stage = await liveSaleTypeFields()
    await sql().query("delete from public.commission_position_holders")
    await clearReleases()
    for (const d of await ok(svc().from("commission_departments").select("id, key"), "departments")) departments[d.key] = d.id
    for (const [name, department, percent] of [
        ["Site Lead", "operations", 35], ["Packer", "operations", 45], ["Department Reserve Fund", "operations", 20],
        ["Office Lead", "administration", 60], ["Clerk", "administration", 40],
    ]) {
        positions[name] = (await ok(svc().from("commission_positions").insert({ department_id: departments[department], name, allocation_percent: percent }).select("id").single(), name)).id
    }
    await ok(svc().from("ipas_signer_lists").insert({ list_key: LIST, employee_id: ids.checkByTwo }), "management")
    await done(call("superAdmin", "commission_set_manager_position", { p_department_id: departments.operations, p_position_id: positions["Site Lead"] }))
    mine = await sor()
    extra.length = 0
    await callIn("stageParticipant", mine)
})
beforeEach(async () => {
    await clearReleases()
    await sql().query("delete from public.commission_position_holders")
    await usualHolders()
    await sql().query("update public.employees set employment_status = 'Regular' where id = any($1) and not is_deleted", [Object.values(ids)])
    if (extra.length) await svc().from("sales_opportunities").delete().in("id", extra.splice(0))
})
afterAll(async () => {
    await clearReleases()
    await svc().from("sales_opportunities").delete().in("id", [mine, ...extra])
    await svc().from("ipas_signer_lists").delete().eq("list_key", LIST)
    await sql().query("delete from public.commission_position_holders")
    await dropLiveSaleType()
    await restore()
    await sql().query("delete from public.commission_change_log")
    await purgeEngine("commission_line")
    await clearFinalApproval()
})

describe("what each viewer gets", () => {
    it("gives a warehouse worker their own amount and their department's total", async () => {
        const data = await view("technical")
        expectSees(data, "technical")
        expect(pesosIn(data)).toEqual(sorted(PAID.technical, OPERATIONS))
        expect(data.mine).toEqual({ amount: PAID.technical, paid: PAID.technical, cuts: [] })
        // They hold a position but cannot open the SOR itself: this stays as it was.
        expect((await done(call("technical", "sor_access_level", { p_opportunity_id: mine })))).toBe("none")
    })

    it("gives a salesperson the same for Sales", async () => {
        const data = await view("support")
        expectSees(data, "support")
        expect(pesosIn(data)).toEqual(sorted(PAID.support, SALES))
        expect(data.mine).toMatchObject({ amount: PAID.support })
    })

    it("gives a head each person in their department, and nobody from another", async () => {
        const data = await view("logistics")
        expectSees(data, "logistics", "subHead", "technical")
        expect(data.split.departmentShares.filter((d) => "amount" in d).map((d) => d.key)).toEqual(["operations"])
        expect(data.split.departmentShares.find((d) => d.key === "operations").positions.map((p) => [p.name, round(p.amount)]))
            .toEqual([["Department Reserve Fund", FUND], ["Packer", 115.51], ["Site Lead", PAID.logistics]])
        const sales = await view("head")
        expectSees(sales, "dealOwner", "support", "head")
    })

    it("gives a full viewer everything", async () => {
        const data = await view("checkByTwo")
        for (const key of FULL_ONLY) expect(data.split, key).toHaveProperty(key)
        expect(round(data.split.commissionPool)).toBe(POOL)
        expect(withKey(data, "paid")).toEqual(Object.keys(PAID).sort())
        for (const key of Object.keys(PAID)) expect(shareOf(data, key), key).toMatchObject({ paid: PAID[key], cuts: [] })
        // Management has no share of its own here.
        expect(data.mine).toBeNull()
    })

    it("gives someone with no share the dates, conditions and percentages, and no amount", async () => {
        // Whoever registered it can open it.
        const id = await sor({}, ids.warehouse)
        await tick(id, "full_collection", "2026-03-05")
        const data = await view("warehouse", id)
        expectSees(data)
        expect(pesosIn(data)).toEqual([])
        expect(data).toMatchObject({ contractDate: WON, collectedOn: "2026-03-05", settled: false, mine: null })
        expect(data.conditions.conditions.map((c) => [c.key, c.done])).toEqual([
            ["full_collection", true], ["finance_validation", false], ["project_completion", false], ["hr_clearance", false], ["management_approval", false],
        ])
        expect(data.split.rates).toEqual({ vatPercent: 12, withholdingPercent: 8, poolPercent: 1 })
        expect(data.split.departmentShares.map((d) => d.allocationPercent).sort((a, b) => a - b)).toEqual([5, 5, 15, 25, 50])
        expect(sharesOf(data).every((s) => s.percent > 0 && s.employee.name)).toBe(true)
    })

    it("gives someone called into one Stage their own level, and opens no other Stage", async () => {
        const visits = () => done(call("stageParticipant", "sor_visible_visit_ids", { p_opportunity_id: mine }))
        const before = await visits()
        expectSees(await view("stageParticipant"))
        await setHolders("Site Lead", [holder("logistics", 50), holder("stageParticipant", 50)])
        const data = await view("stageParticipant")
        // Holding the manager position on the Contract Date and today makes them its head.
        expect(data.mine).toMatchObject({ amount: round(89.84375 / 2) })
        expect(await visits()).toEqual(before)
        expect(await done(call("stageParticipant", "sor_access_level", { p_opportunity_id: mine }))).toBe("participant")
    })

    it("is refused to a deleted employee, someone signed out, and to everyone else before the SOR is won", async () => {
        // A won SOR's commission is open to every employee since #1905 (1905-won-projects.test.js).
        const open = await sor({ contract_date: null })
        for (const key of ["ordinary", "hr"]) expect(await refused(key, open), key).toBe("42501")
        expect(await refused("deleted")).toBe("42501")
        await ok(svc().from("sales_opportunities").update({ closing_sales_id: ids.deleted }).eq("id", mine), "deleted on it")
        expect(await refused("deleted")).toBe("42501")
        await ok(svc().from("sales_opportunities").update({ closing_sales_id: null }).eq("id", mine), "off it")
        expect((await call("superAdmin", "commission_sor_view", { p_opportunity_id: ids.superAdmin })).error?.code).toBe("P0002")
        const { rows } = await sql().query(
            `select p.proname from pg_proc p, unnest(array['anon', 'authenticated']) r
              where p.pronamespace = 'public'::regnamespace and p.proname in ('_commission_may_see_sor', '_commission_sor_conditions', '_commission_split_as_approved')
                and has_function_privilege(r, p.oid, 'execute')
             union all select 'commission_sor_view' where has_function_privilege('anon', 'public.commission_sor_view(uuid)', 'execute')`)
        expect(rows).toEqual([])
    })

    it("keeps an undone tick's typed reason from someone who cannot open the SOR", async () => {
        await tick(mine, "hr_clearance")
        await done(call("hr", "commission_undo_condition", { p_opportunity_id: mine, p_condition: "hr_clearance", p_reason: "Typed too early" }))
        const undone = (data) => data.conditions.conditions.find((c) => c.key === "hr_clearance").history[0]
        expect(undone(await view("dealOwner"))).toMatchObject({ reason: "Typed too early" })
        expect(undone(await view("technical"))).toMatchObject({ undoneBy: { name: expect.any(String) } })
        expect(undone(await view("technical"))).not.toHaveProperty("reason")
        // The conditions' own function is unchanged.
        const own = await done(call("dealOwner", "commission_sor_conditions", { p_opportunity_id: mine }))
        expect(own).toEqual((await view("dealOwner")).conditions)
    })

    it("offers a tick only where one is taken: never on Management Approval, not even to a Super Admin", async () => {
        const ticks = async (key) => (await view(key)).conditions.conditions.filter((c) => c.canTick).map((c) => c.key)
        expect(await ticks("superAdmin")).toEqual(TICKS)
        // An Operations Position Holder may say the project is complete.
        expect(await ticks("technical")).toEqual(["project_completion"])
        expect(await ticks("support")).toEqual([])
    })
})

describe("the cuts", () => {
    it("on a Draft show to the full view only, and change nothing for anyone else", async () => {
        const { lineId } = await draft()
        const everyone = ["technical", "subHead", "logistics", "dealOwner", "stageParticipant"]
        const before = Object.fromEntries(await Promise.all(everyone.map(async (key) => [key, await view(key)])))
        await cut(lineId, "technical", 50, "Late on two deliveries")
        for (const key of everyone) expect(await view(key), key).toEqual(before[key])

        const data = await view("checkByTwo")
        expect(data.settled).toBe(false)
        expect(shareOf(data, "technical")).toMatchObject({
            paid: 14.44, cuts: [{ key: "adjustment", percent: 50, amount: 14.44, reason: "Late on two deliveries" }],
        })
        expect(shareOf(data, "subHead")).toMatchObject({ paid: PAID.subHead, cuts: [] })

        // The line's own approval does not settle it: the release still has to be approved.
        await approveLine(lineId)
        expect((await view("technical")).mine).toEqual({ amount: PAID.technical, paid: PAID.technical, cuts: [] })
    })

    it("show to the person, their head and the full view once the release is approved, one after another", async () => {
        const { releaseId, lineId } = await draft()
        await cut(lineId, "technical", 50, "Late on two deliveries")
        await sql().query("update public.employees set employment_status = 'Probationary' where id = any($1)", [[ids.technical, ids.support]])
        await approveLine(lineId)
        const coWorker = await view("subHead")
        await approveWholeRelease(releaseId)

        const chain = [
            { key: "adjustment", percent: 50, amount: 14.44, reason: "Late on two deliveries" },
            { key: "not_regular", amount: 14.44, reason: "Not a Regular employee when the release was approved" },
        ]
        const own = await view("technical")
        expect(own).toMatchObject({ settled: true, mine: { amount: PAID.technical, paid: 0, cuts: chain }, schedule: { onRelease: true, release: { kind: "may", year: 2026, status: "approved" } } })
        expectSees(own, "technical")
        for (const key of ["logistics", "checkByTwo"]) expect(shareOf(await view(key), "technical"), key).toMatchObject({ amount: expect.closeTo(PAID.technical, 2), paid: 0, cuts: chain })
        expect((await view("support")).mine).toMatchObject({ paid: 0, cuts: [{ key: "not_regular", amount: PAID.support }] })

        // A co-worker's data is what it was, but for the release's own status, which also ends every Undo; the department total too.
        const now = await view("subHead")
        const lasting = (data) => ({ ...data, settled: null, schedule: null, conditions: { ...data.conditions, conditions: data.conditions.conditions.map((c) => ({ ...c, canUndo: null })) } })
        expect(lasting(now)).toEqual(lasting(coWorker))
        expect(now.conditions.conditions.some((c) => c.canUndo)).toBe(false)
        expect(JSON.stringify(now)).not.toMatch(/not_regular|adjustment|deliveries/)
    })

    it("follow only the part a head may see", async () => {
        // technical also supports on Sales here: their head sees the Packer part, cut by the same percentage.
        const id = await sor({ support_sales_1_id: ids.technical })
        const { releaseId } = await draft()
        await readyFor(id)
        const { id: lineId } = await ok(svc().from("commission_release_lines").select("id").eq("release_id", releaseId).eq("opportunity_id", id).single(), "line")
        await cut(lineId, "technical", 50, "Late")
        for (const { id: line } of await ok(svc().from("commission_release_lines").select("id").eq("release_id", releaseId), "lines")) await approveLine(line)
        await approveWholeRelease(releaseId)

        const byHead = await view("logistics", id)
        expectSees(byHead, "logistics", "subHead", "technical")
        expect(sharesOf(byHead).filter((s) => s.employee.id === ids.technical && "paid" in s)).toMatchObject([{ paid: 14.44, cuts: [{ amount: 14.44 }] }])
        expect(pesosIn(byHead)).not.toContain(round(PAID.support / 2))
        // Their own total is both parts, as the release pays it.
        const { people } = (await done(call("checkByTwo", "commission_release", { p_release_id: releaseId }))).lines.find((l) => l.opportunityId === id)
        const paid = people.find((p) => p.employee.id === ids.technical)
        expect((await view("technical", id)).mine).toMatchObject({ amount: paid.amount, paid: paid.releaseAmount })
    })
})

describe("an approved line", () => {
    it("keeps its figures, its people and its percentages when a rate, a share or a holder changes later", async () => {
        const { releaseId, lineId } = await draft()
        await approveLine(lineId)
        await approveWholeRelease(releaseId)
        const viewers = ["technical", "logistics", "head", "checkByTwo", "stageParticipant"]
        const amounts = (data) => ({ split: { ...data.split, rateAsOfDate: null }, mine: data.mine })
        const before = {}
        for (const key of viewers) before[key] = amounts(await view(key))
        const live = await done(call("checkByTwo", "commission_sor_breakdown", { p_opportunity_id: mine }))
        expect(round(before.checkByTwo.split.commissionPool)).toBe(round(live.commissionPool))
        for (const key of FULL_ONLY) expect(round(before.checkByTwo.split[key]), key).toBe(round(live[key]))

        const { id: rate } = await ok(svc().from("commission_rates").insert({ rate_type: "POOL", percent: 3, effective_from: "2026-02-01" }).select("id").single(), "rate")
        await ok(svc().from("commission_departments").update({ allocation_percent: 30 }).eq("id", departments.operations), "share")
        await setHolders("Packer", [holder("ordinary")])
        try {
            for (const key of viewers.slice(1)) expect(amounts(await view(key)), key).toEqual(before[key])
            // No holder any more, but paid on this SOR: they still see what they got.
            expect((await view("technical")).mine).toEqual(before.technical.mine)
            expectSees(await view("technical"), "technical")
            expect((await view("ordinary")).mine).toBeNull()
        } finally {
            await svc().from("commission_rates").delete().eq("id", rate)
            await svc().from("commission_departments").update({ allocation_percent: 25 }).eq("id", departments.operations)
        }
    })
})

describe("the dates", () => {
    it("say which cycle and release it is for, on each side of a cycle's last day", async () => {
        await done(call("superAdmin", "commission_create_release", { p_kind: "may", p_year: 2026 }))
        const collected = async (contractDate, collectedOn) => {
            const id = await sor({ contract_date: contractDate })
            await tick(id, "full_collection", collectedOn)
            return view("dealOwner", id)
        }
        const last = await collected("2026-03-31", "2026-04-30")
        expect(last).toMatchObject({ contractDate: "2026-03-31", collectedOn: "2026-04-30" })
        expect(last.schedule).toMatchObject({ cycleStart: "2025-10-01", cycleEnd: "2026-03-31", onRelease: false, release: { kind: "may", year: 2026 }, waiting: ["conditions"] })
        expect(last.conditions.missing).toEqual(TICKS.slice(1))
        const next = await collected("2026-04-01", "2026-04-30")
        expect(next.schedule).toMatchObject({ cycleStart: "2026-04-01", cycleEnd: "2026-09-30", release: { kind: "catch_up", year: 2026 } })
        // A day after the Collection Cut-off.
        const late = await collected("2026-03-31", "2026-05-01")
        expect(late.schedule).toMatchObject({ release: { kind: "catch_up" }, lateFor: { kind: "may", year: 2026, collectionCutoff: "2026-04-30" } })
        expect(late.schedule.waiting).toContain("collected_late")
    })

    it("give the share to whoever held the position on the Contract Date, not the day after", async () => {
        await setHolders("Site Lead", [holder("logistics", null, null, WON), holder("ordinary", null, "2026-02-11")])
        const after = await sor({ contract_date: "2026-02-11" })
        expect((await view("logistics")).mine).toMatchObject({ amount: PAID.logistics })
        expect((await view("ordinary")).mine).toBeNull()
        expect((await view("ordinary", after)).mine).toMatchObject({ amount: PAID.logistics })
        expect((await view("logistics", after)).mine).toBeNull()
    })

    it("say who can fill in a missing Contract Date", async () => {
        const id = await sor({ contract_date: null })
        const { name: dealOwner } = await ok(svc().from("employees").select("name").eq("id", ids.dealOwner).single(), "name")
        const data = await view("dealOwner", id)
        expect(data).toMatchObject({ contractDate: null, contractDateBy: { dealOwner, canFill: true }, schedule: { release: null } })
        expect(data.conditions.missing).toContain("contract_date")
        await callIn("stageParticipant", id)
        expect((await view("stageParticipant", id)).contractDateBy).toEqual({ dealOwner, canFill: false })
        expect(await view("dealOwner")).not.toHaveProperty("contractDateBy")
    })
})

describe("an SOR with something missing", () => {
    it("still opens with no value yet, no Commission Rate, or once it is lost", async () => {
        const noValue = await view("dealOwner", await sor({ expected_value: 0 }))
        expect(noValue.conditions.missing).toContain("contract_value")
        expect(noValue.mine).toEqual({ amount: 0, paid: 0, cuts: [] })

        const noRate = await view("dealOwner", await sor({ contract_date: "2019-12-31" }))
        expect(noRate).toMatchObject({ split: null, mine: null, contractDate: "2019-12-31" })
        expect((await view("dealOwner", await sor({ contract_date: "2020-01-01" }))).split).not.toBeNull()

        const lost = await view("dealOwner", await sor({ status: "CLOSED_LOST", lost_reason: "Price", sales_reference: "S01904" }))
        expect(lost.schedule).toBeNull()
        expect(lost.conditions.eligible).toBe(false)
    })
})
