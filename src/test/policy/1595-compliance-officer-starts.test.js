/**
 * The Compliance Officer starts as the Compliance Officer Position Holder (#1595, spec #1579).
 * 20270206151000_1595_compliance_officer_starts_as_holder.sql
 *
 *   ipasSigner, warehouse   Admin sub-department: may be named
 *   logistics               not Admin: may hold the Position, never named
 *   dealOwner               opens the S0 Evaluations
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest"
import { addDays, format } from "date-fns"
import { manilaToday, parseManilaDate } from "@/lib/manilaDate"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { makeSor } from "./support/rows.js"
import { ok, useCommissionSetup } from "./support/commission.js"
import { purgeCostingMatrices, purgeCostingForSors } from "./support/costing.js"

const svc = () => serviceClient()
const NOTICE = "COSTING_COMPLIANCE_OFFICER_NAMED"
const ADMINS = ["ipasSigner", "warehouse"]
const day = (offset) => format(addDays(parseManilaDate(manilaToday()), offset), "yyyy-MM-dd")

let restore, positionId
const before = {}
const sors = []
const standalone = []

const holder = (key, startsOn = null, endsOn = null) => ({ employeeId: ids[key], percent: null, startsOn, endsOn })
const setHolders = async (holders, opportunityId = null) =>
    ok((await clientFor("superAdmin")).rpc("commission_set_position_holders", { p_position_id: positionId, p_holders: holders, p_opportunity_id: opportunityId }), "holders")
const newSor = async () => {
    const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
    sors.push(id)
    return id
}
const open = async (sor) => ok(svc().rpc("costing_open_matrix", { p_opportunity_id: sor }), "open")
const officerOf = async (matrix) =>
    (await ok(svc().from("costing_matrices").select("compliance_officer_id").eq("id", matrix).single(), "matrix")).compliance_officer_id
const openedWith = async (holders) => {
    await setHolders(holders)
    return officerOf(await open(await newSor()))
}
const notices = async (sor) => ok(svc().from("notifications").select("recipient_id").eq("type", NOTICE).eq("reference_id", sor), "notices")

beforeAll(async () => {
    await ensureCastLoaded()
    for (const key of ADMINS) {
        before[key] = (await ok(svc().from("employees").select("sub_department").eq("id", ids[key]).single(), "employee")).sub_department
        await ok(svc().from("employees").update({ sub_department: " Admin " }).eq("id", ids[key]), "Admin")
    }
    restore = await useCommissionSetup()
    const { id: departmentId } = await ok(svc().from("commission_departments").select("id").eq("key", "administration").single(), "department")
    positionId = (await ok(svc().from("commission_positions").insert({ department_id: departmentId, name: " compliance officer ", allocation_percent: 10 }).select("id").single(), "position")).id
})

beforeEach(() => setHolders([]))

afterAll(async () => {
    await purgeCostingForSors(sors)
    if (standalone.length) await purgeCostingMatrices(standalone)
    await svc().from("notifications").delete().eq("type", NOTICE).in("reference_id", sors)
    await svc().from("sales_opportunities").delete().in("id", sors)
    await restore?.()
    for (const key of ADMINS) await svc().from("employees").update({ sub_department: before[key] }).eq("id", ids[key])
})

describe("a new S0 Evaluation", () => {
    it("names the single holder, and tells them once", async () => {
        await setHolders([holder("ipasSigner")])
        const sor = await newSor()
        const matrix = await open(sor)
        expect(await officerOf(matrix)).toBe(ids.ipasSigner)
        expect(await notices(sor)).toEqual([{ recipient_id: ids.ipasSigner }])
    })

    it("keeps the first name in its history", async () => {
        await setHolders([holder("ipasSigner")])
        const matrix = await open(await newSor())
        const added = await ok(svc().from("costing_events").select("detail").eq("matrix_id", matrix).eq("kind", "added").eq("detail->>table", "costing_matrices"), "history")
        expect(added.map((e) => e.detail.values.compliance_officer_id)).toEqual([ids.ipasSigner])
    })

    it("names nobody with no holder", async () => {
        expect(await openedWith([])).toBeNull()
    })

    it("names nobody with several holders, even when only one of them is in Admin", async () => {
        expect(await openedWith([holder("ipasSigner"), holder("warehouse")])).toBeNull()
        expect(await openedWith([holder("ipasSigner"), holder("logistics")])).toBeNull()
    })

    it("counts only who holds the Position today", async () => {
        expect(await openedWith([holder("warehouse", null, day(-1)), holder("ipasSigner", day(0))])).toBe(ids.ipasSigner)
        expect(await openedWith([holder("ipasSigner", day(1))])).toBeNull()
    })

    it("still opens, with nobody named, when the holder is not in Admin", async () => {
        expect(await openedWith([holder("logistics")])).toBeNull()
    })

    it("follows the SOR's own holder over the company one", async () => {
        await setHolders([holder("ipasSigner")])
        const sor = await newSor()
        await setHolders([{ employeeId: ids.warehouse, percent: null }], sor)
        expect(await officerOf(await open(sor))).toBe(ids.warehouse)
    })

    it("can be changed by Sales afterwards", async () => {
        await setHolders([holder("ipasSigner")])
        const matrix = await open(await newSor())
        await ok((await clientFor("dealOwner")).from("costing_matrices").update({ compliance_officer_id: ids.warehouse }).eq("id", matrix).select("id"), "change")
        expect(await officerOf(matrix)).toBe(ids.warehouse)
    })
})

describe("an S0 Evaluation that already exists", () => {
    it("keeps nobody, and keeps the person it has, when it is opened again", async () => {
        const sor = await newSor()
        const matrix = await open(sor)
        await setHolders([holder("ipasSigner")])
        await open(sor)
        expect(await officerOf(matrix)).toBeNull()

        await ok(svc().from("costing_matrices").update({ compliance_officer_id: ids.warehouse }).eq("id", matrix), "name")
        await open(sor)
        expect(await officerOf(matrix)).toBe(ids.warehouse)
    })
})

describe("a standalone S0 Evaluation", () => {
    it("names the holder when it opens, and tells them when it joins an SOR", async () => {
        await setHolders([holder("ipasSigner")])
        const s0 = `S0${Date.now()}`
        const matrix = (await ok(svc().from("costing_matrices").insert({ s0_number: s0, created_by: ids.dealOwner }).select("id").single(), "standalone")).id
        standalone.push(matrix)
        expect(await officerOf(matrix)).toBe(ids.ipasSigner)

        const sor = await newSor()
        await ok(svc().from("costing_matrices").update({ opportunity_id: sor }).eq("id", matrix), "link")
        expect(await notices(sor)).toEqual([{ recipient_id: ids.ipasSigner }])
    })
})

describe("who the picker lists first", () => {
    const listed = async (sor = null) =>
        ok((await clientFor("dealOwner")).rpc("costing_compliance_officer_holders", { p_opportunity_id: sor }), "holders")

    it("gives today's holders, the SOR's own where it has any", async () => {
        await setHolders([holder("ipasSigner"), holder("logistics", null, day(-1))])
        expect(await listed()).toEqual([ids.ipasSigner])
        const sor = await newSor()
        await setHolders([{ employeeId: ids.warehouse, percent: null }], sor)
        expect(await listed(sor)).toEqual([ids.warehouse])
    })

    it("is closed to someone who is not signed in", async () => {
        const { rows } = await sql().query("select has_function_privilege('anon', 'public.costing_compliance_officer_holders(uuid)', 'execute') as anon")
        expect(rows[0].anon).toBe(false)
    })
})
