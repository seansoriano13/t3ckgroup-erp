/**
 * Draft Commission Releases (#1615): who makes one, which SORs join and leave it, that an SOR is never
 * on two, the line actions, and that only the full view reads a release.
 *
 * dealOwner owns every SOR, head is its Sales Director, and dealOwner also holds the Operations
 * Position, so one person has two shares. checkByTwo is on the Commission Management list.
 *
 * A 125,000 SOR signed 2026-02-10 has a pool of 125000 / 1.12 * 0.92 * 1% = 1026.79.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { makeSor } from "./support/rows.js"
import { ok, useCommissionSetup } from "./support/commission.js"

const svc = () => serviceClient()
const LIST = "commission_management"
const TICKS = ["full_collection", "finance_validation", "project_completion", "hr_clearance"]

let restore
let driverId
const made = []

const call = async (key, fn, args) => (await clientFor(key)).rpc(fn, args)
const create = (key, kind = "may", year = 2026) => call(key, "commission_create_release", { p_kind: kind, p_year: year })
const made1 = async (kind, year) => {
    const { data, error } = await create("superAdmin", kind, year)
    expect(error).toBeNull()
    return data
}
const approve = (id) => sql().query("update public.commission_releases set status = 'approved' where id = $1", [id])
const release = async (id, key = "superAdmin") => {
    const { data, error } = await call(key, "commission_release", { p_release_id: id })
    expect(error).toBeNull()
    return data
}
const lineOf = async (releaseId, sorId) => (await release(releaseId)).lines.find((l) => l.opportunityId === sorId)
const statusOf = async (releaseId, sorId) => (await lineOf(releaseId, sorId))?.status
const personOf = (line, id) => line.people.find((p) => p.employee.id === id)
const adjust = (key, lineId, employeeId, percent, reason = "Missed quota") =>
    call(key, "commission_set_adjustment", { p_line_id: lineId, p_employee_id: employeeId, p_percent: percent, p_reason: reason })
const aside = (key, lineId, how, reason = "Waiting for papers") =>
    call(key, "commission_set_line_aside", { p_line_id: lineId, p_how: how, p_reason: reason })
const tick = (condition, sorId, collectedOn = "2026-03-05") =>
    call("superAdmin", "commission_tick_condition", {
        p_opportunity_id: sorId,
        p_condition: condition,
        p_collected_on: condition === "full_collection" ? collectedOn : null,
    })
const tickAll = async (sorId, collectedOn) => {
    for (const c of TICKS) expect((await tick(c, sorId, collectedOn)).error).toBeNull()
}
const undo = async (condition, sorId, reason = "Wrong SOR") =>
    expect((await call("superAdmin", "commission_undo_condition", { p_opportunity_id: sorId, p_condition: condition, p_reason: reason })).error).toBeNull()
const update = (id, values) => ok(svc().from("sales_opportunities").update(values).eq("id", id), "sor")

async function sor(values = {}) {
    const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, salesDirectorId: ids.head })
    await update(id, { project_type: "SSP", contract_date: "2026-02-10", ...values })
    made.push(id)
    return id
}
async function readySor(values, collectedOn) {
    const id = await sor(values)
    await tickAll(id, collectedOn)
    return id
}
const clearReleases = () => sql().query("delete from public.commission_releases")

beforeAll(async () => {
    await ensureCastLoaded()
    restore = await useCommissionSetup()
    const { id: operations } = await ok(svc().from("commission_departments").select("id").eq("key", "operations").single(), "operations")
    driverId = (await ok(svc().from("commission_positions").insert({ department_id: operations, name: "Driver", allocation_percent: 100 }).select("id").single(), "driver")).id
    await ok(svc().from("commission_position_holders").insert({ position_id: driverId, employee_id: ids.dealOwner }), "holder")
    await ok(svc().from("ipas_signer_lists").insert({ list_key: LIST, employee_id: ids.checkByTwo }), "management")
})

beforeEach(async () => {
    await clearReleases()
    await sql().query("delete from public.commission_release_conditions")
})

afterAll(async () => {
    await clearReleases()
    await svc().from("sales_opportunities").delete().in("id", made)
    await svc().from("ipas_signer_lists").delete().eq("list_key", LIST)
    await restore()
})

describe("making a release", () => {
    it("is for a Super Admin or the Commission Management list only", async () => {
        for (const key of ["ordinary", "dealOwner", "head", "hr", "finance", "logistics"]) {
            expect((await create(key)).error?.code, key).toBe("42501")
        }
        expect((await create("checkByTwo")).error).toBeNull()
        await clearReleases()
        expect((await create("superAdmin")).error).toBeNull()
    })

    it("has the cycle and usual cut-off of its kind, and keeps who made it", async () => {
        const cases = [
            ["may", 2027, "2026-10-01", "2027-03-31", "2027-04-30"],
            ["november", 2026, "2026-04-01", "2026-09-30", "2026-10-31"],
            ["catch_up", null, null, "2026-12-31", "2026-12-31"],
        ]
        for (const [kind, year, coverageStart, coverageEnd, collectionCutoff] of cases) {
            const id = await made1(kind, year)
            expect(await release(id)).toMatchObject({
                kind, year: year ?? 2026, status: "draft", coverageStart, coverageEnd, collectionCutoff, cutoffChanges: [], createdBy: { id: ids.superAdmin },
            })
            await approve(id)
        }
    })

    it("refuses a second Draft, the same kind and year twice, and a second catch-up", async () => {
        const may = await made1("may", 2026)
        expect((await create("superAdmin", "november", 2026)).error?.code).toBe("23505")
        await approve(may)
        expect((await create("superAdmin", "may", 2026)).error?.code).toBe("23505")
        await approve(await made1("catch_up", null))
        expect((await create("superAdmin", "catch_up", 2026)).error?.code).toBe("23505")
        expect((await create("superAdmin", "catch_up", 2027)).error?.code).toBe("22023")
        expect((await create("superAdmin", "june", 2026)).error?.code).toBe("22023")
        expect((await create("superAdmin", "may", null)).error?.code).toBe("22023")
    })

    it("lets one of two simultaneous creates through", async () => {
        const results = await Promise.all([create("superAdmin", "may", 2026), create("checkByTwo", "november", 2026)])
        expect(results.map((r) => r.error?.code ?? "ok").sort()).toEqual(["23505", "ok"])
    })

    it("holds one Draft in the database itself", async () => {
        await made1("may", 2026)
        const { error } = await svc().from("commission_releases").insert({ kind: "november", year: 2026, coverage_end: "2026-09-30", collection_cutoff: "2026-10-31", created_by: ids.superAdmin })
        expect(error?.code).toBe("23505")
    })
})

describe("joining the Draft", () => {
    it("takes every ready SOR collected by the cut-off", async () => {
        const inside = await readySor({}, "2026-04-30")
        const earlier = await readySor({}, "2025-06-01")
        const later = await readySor({}, "2026-05-01")
        const notReady = await sor()
        await tick("full_collection", notReady)
        const id = await made1("may", 2026)
        expect(await statusOf(id, inside)).toBe("in_release")
        expect(await statusOf(id, earlier)).toBe("in_release")
        expect(await statusOf(id, later)).toBeUndefined()
        expect(await statusOf(id, notReady)).toBeUndefined()
    })

    it("takes an SOR that becomes ready later, unless it was collected after the cut-off", async () => {
        const id = await made1("may", 2026)
        const later = await readySor({}, "2026-05-01")
        const ready = await readySor()
        expect(await statusOf(id, ready)).toBe("in_release")
        expect(await statusOf(id, later)).toBeUndefined()
    })

    it("does not miss an SOR ticked while the release is being made", async () => {
        for (let i = 0; i < 4; i += 1) {
            const id = await sor()
            for (const c of TICKS.slice(0, 3)) await tick(c, id)
            const [releaseId] = await Promise.all([made1("may", 2026), tick("hr_clearance", id)])
            expect(await statusOf(releaseId, id)).toBe("in_release")
            await clearReleases()
        }
    })

    it("leaves when a Release Condition is undone, and comes back with its adjustment", async () => {
        const sorId = await readySor()
        const id = await made1("may", 2026)
        const line = await lineOf(id, sorId)
        expect((await adjust("superAdmin", line.id, ids.head, 25)).error).toBeNull()
        await undo("hr_clearance", sorId, "Not cleared yet")
        expect(await statusOf(id, sorId)).toBeUndefined()
        const left = await sql().query("select reason, actor_id from public.commission_release_events where action = 'left'")
        expect(left.rows).toEqual([{ reason: "Not cleared yet", actor_id: ids.superAdmin }])
        await tick("hr_clearance", sorId)
        expect(personOf(await lineOf(id, sorId), ids.head).adjustment).toMatchObject({ percent: 25, reason: "Missed quota" })
    })

    it("follows changes to the SOR itself, without stopping the save", async () => {
        const id = await made1("may", 2026)
        const changes = [
            [{ contract_date: null }, { contract_date: "2026-02-10" }],
            [{ expected_value: 0 }, { expected_value: 125000 }],
            [{ is_deleted: true }, { is_deleted: false }],
            [{ is_retail: true }, { is_retail: false }],
            [{ is_scratch: true }, { is_scratch: false }],
            [{ status: "CLOSED_LOST", sales_reference: "S01615" }, { status: "LEAD" }],
        ]
        const sorId = await readySor()
        for (const [off, on] of changes) {
            await update(sorId, off)
            expect(await statusOf(id, sorId), JSON.stringify(off)).toBeUndefined()
            await update(sorId, on)
            expect(await statusOf(id, sorId), JSON.stringify(on)).toBe("in_release")
        }
        await update(sorId, { project_title: "Renamed" })
        expect(await statusOf(id, sorId)).toBe("in_release")
    })

    it("never puts an SOR on two releases", async () => {
        const sorId = await readySor()
        const may = await made1("may", 2026)
        await approve(may)
        const november = await made1("november", 2026)
        expect(await statusOf(november, sorId)).toBeUndefined()
        await update(sorId, { expected_value: 130000 })
        expect(await statusOf(november, sorId)).toBeUndefined()
        const { error } = await svc().from("commission_release_lines").insert({ release_id: november, opportunity_id: sorId })
        expect(error?.code).toBe("23505")
    })
})

describe("a line's figures", () => {
    it("shows every person's shares, the pool and what nobody is named for", async () => {
        const sorId = await readySor()
        const line = await lineOf(await made1("may", 2026), sorId)
        expect(line.contractValue).toBe(125000)
        expect(line.commissionPool).toBeCloseTo(1026.79, 2)
        const owner = personOf(line, ids.dealOwner)
        expect(owner.parts.map((p) => p.role ?? p.position)).toEqual(["deal_owner", "Driver"])
        // 80% of Sales' half, and all of Operations' quarter.
        expect(owner.amount).toBeCloseTo(410.71 + 256.7, 1)
        expect(owner.releaseAmount).toBeCloseTo(owner.amount, 6)
        expect(personOf(line, ids.head).amount).toBeCloseTo(102.68, 2)
        expect(line.releaseAmount).toBeCloseTo(770.09, 2)
        expect(line.keptByCompany).toBe(0)
        expect(line.unassignedAmount).toBeCloseTo(1026.79 - 770.09, 2)
    })
})

describe("a line with every percentage assigned", () => {
    it("shows nothing as Not assigned when the difference is only rounding", async () => {
        const sorId = await readySor()
        const departments = await ok(svc().from("commission_departments").select("id, key"), "departments")
        expect((await call("superAdmin", "commission_set_sor_departments", {
            p_opportunity_id: sorId,
            p_allocations: departments.map((d) => ({ departmentId: d.id, percent: d.key === "sales" || d.key === "operations" ? 50 : 0 })),
        })).error).toBeNull()
        // Someone else as the Driver, so three people are each rounded.
        expect((await call("superAdmin", "commission_set_position_holders", {
            p_position_id: driverId, p_holders: [{ employeeId: ids.technical }], p_opportunity_id: sorId,
        })).error).toBeNull()
        const id = await made1("may", 2026)
        // 410.71 + 102.68 + 513.39 = 1,026.78 of a 1,026.79 pool.
        expect((await lineOf(id, sorId)).unassignedAmount).toBe(0)
        // A share nobody is named for still shows.
        await update(sorId, { sales_director_id: null })
        expect((await lineOf(id, sorId)).unassignedAmount).toBeCloseTo(102.68, 1)
    })
})

describe("holding a line back", () => {
    it("carries its Commission Adjustments onto the next Draft, with history", async () => {
        const sorId = await readySor()
        const first = await made1("may", 2026)
        const { id: lineId } = await lineOf(first, sorId)
        expect((await adjust("checkByTwo", lineId, ids.dealOwner, 40)).error).toBeNull()
        expect((await adjust("superAdmin", lineId, ids.head, 10, "Late papers")).error).toBeNull()
        const before = await lineOf(first, sorId)
        expect((await aside("checkByTwo", lineId, "held_back")).error).toBeNull()
        await approve(first)

        const next = await lineOf(await made1("november", 2026), sorId)
        for (const key of [ids.dealOwner, ids.head]) {
            expect(personOf(next, key).adjustment).toEqual(personOf(before, key).adjustment)
            expect(personOf(next, key).releaseAmount).toBe(personOf(before, key).releaseAmount)
        }
        expect(next.history.map((h) => h.action)).toEqual(["joined", "adjustment_carried", "adjustment_carried"])
        expect(next.history.find((h) => h.detail?.employeeId === ids.head)).toMatchObject({
            reason: "Late papers", detail: { percent: 10, setBy: ids.superAdmin },
        })
    })

    it("carries them when the SOR joins the next Draft later, and nothing from a line that was never held", async () => {
        const held = await readySor()
        const other = await readySor()
        const first = await made1("may", 2026)
        for (const sorId of [held, other]) {
            expect((await adjust("checkByTwo", (await lineOf(first, sorId)).id, ids.head, 25)).error).toBeNull()
        }
        expect((await aside("checkByTwo", (await lineOf(first, held)).id, "held_back")).error).toBeNull()
        await undo("hr_clearance", held)
        await undo("hr_clearance", other)
        await approve(first)
        const second = await made1("november", 2026)
        expect((await tick("hr_clearance", held)).error).toBeNull()
        expect((await tick("hr_clearance", other)).error).toBeNull()
        expect(personOf(await lineOf(second, held), ids.head).adjustment).toMatchObject({ percent: 25 })
        expect(personOf(await lineOf(second, other), ids.head).adjustment).toBeNull()
    })
})

describe("Commission Adjustment", () => {
    it("lowers only that person's amount; the company keeps the rest", async () => {
        const sorId = await readySor()
        const id = await made1("may", 2026)
        const before = await lineOf(id, sorId)
        expect((await adjust("checkByTwo", before.id, ids.dealOwner, 40)).error).toBeNull()
        const after = await lineOf(id, sorId)
        const owner = personOf(after, ids.dealOwner)
        expect(owner.adjustment).toMatchObject({ percent: 40, reason: "Missed quota", by: { id: ids.checkByTwo } })
        expect(owner.adjustment.at).toBeTruthy()
        expect(owner.releaseAmount).toBeCloseTo(owner.amount * 0.6, 2) // to the centavo (#1618)
        expect(personOf(after, ids.head).releaseAmount).toBeCloseTo(102.68, 2)
        expect(after.keptByCompany).toBeCloseTo(owner.amount * 0.4, 2)
        expect(after.releaseAmount).toBeCloseTo(before.releaseAmount - owner.amount * 0.4, 2)
        expect(after.unassignedAmount).toBeCloseTo(before.unassignedAmount, 6)
    })

    it("is changed or removed with who and when kept", async () => {
        const sorId = await readySor()
        const id = await made1("may", 2026)
        const { id: lineId } = await lineOf(id, sorId)
        await adjust("superAdmin", lineId, ids.head, 10, "First")
        await adjust("checkByTwo", lineId, ids.head, 0, "Second")
        expect((await adjust("superAdmin", lineId, ids.head, null, "Cleared")).error).toBeNull()
        const line = await lineOf(id, sorId)
        expect(personOf(line, ids.head).adjustment).toBeNull()
        const history = line.history.filter((h) => h.action.startsWith("adjustment"))
        expect(history.map((h) => [h.by.id, h.detail.oldPercent, h.detail.newPercent, h.reason])).toEqual([
            [ids.superAdmin, null, 10, "First"],
            [ids.checkByTwo, 10, 0, "Second"],
            [ids.superAdmin, 0, null, "Cleared"],
        ])
        expect(history.every((h) => h.at)).toBe(true)
    })

    it("needs a reason, 0 to 100 percent, and a person with a share", async () => {
        const sorId = await readySor()
        const { id: lineId } = await lineOf(await made1("may", 2026), sorId)
        expect((await adjust("superAdmin", lineId, ids.head, 10, "  ")).error?.code).toBe("22023")
        expect((await adjust("superAdmin", lineId, ids.head, 101)).error?.code).toBe("22023")
        expect((await adjust("superAdmin", lineId, ids.head, -1)).error?.code).toBe("22023")
        expect((await adjust("superAdmin", lineId, ids.ordinary, 10)).error?.code).toBe("22023")
        expect((await adjust("superAdmin", lineId, ids.head, null)).error?.code).toBe("P0002")
        expect((await adjust("superAdmin", lineId, ids.head, 100)).error).toBeNull()
    })

    it("and the other line actions are for a Super Admin or the list, on a Draft", async () => {
        const sorId = await readySor()
        const id = await made1("may", 2026)
        const { id: lineId } = await lineOf(id, sorId)
        for (const key of ["ordinary", "dealOwner", "head", "hr", "finance"]) {
            expect((await adjust(key, lineId, ids.head, 10)).error?.code, key).toBe("42501")
            expect((await aside(key, lineId, "held_back")).error?.code, key).toBe("42501")
        }
        await approve(id)
        expect((await adjust("superAdmin", lineId, ids.head, 10)).error?.code).toBe("AP409")
        expect((await aside("superAdmin", lineId, "paid_outside")).error?.code).toBe("AP409")
    })
})

describe("holding back and paid outside the app", () => {
    it("needs a reason and a known way out", async () => {
        const sorId = await readySor()
        const { id: lineId } = await lineOf(await made1("may", 2026), sorId)
        expect((await aside("superAdmin", lineId, "held_back", " ")).error?.code).toBe("22023")
        expect((await aside("superAdmin", lineId, "removed")).error?.code).toBe("22023")
    })

    it("moves a held-back SOR to the next Draft, never back to the one it left", async () => {
        const sorId = await readySor()
        const may = await made1("may", 2026)
        const { id: lineId } = await lineOf(may, sorId)
        expect((await aside("checkByTwo", lineId, "held_back")).error).toBeNull()
        const held = await lineOf(may, sorId)
        expect(held).toMatchObject({ status: "held_back", reason: "Waiting for papers", actedBy: { id: ids.checkByTwo } })
        expect(held.actedAt).toBeTruthy()
        expect(held).not.toHaveProperty("people")
        await undo("finance_validation", sorId)
        await tick("finance_validation", sorId)
        await update(sorId, { expected_value: 130000 })
        expect(await statusOf(may, sorId)).toBe("held_back")
        await approve(may)
        const november = await made1("november", 2026)
        expect(await statusOf(november, sorId)).toBe("in_release")
        expect(await statusOf(may, sorId)).toBe("held_back")
    })

    it("never releases a line paid outside the app", async () => {
        const sorId = await readySor()
        const may = await made1("may", 2026)
        const { id: lineId } = await lineOf(may, sorId)
        expect((await aside("superAdmin", lineId, "paid_outside", "Paid by check in March")).error).toBeNull()
        await undo("full_collection", sorId)
        await tick("full_collection", sorId)
        expect(await statusOf(may, sorId)).toBe("paid_outside")
        await approve(may)
        expect(await statusOf(await made1("november", 2026), sorId)).toBeUndefined()
    })
})

describe("reading", () => {
    it("is for the full view only", async () => {
        await readySor()
        const id = await made1("may", 2026)
        expect((await release(id, "finance")).canManage).toBe(false)
        expect((await release(id, "checkByTwo")).canManage).toBe(true)
        for (const key of ["ordinary", "dealOwner", "head", "hr", "logistics"]) {
            expect((await call(key, "commission_release", { p_release_id: id })).error?.code, key).toBe("42501")
            expect((await call(key, "commission_releases", {})).data, key).toEqual({ canSee: false, canManage: false, releases: [] })
        }
        const list = (await call("finance", "commission_releases", {})).data
        expect(list).toMatchObject({ canSee: true, canManage: false, releases: [{ id, lineCount: expect.any(Number) }] })
    })

    it("gives the tables to nobody and the functions to nobody signed out", async () => {
        const client = await clientFor("superAdmin")
        for (const table of ["commission_releases", "commission_release_lines", "commission_release_adjustments", "commission_release_events"]) {
            expect((await client.from(table).select("*")).error?.code, table).toBe("42501")
        }
        for (const fn of ["commission_create_release", "commission_set_adjustment", "commission_set_line_aside", "commission_releases", "commission_release"]) {
            expect((await anonymousClient().rpc(fn, {})).error, fn).not.toBeNull()
        }
    })
})
