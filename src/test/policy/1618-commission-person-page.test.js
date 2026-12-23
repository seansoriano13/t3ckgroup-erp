/**
 * Each person's commission page and task summary (#1618).
 * 20270128160000_1618_commission_person_page.sql
 *
 * dealOwner owns every SOR and head is its Sales Director; technical holds the Warehouse Position;
 * checkByTwo is on the Commission Management list; finance has Finance access.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { makeSor, MARKER } from "./support/rows.js"
import { approveWholeRelease, clearFinalApproval, ok, useCommissionSetup } from "./support/commission.js"
import { purgeEngine } from "./support/approvalContract.js"

const svc = () => serviceClient()
const LIST = "commission_management"
const TICKS = ["full_collection", "finance_validation", "project_completion", "hr_clearance"]

let restore
let realized
let projected
let releaseId
const tasks = []
const groups = []

const call = async (key, fn, args = {}) => (await clientFor(key)).rpc(fn, args)
const done = async (result) => {
    const { data, error } = await result
    expect(error).toBeNull()
    return data
}
const page = (key, employee) => call(key, "commission_person", employee ? { p_employee_id: ids[employee] } : {})
const summary = (key, args = {}, employee) =>
    call(key, "commission_task_summary", { ...args, ...(employee ? { p_employee_id: ids[employee] } : {}) })

/** Every key at any depth. */
const keysOf = (value, found = new Set()) => {
    if (Array.isArray(value)) value.forEach((v) => keysOf(v, found))
    else if (value && typeof value === "object") {
        for (const [key, v] of Object.entries(value)) {
            found.add(key)
            keysOf(v, found)
        }
    }
    return found
}
const FORBIDDEN = ["contractValue", "commissionableRevenue", "commissionPool", "departmentShares", "salesShareAmount", "unattributedSalesAmount", "keptByCompany"]

async function sor(values) {
    const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, salesDirectorId: ids.head })
    await ok(svc().from("sales_opportunities").update({ project_type: "SSP", ...values }).eq("id", id), "sor")
    return id
}

async function task(owner, values) {
    const row = await ok(svc().from("tasks").insert({ logged_by: ids[owner], task_description: `${MARKER} summary`, project_title: MARKER, ...values }).select("id").single(), "task")
    tasks.push(row.id)
    return row.id
}

async function groupTask(values, member = "ordinary", grade = null) {
    const row = await ok(svc().from("committee_tasks").insert({ title: `${MARKER} summary`, created_by: ids.head, ...values }).select("id").single(), "group task")
    groups.push(row.id)
    await ok(svc().from("committee_task_members").insert({ committee_task_id: row.id, employee_id: ids[member], task_description: "Part", grade }), "member")
    return row.id
}

const clearReleases = async () => {
    await sql().query("delete from public.commission_releases")
    await sql().query("delete from public.commission_release_conditions")
    await svc().from("notifications").delete().like("type", "COMMISSION%")
}

beforeAll(async () => {
    await ensureCastLoaded()
    restore = await useCommissionSetup()
    await clearReleases()
    const dept = await ok(svc().from("commission_departments").select("id").eq("key", "operations").single(), "dept")
    const position = await ok(svc().from("commission_positions").insert({ department_id: dept.id, name: "Warehouse", allocation_percent: 40 }).select("id").single(), "position")
    await done(call("superAdmin", "commission_set_position_holders", { p_position_id: position.id, p_holders: [{ employeeId: ids.technical }] }))
    await ok(svc().from("ipas_signer_lists").insert({ list_key: LIST, employee_id: ids.checkByTwo }), "management")
    realized = await sor({ contract_date: "2026-02-10" })
    projected = await sor({ contract_date: null })

    releaseId = await done(call("superAdmin", "commission_create_release", { p_kind: "may", p_year: 2026 }))
    for (const condition of TICKS) {
        await done(call("superAdmin", "commission_tick_condition", {
            p_opportunity_id: realized, p_condition: condition, p_collected_on: condition === "full_collection" ? "2026-03-05" : null,
        }))
    }
})

afterAll(async () => {
    await clearReleases()
    if (tasks.length) await svc().from("tasks").delete().in("id", tasks)
    if (groups.length) await svc().from("committee_tasks").delete().in("id", groups)
    await svc().from("sales_opportunities").delete().in("id", [realized, projected])
    await svc().from("ipas_signer_lists").delete().eq("list_key", LIST)
    await restore()
    await purgeEngine("commission_line")
    await clearFinalApproval()
})

const mineOf = (data, scope, id) => data[scope].find((s) => s.id === id)

