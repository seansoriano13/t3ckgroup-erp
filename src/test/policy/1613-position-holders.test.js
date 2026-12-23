/**
 * Position Holders and per-SOR overrides (#1613).
 *
 * One SSP SOR of 125,000 with a Pool rate of 1%: revenue 102,678.571428...,
 * pool 1,026.785714...; Operations 25% = 256.70; its "Warehouse" position 40% =
 * 102.68; "Driver" 40% = 102.68; the Department Reserve Fund 20%.
 * technical and logistics hold positions; they are named on no SOR.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { makeSor } from "./support/rows.js"
import { ok, useCommissionSetup } from "./support/commission.js"

const svc = () => serviceClient()
const LIST = "commission_management"

let restore
let sorId
let otherSorId
const departments = {}
const positions = {}

const call = async (key, fn, args) => (await clientFor(key)).rpc(fn, args)
const setHolders = (key, position, holders, opportunityId = null) =>
    call(key, "commission_set_position_holders", { p_position_id: positions[position], p_holders: holders, p_opportunity_id: opportunityId })
const setDepartments = (key, percents, id = sorId) =>
    call(key, "commission_set_sor_departments", {
        p_opportunity_id: id,
        p_allocations: Object.entries(percents).map(([k, percent]) => ({ departmentId: departments[k], percent })),
    })
const holder = (key, percent = null) => ({ employeeId: ids[key], percent })
const breakdown = async (key, id = sorId) => {
    const { data, error } = await call(key, "commission_sor_breakdown", { p_opportunity_id: id })
    expect(error).toBeNull()
    return data
}
const dashboard = async (key) => {
    const { data, error } = await call(key, "commission_dashboard", { p_scope: "REALIZED" })
    expect(error).toBeNull()
    return data
}
const positionOf = (data, name) => data.departmentShares.flatMap((d) => d.positions ?? []).find((p) => p.name === name)
const amounts = (position) => position.holders.map((h) => [h.employee.id, Math.round(h.amount * 100) / 100])
const objectsIn = (value) => (value && typeof value === "object" ? [value, ...Object.values(value).flatMap(objectsIn)] : [])
const logRows = async (filter = {}) => {
    let query = svc().from("commission_change_log").select("*").order("created_at")
    for (const [column, value] of Object.entries(filter)) query = query.eq(column, value)
    return ok(query, "log")
}

const clearSets = async () => {
    await ok(svc().from("commission_position_holders").delete().not("id", "is", null), "holders")
    await ok(svc().from("commission_sor_departments").delete().not("opportunity_id", "is", null), "overrides")
    await ok(svc().from("commission_change_log").delete().not("id", "is", null), "log")
}

beforeAll(async () => {
    await ensureCastLoaded()
    restore = await useCommissionSetup()
    for (const d of await ok(svc().from("commission_departments").select("id, key"), "departments")) departments[d.key] = d.id
    for (const [key, department, percent] of [
        ["Warehouse", "operations", 40],
        ["Driver", "operations", 40],
        ["Department Reserve Fund", "operations", 20],
        ["HR Officer", "human_resources", 100],
        ["Sales Admin", "sales", 100],
    ]) {
        const row = await ok(
            svc().from("commission_positions").insert({ department_id: departments[department], name: key, allocation_percent: percent }).select("id").single(),
            key,
        )
        positions[key] = row.id
    }
    await ok(svc().from("ipas_signer_lists").insert({ list_key: LIST, employee_id: ids.checkByTwo }), "management")
    const sor = async () => {
        const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, salesDirectorId: ids.head })
        await ok(svc().from("sales_opportunities").update({ project_type: "SSP", contract_date: "2026-02-10" }).eq("id", id), "sor")
        return id
    }
    sorId = await sor()
    otherSorId = await sor()
})

beforeEach(clearSets)

afterAll(async () => {
    await svc().from("sales_opportunities").delete().in("id", [sorId, otherSorId])
    await svc().from("ipas_signer_lists").delete().eq("list_key", LIST)
    await restore()
    await clearSets()
})

describe("company Position Holders", () => {
    it("are changed by a Super Admin only", async () => {
        expect((await setHolders("superAdmin", "Warehouse", [holder("technical")])).error).toBeNull()
        for (const key of ["checkByTwo", "finance", "hr", "head", "technical"]) {
            expect((await setHolders(key, "Warehouse", [holder(key)])).error?.code, key).toBe("42501")
            const client = await clientFor(key)
            expect((await client.from("commission_position_holders").insert({ position_id: positions.Driver, employee_id: ids[key] })).error, key).toBeTruthy()
            await client.from("commission_position_holders").delete().eq("position_id", positions.Warehouse)
        }
        const rows = await ok(svc().from("commission_position_holders").select("employee_id"), "holders")
        expect(rows).toEqual([{ employee_id: ids.technical }])
        expect((await setHolders("superAdmin", "Warehouse", [])).error).toBeNull()
        expect(await ok(svc().from("commission_position_holders").select("id"), "holders")).toEqual([])
    })

    it("split a Position evenly, or by typed percentages that add up to 100", async () => {
        await setHolders("superAdmin", "Warehouse", [holder("technical"), holder("logistics")])
        let warehouse = positionOf(await breakdown("superAdmin"), "Warehouse")
        expect(amounts(warehouse).map(([, a]) => a)).toEqual([51.34, 51.34])
        expect(warehouse.unattributedPercent).toBe(0)

        await setHolders("superAdmin", "Warehouse", [holder("technical", 75), holder("logistics", 25)])
        warehouse = positionOf(await breakdown("superAdmin"), "Warehouse")
        expect(Object.fromEntries(amounts(warehouse))).toEqual({ [ids.technical]: 77.01, [ids.logistics]: 25.67 })

        for (const holders of [
            [holder("technical", 60), holder("logistics", 30)],
            [holder("technical", 100), holder("logistics")],
            [holder("technical", 120), holder("logistics", -20)],
            [holder("technical"), holder("technical")],
            [holder("deleted")],
        ]) {
            expect((await setHolders("superAdmin", "Warehouse", holders)).error?.code, JSON.stringify(holders)).toBe("22023")
        }
        expect(positionOf(await breakdown("superAdmin"), "Warehouse").holders).toHaveLength(2)
    })

    it("leave a Position with none unattributed; the Department Reserve Fund and Sales take none", async () => {
        const data = await breakdown("superAdmin")
        expect(positionOf(data, "Driver")).toMatchObject({ holders: [], unattributedPercent: 100, isFund: false })
        expect(positionOf(data, "Driver").amount).toBeCloseTo(102.68, 2)
        expect(positionOf(data, "Department Reserve Fund")).toMatchObject({ holders: [], unattributedPercent: 0, isFund: true })
        expect((await setHolders("superAdmin", "Department Reserve Fund", [holder("technical")])).error?.code).toBe("22023")
        expect((await setHolders("superAdmin", "Sales Admin", [holder("technical")])).error?.code).toBe("22023")
    })

    it("show on every SOR, and each holder sees their own amount only", async () => {
        await setHolders("superAdmin", "Warehouse", [holder("technical"), holder("logistics")])
        const data = await dashboard("technical")
        expect(data.fullView).toBe(false)
        expect(data.dealLedger.map((d) => d.id)).toEqual(expect.arrayContaining([sorId, otherSorId]))
        const deal = data.dealLedger.find((d) => d.id === sorId)
        expect(deal.positionShares).toEqual([
            expect.objectContaining({ position: "Warehouse", department: "Operations", percent: 50, positionPercent: 40 }),
        ])
        expect(deal.positionShares[0].amount).toBeCloseTo(51.34, 2)

        const one = await breakdown("technical")
        for (const payload of [data, one]) {
            for (const object of objectsIn(payload)) {
                for (const hidden of ["contractValue", "commissionPool", "commissionableRevenue", "totalCommissionPool"]) {
                    expect(object).not.toHaveProperty(hidden)
                }
                // Their own share, and since #1903 their department's total.
                if ("amount" in object) expect([ids.technical, "Operations"]).toContain(object.employee?.id ?? object.name)
            }
        }
        expect(positionOf(one, "Warehouse").holders.map((h) => h.percent)).toEqual([50, 50])
        // Someone who holds nothing still sees nothing.
        expect((await dashboard("ordinary")).dealLedger).toEqual([])
    })

    it("still show the share of a deleted employee as theirs, and give it to nobody else", async () => {
        await setHolders("superAdmin", "Warehouse", [holder("technical"), holder("logistics")])
        await ok(svc().from("employees").update({ is_deleted: true }).eq("id", ids.logistics), "delete")
        try {
            const shares = amounts(positionOf(await breakdown("superAdmin"), "Warehouse"))
            expect(shares.sort()).toEqual([[ids.logistics, 51.34], [ids.technical, 51.34]].sort())
        } finally {
            await ok(svc().from("employees").update({ is_deleted: false }).eq("id", ids.logistics), "restore")
        }
    })

    it("go with a deleted Position, and the history says so", async () => {
        const spare = await ok(
            svc().from("commission_positions").insert({ department_id: departments.operations, name: "Spare", allocation_percent: 0 }).select("id").single(),
            "spare",
        )
        positions.Spare = spare.id
        await setHolders("superAdmin", "Spare", [holder("technical")])
        const client = await clientFor("superAdmin")
        expect((await client.from("commission_positions").delete().eq("id", spare.id)).error).toBeNull()
        const rows = await logRows({ position_id: spare.id })
        expect(rows.at(-1)).toMatchObject({ label: "Operations: Spare", actor_id: ids.superAdmin, new_value: [] })
        expect(rows.at(-1).old_value).toEqual([expect.objectContaining({ employeeId: ids.technical })])
        expect((await dashboard("technical")).dealLedger).toEqual([])
    })
})

describe("an SOR's own set", () => {
    const OWN = { sales: 40, operations: 45, administration: 5, human_resources: 5, finance_accounting: 5 }

    it("is set by a Super Admin or the Commission Management list", async () => {
        for (const key of ["superAdmin", "checkByTwo"]) {
            expect((await setDepartments(key, OWN)).error, key).toBeNull()
            expect((await setHolders(key, "Driver", [holder("logistics")], sorId)).error, key).toBeNull()
        }
        for (const key of ["finance", "hr", "head", "dealOwner", "technical"]) {
            expect((await setDepartments(key, OWN)).error?.code, key).toBe("42501")
            expect((await setHolders(key, "Driver", [holder("technical")], sorId)).error?.code, key).toBe("42501")
            const client = await clientFor(key)
            await client.from("commission_sor_departments").delete().eq("opportunity_id", sorId)
        }
        expect(await ok(svc().from("commission_sor_departments").select("percent"), "rows")).toHaveLength(5)
    })

    it("must add up to 100, with every Department", async () => {
        expect((await setDepartments("superAdmin", { ...OWN, sales: 30 })).error?.code).toBe("22023")
        expect((await setDepartments("superAdmin", { sales: 100 })).error?.code).toBe("22023")
        expect(await ok(svc().from("commission_sor_departments").select("percent"), "rows")).toEqual([])
    })

    it("changes only that SOR's figures, is marked, and clears back to the company set", async () => {
        await setDepartments("superAdmin", OWN)
        const own = await breakdown("superAdmin")
        expect(own.usesOwnDepartments).toBe(true)
        expect(own.salesShareAmount).toBeCloseTo(410.71, 2)
        expect(own.departmentShares.find((d) => d.name === "Operations").amount).toBeCloseTo(462.05, 2)
        expect(positionOf(own, "Warehouse").amount).toBeCloseTo(184.82, 2)

        const other = await breakdown("superAdmin", otherSorId)
        expect(other.usesOwnDepartments).toBe(false)
        expect(other.salesShareAmount).toBeCloseTo(513.39, 2)

        const data = await dashboard("superAdmin")
        const totals = Object.fromEntries(data.departmentTotals.map((d) => [d.name, d.amount]))
        const summed = data.dealLedger.reduce((sum, d) => sum + d.departmentShares.find((x) => x.name === "Operations").amount, 0)
        expect(totals.Operations).toBeCloseTo(summed, 6)

        expect((await setDepartments("superAdmin", {})).error).toBeNull()
        const cleared = await breakdown("superAdmin")
        expect(cleared.usesOwnDepartments).toBe(false)
        expect(cleared.salesShareAmount).toBeCloseTo(513.39, 2)
    })

    it("replaces the company holders for that Position on that SOR only", async () => {
        await setHolders("superAdmin", "Warehouse", [holder("technical")])
        await setHolders("superAdmin", "Driver", [holder("technical")])
        await setHolders("superAdmin", "Warehouse", [holder("logistics")], sorId)

        const own = await breakdown("superAdmin")
        expect(own.usesOwnHolders).toBe(true)
        expect(positionOf(own, "Warehouse")).toMatchObject({ ownSet: true })
        expect(amounts(positionOf(own, "Warehouse"))).toEqual([[ids.logistics, 102.68]])
        expect(amounts(positionOf(own, "Driver"))).toEqual([[ids.technical, 102.68]])
        const other = await breakdown("superAdmin", otherSorId)
        expect(other.usesOwnHolders).toBe(false)
        expect(amounts(positionOf(other, "Warehouse"))).toEqual([[ids.technical, 102.68]])

        const mine = (await dashboard("technical")).dealLedger
        expect(mine.find((d) => d.id === sorId).positionShares.map((s) => s.position)).toEqual(["Driver"])
        expect(mine.find((d) => d.id === otherSorId).positionShares.map((s) => s.position)).toEqual(["Driver", "Warehouse"])
        // Named on one SOR's own set only: that SOR alone.
        expect((await dashboard("logistics")).dealLedger.map((d) => d.id)).toEqual([sorId])
        expect((await breakdown("logistics")).fullView).toBe(false)

        await setHolders("superAdmin", "Warehouse", [], sorId)
        expect((await dashboard("logistics")).dealLedger).toEqual([])
    })
})

describe("history", () => {
    it("keeps who, when, and the old and new values, with no peso amount", async () => {
        await setHolders("superAdmin", "Warehouse", [holder("technical")])
        await setHolders("superAdmin", "Warehouse", [holder("logistics")])
        await setHolders("superAdmin", "Warehouse", [holder("logistics")])
        await setDepartments("checkByTwo", { sales: 50, operations: 25, administration: 15, human_resources: 5, finance_accounting: 5 })

        const rows = await logRows()
        expect(rows).toHaveLength(3)
        expect(rows[1]).toMatchObject({ subject: "position_holders", actor_id: ids.superAdmin, opportunity_id: null, label: "Operations: Warehouse" })
        expect(rows[1].old_value).toEqual([expect.objectContaining({ employeeId: ids.technical, percent: null })])
        expect(rows[1].new_value).toEqual([expect.objectContaining({ employeeId: ids.logistics })])
        expect(rows[1].created_at).toBeTruthy()
        expect(rows[2]).toMatchObject({ subject: "sor_departments", actor_id: ids.checkByTwo, opportunity_id: sorId, old_value: [] })
        expect(rows[2].new_value).toHaveLength(5)
        for (const object of objectsIn(rows)) expect(object).not.toHaveProperty("amount")
    })

    it("is read by the full view only, and written by nobody directly", async () => {
        await setHolders("superAdmin", "Warehouse", [holder("technical")])
        for (const [key, count] of [["superAdmin", 1], ["finance", 1], ["checkByTwo", 1], ["technical", 0], ["hr", 0], ["head", 0]]) {
            const client = await clientFor(key)
            expect(await ok(client.from("commission_change_log").select("id"), key), key).toHaveLength(count)
            expect((await client.from("commission_change_log").insert({ subject: "sor_departments", label: "x", old_value: [], new_value: [] })).error, key).toBeTruthy()
            expect((await client.from("commission_change_log").delete().not("id", "is", null)).error, key).toBeTruthy()
        }
        const { rows } = await sql().query("select has_table_privilege('anon', 'public.commission_change_log', 'select') as can")
        expect(rows[0].can).toBe(false)
    })
})
