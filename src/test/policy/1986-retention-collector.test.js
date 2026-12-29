/**
 * #1986 (spec #1984): who collects the retention money, Finance's list, and the reminders.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"

const svc = () => serviceClient()
const RELEASE = "2031-06-30"
const run = (text, params) => sql().query(text, params)
let saleTypeId, flowId, stageId, fieldId, sorId, visitId

const rpc = async (who, fn, args) => (await clientFor(who)).rpc(fn, args)
const read = async (who) => {
    const { data, error } = await rpc(who, "sor_retention", { p_opportunity_id: sorId })
    if (error) throw new Error(error.message)
    return data
}
const nameIt = (who, employeeId) => rpc(who, "sor_retention_name", { p_opportunity_id: sorId, p_employee_id: employeeId })
const collect = (who, day) => rpc(who, "sor_retention_collected", { p_opportunity_id: sorId, p_collected_on: day })
const list = async (who) => {
    const { data, error } = await rpc(who, "retention_to_collect")
    return { rows: (data ?? []).filter((r) => r.opportunity_id === sorId), error }
}
const setDate = async (value) => {
    const { error } = await svc()
        .from("sor_stage_field_values")
        .upsert({ opportunity_id: sorId, stage_visit_id: visitId, field_id: fieldId, value }, { onConflict: "stage_visit_id,field_id" })
    if (error) throw new Error(error.message)
}
const daily = async (day) => {
    const { error } = await svc().rpc("retention_daily", { p_today: day })
    if (error) throw new Error(error.message)
}
const told = async () =>
    (await run("select recipient_id, message from notifications where reference_id = $1 and type = 'RETENTION_COLLECT_REMINDER' order by created_at", [sorId])).rows
const history = async () =>
    (await run("select content from sales_opportunity_logs where opportunity_id = $1 and content like 'Retention money%' order by created_at", [sorId])).rows.map((r) => r.content)
const openWork = async (who) => (await run("select * from retention_open_work($1)", [ids[who]])).rows.filter((r) => r.opportunity_id === sorId)

beforeAll(async () => {
    await ensureCastLoaded()
    saleTypeId = (await svc().from("sale_types").insert({ name: `${MARKER} Retention money` }).select("id").single()).data.id
    flowId = (await svc().from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single()).data.id
    stageId = (await svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} Waiting period`, sort_order: 10 }).select("id").single()).data.id
    const { data, error } = await svc()
        .from("flow_stage_fields")
        .insert({ stage_id: stageId, label: "Release day", source: "custom", field_type: "date", is_required: false, retention_release: true })
        .select("id")
        .single()
    if (error) throw new Error(error.message)
    fieldId = data.id
})

beforeEach(async () => {
    if (sorId) await dropSor()
    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, saleTypeId, flowStageId: stageId })
    visitId = (await svc().from("sor_stage_visits").select("id").eq("opportunity_id", sorId).single()).data.id
    await setDate(RELEASE)
})

async function dropSor() {
    await run("delete from notifications where reference_id = $1", [sorId])
    await run("delete from commission_release_conditions where opportunity_id = $1", [sorId])
    await svc().from("sor_stage_field_values").delete().eq("opportunity_id", sorId)
    await svc().from("sales_opportunities").delete().eq("id", sorId)
}

afterAll(async () => {
    await dropSor()
    await svc().from("flow_stage_fields").delete().eq("stage_id", stageId)
    await svc().from("flow_stages").delete().eq("flow_id", flowId)
    await svc().from("sales_flows").delete().eq("id", flowId)
    await svc().from("sale_types").delete().eq("id", saleTypeId)
})

describe("who collects the retention money", () => {
    it("is named by the Deal Owner or Finance, with a history line for every change", async () => {
        expect((await read("dealOwner")).collector).toBeNull()
        expect((await nameIt("dealOwner", ids.ordinary)).error).toBeNull()
        expect((await nameIt("finance", ids.dealOwner)).error).toBeNull()
        expect((await nameIt("dealOwner", null)).error).toBeNull()
        expect(await history()).toEqual([
            "Retention money: Ordinary Employee is to collect it.",
            "Retention money: Deal Owner is to collect it, instead of Ordinary Employee.",
            "Retention money: no one is named to collect it now (was Deal Owner).",
        ])
    })

    it("cannot be named by someone who may not edit the SOR, and must still work here", async () => {
        expect((await nameIt("outsider", ids.outsider)).error?.code).toBe("42501")
        expect((await collect("outsider", "2026-01-05")).error?.code).toBe("42501")
        expect((await nameIt("dealOwner", ids.deleted)).error?.message).toMatch(/still works here/)
        expect(await history()).toEqual([])
    })

    it("may be marked collected by the person named, who may not name someone else", async () => {
        await nameIt("dealOwner", ids.outsider)
        expect(await read("outsider")).toMatchObject({ canWrite: false, canCollect: true })
        expect((await nameIt("outsider", ids.ordinary)).error?.code).toBe("42501")
        expect((await collect("outsider", "2026-01-05")).error).toBeNull()
        expect((await read("dealOwner")).collectedOn).toBe("2026-01-05")
    })

    it("tells a person who may not see the SOR nothing, and keeps the tables closed", async () => {
        expect(await read("outsider")).toBeNull()
        const client = await clientFor("dealOwner")
        expect((await client.from("sor_retention").select("*")).error).not.toBeNull()
        expect((await client.from("sor_retention").insert({ opportunity_id: sorId, collector_id: ids.dealOwner })).error).not.toBeNull()
        expect((await rpc("dealOwner", "retention_open_work", { p_employee_id: ids.dealOwner })).error).not.toBeNull()
        expect((await rpc("dealOwner", "retention_daily", {})).error).not.toBeNull()
    })
})

describe("Finance's list", () => {
    it("is Finance's alone, and shows a date with no name", async () => {
        const { rows } = await list("finance")
        expect(rows).toHaveLength(1)
        expect(rows[0]).toMatchObject({ release_date: RELEASE, collector_id: null, collector_name: null, amount_left: null })
        for (const who of ["dealOwner", "outsider", "head"]) expect((await list(who)).error?.code).toBe("42501")
        expect((await list("superAdmin")).rows).toHaveLength(1)
    })

    it("drops it once it is marked collected, and brings it back when the mark is taken off", async () => {
        expect((await collect("finance", "2999-01-01")).error?.message).toMatch(/future/)
        expect((await collect("finance", "2026-01-05")).error).toBeNull()
        expect((await list("finance")).rows).toHaveLength(0)
        expect((await read("dealOwner")).collectedOn).toBe("2026-01-05")
        expect((await collect("dealOwner", null)).error).toBeNull()
        expect((await list("finance")).rows).toHaveLength(1)
        expect(await history()).toEqual([
            "Retention money marked as collected on Jan 5, 2026.",
            "Retention money marked as not collected (was collected on Jan 5, 2026).",
        ])
    })

    it("takes what Finance records on a Warranty Hold as the one record", async () => {
        await run(
            "insert into commission_release_conditions (opportunity_id, condition, collected_on, amount, ticked_by) values ($1, 'full_collection', '2026-01-02', 5000, $2)",
            [sorId, ids.finance],
        )
        expect((await list("finance")).rows[0].amount_left).toBe(5000)
        expect((await collect("finance", "2026-01-05")).error?.message).toMatch(/Warranty Hold/)
        await run(
            "insert into commission_release_conditions (opportunity_id, condition, collected_on, amount, ticked_by) values ($1, 'warranty_return', '2026-01-09', 5000, $2)",
            [sorId, ids.finance],
        )
        expect((await list("finance")).rows).toHaveLength(0)
        expect(await read("dealOwner")).toMatchObject({ open: false, collectedOn: "2026-01-09", holdState: "returned" })
    })
})

describe("the reminders", () => {
    it("come 30 days before, on the day and each week after, once each, until collected", async () => {
        await nameIt("dealOwner", ids.ordinary)
        await daily("2031-05-30")
        expect(await told()).toHaveLength(0)
        for (const day of ["2031-05-31", "2031-05-31", "2031-06-01", "2031-06-29"]) await daily(day)
        expect(await told()).toHaveLength(1)
        for (const day of ["2031-06-30", "2031-06-30", "2031-07-06"]) await daily(day)
        expect(await told()).toHaveLength(2)
        await daily("2031-07-07")
        await daily("2031-07-14")
        const all = await told()
        expect(all).toHaveLength(4)
        expect(all.every((n) => n.recipient_id === ids.ordinary)).toBe(true)
        expect(all.some((n) => n.message.includes("125"))).toBe(false)
        await collect("finance", "2026-01-05")
        await daily("2031-07-21")
        expect(await told()).toHaveLength(4)
    })

    it("move with the date, and stop when it is cleared", async () => {
        await nameIt("dealOwner", ids.ordinary)
        await setDate("2031-09-30")
        await daily("2031-06-30")
        expect(await told()).toHaveLength(0)
        await daily("2031-08-31")
        expect(await told()).toHaveLength(1)
        await setDate("")
        await daily("2031-09-30")
        expect(await told()).toHaveLength(1)
        expect((await list("finance")).rows).toHaveLength(0)
        expect(await read("dealOwner")).toBeNull()
    })

    it("are not sent to someone who has left, whose open work still lists it", async () => {
        await nameIt("dealOwner", ids.ordinary)
        expect(await openWork("ordinary")).toHaveLength(1)
        await run("update employees set is_deleted = true where id = $1", [ids.ordinary])
        try {
            await daily(RELEASE)
            expect(await told()).toHaveLength(0)
            expect(await openWork("ordinary")).toHaveLength(1)
            expect((await list("finance")).rows[0].collector_left).toBe(true)
        } finally {
            await run("update employees set is_deleted = false where id = $1", [ids.ordinary])
        }
    })
})
