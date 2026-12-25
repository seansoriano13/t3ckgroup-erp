/**
 * Release Conditions (#1614): who may tick and undo each one, the undo record,
 * when an SOR is ready, and who reads the conditions and the "Not ready yet" list.
 *
 * logistics holds a company Operations Position; technical holds it only on one
 * SOR's own set; neither is named on any SOR.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { makeSor } from "./support/rows.js"
import { ok, useCommissionSetup } from "./support/commission.js"

const svc = () => serviceClient()
const LIST = "commission_management"
const TICKS = ["full_collection", "finance_validation", "project_completion", "hr_clearance"]
const OWNERS = {
    full_collection: "finance",
    finance_validation: "finance",
    project_completion: "logistics",
    hr_clearance: "hr",
}

let restore
let sorId
let ownSetSorId
let driverId
const made = []

const call = async (key, fn, args) => (await clientFor(key)).rpc(fn, args)
const tick = (key, condition, id = sorId, collectedOn = condition === "full_collection" ? "2026-03-05" : null) =>
    call(key, "commission_tick_condition", { p_opportunity_id: id, p_condition: condition, p_collected_on: collectedOn })
const undo = (key, condition, reason, id = sorId) =>
    call(key, "commission_undo_condition", { p_opportunity_id: id, p_condition: condition, p_reason: reason })
const read = async (key, id = sorId) => {
    const { data, error } = await call(key, "commission_sor_conditions", { p_opportunity_id: id })
    expect(error).toBeNull()
    return data
}
const condition = (data, key) => data.conditions.find((c) => c.key === key)
const readiness = (key) => call(key, "commission_release_readiness", {})
const rowOf = async (key, id = sorId) => (await readiness(key)).data.rows.find((r) => r.opportunityId === id)
const tickAll = async (id = sorId) => {
    for (const c of TICKS) expect((await tick("superAdmin", c, id)).error).toBeNull()
}
const update = (id, values) => ok(svc().from("sales_opportunities").update(values).eq("id", id), "sor")

async function sor(values = {}) {
    const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
    await update(id, { project_type: "SSP", contract_date: "2026-02-10", ...values })
    made.push(id)
    return id
}

beforeAll(async () => {
    await ensureCastLoaded()
    restore = await useCommissionSetup()
    const { id: operations } = await ok(svc().from("commission_departments").select("id").eq("key", "operations").single(), "operations")
    driverId = (await ok(svc().from("commission_positions").insert({ department_id: operations, name: "Driver", allocation_percent: 100 }).select("id").single(), "driver")).id
    await ok(svc().from("ipas_signer_lists").insert({ list_key: LIST, employee_id: ids.checkByTwo }), "management")
    sorId = await sor()
    ownSetSorId = await sor()
})

beforeEach(async () => {
    await sql().query("delete from public.commission_release_conditions")
    await ok(svc().from("commission_position_holders").delete().not("id", "is", null), "holders")
    await ok(svc().from("commission_position_holders").insert([
        { position_id: driverId, employee_id: ids.logistics },
        { position_id: driverId, employee_id: ids.technical, opportunity_id: ownSetSorId },
        { position_id: driverId, employee_id: ids.deleted },
    ]), "holders")
})

afterAll(async () => {
    await svc().from("sales_opportunities").delete().in("id", made)
    await svc().from("ipas_signer_lists").delete().eq("list_key", LIST)
    await restore()
})

describe("ticking", () => {
    it("is for each condition's owner or a Super Admin, and nobody else", async () => {
        const everyone = ["ordinary", "dealOwner", "checkByTwo", "finance", "hr", "logistics", "technical"]
        for (const c of TICKS) {
            for (const key of everyone.filter((k) => k !== OWNERS[c])) {
                const { error } = await tick(key, c)
                expect(error?.code, `${key} on ${c}`).toBe("42501")
            }
            expect((await tick(OWNERS[c], c)).error).toBeNull()
        }
        const data = await read("dealOwner")
        for (const c of TICKS) {
            expect(condition(data, c)).toMatchObject({ done: true, by: { id: ids[OWNERS[c]] } })
            expect(condition(data, c).at).toBeTruthy()
        }
        expect(condition(data, "full_collection").collectedOn).toBe("2026-03-05")
        expect(condition(data, "management_approval")).toMatchObject({ done: false, canTick: false })
    })

    it("lets a Super Admin tick any of them", async () => {
        await tickAll()
        expect((await read("superAdmin")).ready).toBe(true)
    })

    it("follows the SOR's own holders where it has them", async () => {
        expect((await tick("logistics", "project_completion", ownSetSorId)).error?.code).toBe("42501")
        expect((await tick("technical", "project_completion", ownSetSorId)).error).toBeNull()
    })

    it("refuses Full Collection without a date, and a condition that has no tick", async () => {
        expect((await tick("finance", "full_collection", sorId, null)).error?.code).toBe("22023")
        expect((await tick("superAdmin", "management_approval")).error?.code).toBe("22023")
    })

    it("keeps one current tick under two simultaneous clicks", async () => {
        const results = await Promise.all([tick("finance", "finance_validation"), tick("superAdmin", "finance_validation")])
        expect(results.map((r) => r.error?.code ?? "ok").sort()).toEqual(["23505", "ok"])
    })

    it("is refused on a retail, scratch, deleted or lost SOR, which the list leaves out", async () => {
        for (const values of [{ is_retail: true }, { is_scratch: true }, { is_deleted: true }, { status: "CLOSED_LOST", sales_reference: "S01614" }]) {
            const id = await sor()
            await update(id, values)
            expect((await tick("superAdmin", "hr_clearance", id)).error?.code, JSON.stringify(values)).toBe("22023")
            expect(await rowOf("superAdmin", id), JSON.stringify(values)).toBeUndefined()
        }
    })
})

describe("undoing", () => {
    it("needs a reason and keeps both the tick and the undo", async () => {
        await tick("finance", "finance_validation")
        expect((await undo("finance", "finance_validation", "  ")).error?.code).toBe("22023")
        expect((await undo("hr", "finance_validation", "Not mine")).error?.code).toBe("42501")
        expect((await undo("superAdmin", "finance_validation", "Wrong SOR")).error).toBeNull()
        const c = condition(await read("dealOwner"), "finance_validation")
        expect(c.done).toBe(false)
        expect(c.history).toHaveLength(1)
        expect(c.history[0]).toMatchObject({ by: { id: ids.finance }, undoneBy: { id: ids.superAdmin }, reason: "Wrong SOR" })
        expect(c.history[0].at).toBeTruthy()
        expect(c.history[0].undoneAt).toBeTruthy()
        expect((await tick("finance", "finance_validation")).error).toBeNull()
        expect(condition(await read("dealOwner"), "finance_validation")).toMatchObject({ done: true, history: [expect.anything()] })
    })

    it("refuses when there is nothing to undo", async () => {
        expect((await undo("finance", "finance_validation", "Nothing there")).error?.code).toBe("P0002")
    })
})

describe("ready", () => {
    it("needs the four ticks, a Contract Date and a contract value", async () => {
        const id = await sor()
        for (const c of TICKS.slice(0, 3)) await tick("superAdmin", c, id)
        expect((await read("finance", id)).ready).toBe(false)
        expect((await read("finance", id)).missing).toEqual(["hr_clearance"])
        await tick("superAdmin", "hr_clearance", id)
        expect((await read("finance", id)).ready).toBe(true)
        // The column cannot be empty, so no contract value is a zero one.
        await update(id, { expected_value: 0 })
        expect(await read("finance", id)).toMatchObject({ ready: false, missing: ["contract_value"] })
        await update(id, { expected_value: 125000, contract_date: null })
        expect(await read("finance", id)).toMatchObject({ ready: false, missing: ["contract_date"] })
    })
})

describe("reading", () => {
    it("shows the conditions to whoever can open the SOR or ticks one, with no amounts", async () => {
        await tickAll()
        for (const key of ["dealOwner", "hr", "finance", "logistics", "checkByTwo", "superAdmin"]) {
            expect(JSON.stringify(await read(key)), key).not.toMatch(/125000|amount|contractValue/i)
        }
        for (const key of ["ordinary", "technical"]) {
            expect((await call(key, "commission_sor_conditions", { p_opportunity_id: sorId })).error?.code, key).toBe("42501")
        }
    })

    it("lists what is not ready to Super Admin, Management, Finance and HR", async () => {
        await tick("finance", "full_collection")
        for (const key of ["superAdmin", "checkByTwo", "finance", "hr"]) {
            const { data, error } = await readiness(key)
            expect(error, key).toBeNull()
            expect(data.scope).toBe("all")
            const row = data.rows.find((r) => r.opportunityId === sorId)
            expect(row).toMatchObject({ ready: false, missing: ["finance_validation", "project_completion", "hr_clearance"] })
            expect(JSON.stringify(data)).not.toMatch(/125000|amount|contractValue/i)
        }
        for (const key of ["ordinary", "dealOwner", "head"]) expect((await readiness(key)).error?.code, key).toBe("42501")
    })

    it("lists a value-less SOR as missing it, and leaves out one without a Contract Date", async () => {
        const noValue = await sor({ expected_value: 0 })
        await tickAll(noValue)
        const noDate = await sor({ contract_date: null })
        expect(await rowOf("hr", noValue)).toMatchObject({ ready: false, missing: ["contract_value"] })
        expect(await rowOf("hr", noDate)).toBeUndefined()
    })

    it("gives an Operations holder only the SORs waiting for their tick", async () => {
        const { data } = await readiness("logistics")
        expect(data.scope).toBe("mine")
        expect(data.rows.map((r) => r.opportunityId)).toContain(sorId)
        expect(data.rows.map((r) => r.opportunityId)).not.toContain(ownSetSorId)
        await tick("logistics", "project_completion")
        expect(await rowOf("logistics")).toBeUndefined()
    })

    it("gives the table and the functions to nobody else", async () => {
        const client = await clientFor("superAdmin")
        expect((await client.from("commission_release_conditions").select("*")).error?.code).toBe("42501")
        for (const fn of ["commission_tick_condition", "commission_undo_condition", "commission_sor_conditions", "commission_release_readiness"]) {
            expect((await anonymousClient().rpc(fn, {})).error, fn).not.toBeNull()
        }
    })
})