describe("the release window rounds as the person's card does", () => {
    it("shows each person to the centavo, with kept and not assigned as the remainder", async () => {
        const line = await ok(svc().from("commission_release_lines").select("id").eq("release_id", releaseId).single(), "line")
        await done(call("checkByTwo", "commission_set_adjustment", { p_line_id: line.id, p_employee_id: ids.dealOwner, p_percent: 33, p_reason: "Quota" }))
        const figures = (await done(call("finance", "commission_release", { p_release_id: releaseId }))).lines[0]
        const owner = figures.people.find((p) => p.employee.id === ids.dealOwner)
        const director = figures.people.find((p) => p.employee.id === ids.head)
        const holder = figures.people.find((p) => p.employee.id === ids.technical)
        expect([owner.amount, owner.releaseAmount]).toEqual([410.71, 275.18])
        expect(director.releaseAmount).toBe(102.68)
        expect(holder.releaseAmount).toBe(102.68)
        expect(figures.releaseAmount).toBe(480.54)
        expect(figures.keptByCompany).toBe(135.53)
        // 1,026.79 of pool, less the 616.07 assigned.
        expect(figures.unassignedAmount).toBe(410.72)

        await done(call("checkByTwo", "approval_answer", { p_type: "commission_line", p_record: line.id, p_step: "approve", p_answer: "approved" }))
        await approveWholeRelease(releaseId)
        await done(call("finance", "commission_mark_released", { p_release_id: releaseId, p_reference: "CHK-1", p_released_on: "2026-05-15" }))
        expect((await done(call("dealOwner", "commission_release_card", { p_release_id: releaseId }))).total).toBe(275.18)
    })
})

describe("a person's commission page", () => {
    it("is their own, unless the viewer has the full view", async () => {
        for (const key of ["ordinary", "hr", "head", "technical"]) {
            expect((await page(key, "dealOwner")).error?.code, key).toBe("42501")
            expect((await summary(key, {}, "dealOwner")).error?.code, key).toBe("42501")
        }
        for (const key of ["superAdmin", "checkByTwo", "finance"]) {
            const data = await done(page(key, "dealOwner"))
            expect(data).toMatchObject({ isMine: false, employee: { id: ids.dealOwner } })
            await done(summary(key, {}, "dealOwner"))
        }
    })

    it("splits their own shares into Realized and Projected, with no one else's amount", async () => {
        for (const viewer of ["dealOwner", "finance"]) {
            const data = await done(page(viewer, "dealOwner"))
            expect(mineOf(data, "realized", realized)).toMatchObject({ amount: 410.71, contractDate: "2026-02-10", parts: [{ role: "deal_owner", percent: 80 }] })
            expect(mineOf(data, "projected", realized)).toBeUndefined()
            // Projected has no Contract Date, so today's 2% pool rate.
            expect(mineOf(data, "projected", projected)).toMatchObject({ amount: 821.43 })
            expect(mineOf(data, "realized", projected)).toBeUndefined()
            const keys = keysOf(data)
            for (const key of FORBIDDEN) expect(keys.has(key), `${viewer} ${key}`).toBe(false)
            // head's share of the same SORs.
            expect(JSON.stringify(data)).not.toMatch(/102\.6|205\.3/)
        }
    })

    it("includes a Position Holder's share", async () => {
        const data = await done(page("technical"))
        expect(data.isMine).toBe(true)
        expect(mineOf(data, "realized", realized)).toMatchObject({
            amount: 102.68, parts: [{ department: "Operations", position: "Warehouse", positionPercent: 40, percent: 100 }],
        })
    })

    it("lists the Released releases they have an amount on", async () => {
        expect((await done(page("dealOwner"))).releases).toMatchObject([{ id: releaseId, kind: "may", year: 2026 }])
        expect((await done(page("ordinary")))).toMatchObject({ releases: [], realized: [], projected: [] })
    })

    it("puts Position Holders on the dashboard's People list for the full view", async () => {
        const data = await done(call("finance", "commission_dashboard", { p_scope: "REALIZED" }))
        const holder = data.salesEmployees.find((e) => e.employeeId === ids.technical)
        expect(holder.totalCommissionShare).toBeCloseTo(102.678571, 2)
        expect(holder.salesCommissionShare).toBe(0)
        const owner = data.salesEmployees.find((e) => e.employeeId === ids.dealOwner)
        expect(owner.salesCommissionShare).toBeCloseTo(owner.totalCommissionShare, 6)
        const mine = await done(call("technical", "commission_dashboard", { p_scope: "REALIZED" }))
        expect(mine.salesEmployees.map((e) => e.employeeId)).toEqual([ids.technical])
        expect(mine.salesEmployees[0].totalCommissionShare).toBeCloseTo(102.678571, 2)
    })
})

describe("the task summary", () => {
    const period = { p_start: "2031-01-01", p_end: "2031-01-31" }

    beforeAll(async () => {
        const due = "2031-01-10T09:00:00+08:00"
        await task("ordinary", { end_at: due, grade: 4, status: "COMPLETED" })
        await task("ordinary", { end_at: due, grade: 5, status: "COMPLETED" })
        await task("ordinary", { end_at: due, grade: 0 })
        // Out: cancelled, converted, another period, another person.
        await task("ordinary", { end_at: due, grade: 1, status: "CANCELLED" })
        await task("ordinary", { end_at: due, grade: 1, status: "DELETED" })
        const converted = await groupTask({ due_date: "2030-06-01T00:00:00+08:00" }, "technical")
        await task("ordinary", { end_at: due, grade: 1, converted_to_group_task_id: converted })
        await task("ordinary", { end_at: "2031-02-01T00:30:00+08:00", grade: 1 })
        await task("technical", { end_at: due, grade: 1 })
        // No due date: the day it was made places it.
        await task("ordinary", { created_at: "2031-01-20T00:00:00+08:00", grade: 3 })

        // Sent on the due day, later in the day than the due time: on time.
        await groupTask({ due_date: "2031-01-10T00:00:00+08:00", status: "HR_VERIFIED", awaiting_evaluation_at: "2031-01-10T17:00:00+08:00" }, "ordinary", 5)
        // Sent the day after: late.
        await groupTask({ due_date: due, status: "HR_PENDING", awaiting_evaluation_at: "2031-01-11T08:00:00+08:00" }, "ordinary", 4)
        // Sent back: the old stamp stays on the row, but it is not sent now, and its due day has passed
        // only when the clock says so (2031 is still to come), so it is left out of the count.
        await groupTask({ due_date: due, status: "ACTIVE", awaiting_evaluation_at: "2031-01-09T08:00:00+08:00" })
        // Rated with no record of being sent.
        await groupTask({ due_date: due, status: "HR_VERIFIED" })
        await groupTask({ created_at: "2031-01-05T00:00:00+08:00", status: "AWAITING_EVALUATION", awaiting_evaluation_at: "2031-01-06T00:00:00+08:00" })
        await groupTask({ due_date: due, status: "CANCELLED" }, "ordinary", 1)
    })

    it("counts tasks and group tasks in the period, leaving ungraded ones out of the average", async () => {
        const data = await done(summary("ordinary", period))
        expect(data.tasks).toEqual({ count: 4, graded: 3, averageGrade: 4 })
        expect(data.groupTasks).toEqual({ count: 5, graded: 2, averageGrade: 4.5, onTime: 1, dueCount: 2, noDueDate: 1, noRecord: 1 })
        expect(data).toMatchObject({ start: "2031-01-01", end: "2031-01-31", isDefault: false })
    })

    it("follows the period asked for, and takes a period with no start", async () => {
        const next = await done(summary("ordinary", { p_start: "2031-02-01", p_end: "2031-02-28" }))
        expect(next.tasks).toEqual({ count: 1, graded: 1, averageGrade: 1 })
        expect(next.groupTasks).toMatchObject({ count: 0, averageGrade: null })
        const all = await done(summary("finance", { p_end: "2031-01-31" }, "ordinary"))
        expect(all.tasks.count).toBeGreaterThanOrEqual(4)
        expect(all.start).toBeNull()
        expect((await summary("ordinary", { p_start: "2031-02-01", p_end: "2031-01-01" })).error?.code).toBe("22023")
    })

    it("covers the current release by default: the one not yet Released, else the latest", async () => {
        const latest = await done(summary("ordinary"))
        expect(latest).toMatchObject({ isDefault: true, start: "2025-10-01", end: "2026-03-31", release: { kind: "may", year: 2026 } })
        await done(call("superAdmin", "commission_create_release", { p_kind: "catch_up" }))
        const draft = await done(summary("ordinary"))
        expect(draft).toMatchObject({ start: null, end: "2026-12-31", release: { kind: "catch_up", year: 2026 } })
    })

    it("uses the policy period containing today when there is no release", async () => {
        await sql().query("delete from public.commission_releases")
        const data = await done(summary("ordinary"))
        const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
        expect(data.start.slice(5)).toMatch(/^(04-01|10-01)$/)
        expect(data.start <= today && today <= data.end).toBe(true)
        expect(data.release).toBeNull()
    })
})
