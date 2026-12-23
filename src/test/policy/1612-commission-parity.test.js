/**
 * The database's commission figures equal today's (#1612): the same SORs run
 * through src/utils/commission.js and through the two functions.
 *
 * The set: each Project Type, missing roles, a Pool rate change on 2026-03-01
 * with Contract Dates before and after it, no Contract Date, a date before the
 * first rate, lost by stage code and by Flow Snapshot, flow Stages before, on
 * and after the Won Stage, and Scratch, Retail and deleted SORs.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"
import { ok, useCommissionSetup } from "./support/commission.js"
import {
    aggregateOpportunityCommissions,
    calculateCommissionBreakdown,
    resolveEffectiveRatesFromList,
    splitSalesShareForRoles,
} from "@/utils/commission"
import { manilaToday } from "@/lib/manilaDate"

const svc = () => serviceClient()
const PERSON = "(id, name, avatar_path)"
const EMBEDS = [
    ["deal_owner", "deal_owner_id"],
    ["closing_sales", "closing_sales_id"],
    ["support_1", "support_sales_1_id"],
    ["support_2", "support_sales_2_id"],
    ["sales_director", "sales_director_id"],
]
    .map(([alias, column]) => `${alias}:employees!sales_opportunities_${column}_fkey${PERSON}`)
    .join(", ")

let restore
let saleTypeId
let flowId
const sorIds = {}
const stage = {}

beforeAll(async () => {
    await ensureCastLoaded()
    restore = await useCommissionSetup()
    for (const [code, sort_order] of [["AWARDED", 60], ["CLOSED_LOST", 120], ["NEGOTIATION", 50]]) {
        await ok(
            svc().from("crm_pipeline_stages").upsert({ code, label: code, sort_order }, { onConflict: "code", ignoreDuplicates: true }),
            code,
        )
    }

    // LEAD -> WON -> DELIVERY, with a LOST and a CLOSED end; LOOSE has no edge.
    saleTypeId = (await ok(svc().from("sale_types").insert({ name: `${MARKER} Commission parity` }).select("id").single(), "sale type")).id
    flowId = (await ok(svc().from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single(), "flow")).id
    const stages = [
        { key: "lead", sort_order: 10 },
        { key: "won", sort_order: 20 },
        { key: "delivery", sort_order: 30 },
        { key: "lost", sort_order: 40, is_terminal: true, terminal_outcome: "lost" },
        { key: "closed", sort_order: 50, is_terminal: true, terminal_outcome: "won" },
        { key: "loose", sort_order: 60 },
        { key: "background", sort_order: 70, is_terminal: true },
    ]
    const snapshotStages = []
    for (const { key, ...row } of stages) {
        const saved = await ok(svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} ${key}`, ...row }).select("*").single(), key)
        stage[key] = saved.id
        snapshotStages.push(saved)
    }
    const edges = [["lead", "won"], ["won", "delivery"], ["delivery", "closed"], ["lead", "lost"]].map(([a, b]) => ({
        from_stage_id: stage[a],
        to_stage_id: stage[b],
    }))
    const snapshotId = (
        await ok(
            svc()
                .from("flow_snapshots")
                .insert({ flow_id: flowId, version: 1, snapshot_data: { stages: snapshotStages, edges, wonStageId: stage.won } })
                .select("id")
                .single(),
            "snapshot",
        )
    ).id

    const people = {
        deal_owner_id: ids.dealOwner,
        closing_sales_id: ids.closingSales,
        support_sales_1_id: ids.support,
        support_sales_2_id: ids.ordinary,
        sales_director_id: ids.head,
    }
    const flow = (key) => ({ sale_type_id: saleTypeId, flow_snapshot_id: snapshotId, flow_stage_id: stage[key], status: "LEAD" })
    const specs = {
        ssp: { ...people, project_type: "SSP", status: "AWARDED", contract_date: "2026-02-28", expected_value: 1234567.89 },
        sspRateChange: { ...people, project_type: "SSP", status: "AWARDED", contract_date: "2026-03-01", expected_value: 1234567.89 },
        cpTwo: { ...people, project_type: "CP", status: "AWARDED", contract_date: "2026-02-10", expected_value: 999999.99 },
        cpOne: { ...people, support_sales_2_id: null, project_type: "CP", status: "AWARDED", contract_date: "2026-04-10", expected_value: 100 },
        cpNoDirector: { ...people, sales_director_id: null, project_type: "CP", status: "AWARDED", contract_date: "2026-04-11", expected_value: 77777 },
        strategic: { ...people, project_type: "STRATEGIC", status: "AWARDED", contract_date: "2026-05-05", expected_value: 8000000 },
        strategicNoCloser: { ...people, closing_sales_id: null, project_type: "STRATEGIC", status: "AWARDED", contract_date: "2026-01-05", expected_value: 5555.55 },
        nobody: { project_type: "SSP", status: "LEAD", expected_value: 4321 },
        openNoDate: { ...people, project_type: "CP", status: "NEGOTIATION", expected_value: 250000 },
        awardedNoDate: { ...people, project_type: "SSP", status: "AWARDED", expected_value: 250000 },
        noValue: { ...people, project_type: "SSP", status: "LEAD", expected_value: 0 },
        unrated: { ...people, project_type: "SSP", status: "AWARDED", contract_date: "2019-06-01", expected_value: 1000 },
        lostByCode: { ...people, project_type: "SSP", status: "CLOSED_LOST", contract_date: "2026-02-02", expected_value: 1000 },
        flowLead: { ...people, project_type: "SSP", ...flow("lead"), expected_value: 1000 },
        flowWon: { ...people, project_type: "SSP", ...flow("won"), expected_value: 2000 },
        flowDelivery: { ...people, project_type: "SSP", ...flow("delivery"), expected_value: 3000 },
        flowClosed: { ...people, project_type: "SSP", ...flow("closed"), expected_value: 4000 },
        flowLost: { ...people, project_type: "SSP", ...flow("lost"), contract_date: "2026-02-02", expected_value: 5000 },
        flowLoose: { ...people, project_type: "SSP", ...flow("loose"), expected_value: 6000 },
        flowBackground: { ...people, project_type: "SSP", ...flow("background"), expected_value: 7000 },
        scratch: { ...people, status: "AWARDED", contract_date: "2026-02-02", expected_value: 1000, is_scratch: true },
        retail: { ...people, status: "AWARDED", contract_date: "2026-02-02", expected_value: 1000, is_retail: true },
        deleted: { ...people, status: "AWARDED", contract_date: "2026-02-02", expected_value: 1000, is_deleted: true },
    }
    let n = 0
    for (const [key, spec] of Object.entries(specs)) {
        const row = await ok(
            svc()
                .from("sales_opportunities")
                .insert({
                    registered_by: ids.dealOwner,
                    lead_source: "REFERRAL",
                    client_name: `${MARKER} Parity ${key}`,
                    project_title: `${MARKER} ${key}`,
                    sales_reference: `S9916120${n++}`,
                    ...spec,
                })
                .select("id")
                .single(),
            key,
        )
        sorIds[key] = row.id
    }
})

afterAll(async () => {
    await svc().from("sales_opportunities").delete().in("id", Object.values(sorIds))
    await svc().from("flow_snapshots").delete().eq("flow_id", flowId)
    await svc().from("flow_stages").delete().eq("flow_id", flowId)
    await svc().from("sales_flows").delete().eq("id", flowId)
    await svc().from("sale_types").delete().eq("id", saleTypeId)
    await restore()
})

/** What the browser used to read, and the settings it read them with. */
async function todaysInputs() {
    const opportunities = await ok(
        svc()
            .from("sales_opportunities")
            .select(
                `id, opportunity_no, sor_code, serial_no, project_title, client_name, expected_value, status, project_type, contract_date, created_at, sale_type_id, flow_stage_id, ${EMBEDS}, flow_snapshot:flow_snapshots(snapshot_data)`,
            )
            .neq("is_deleted", true)
            .eq("is_scratch", false)
            .eq("is_retail", false)
            .order("contract_date", { ascending: false, nullsFirst: false })
            .order("created_at", { ascending: false })
            .order("id", { ascending: true }),
        "sors",
    )
    const rates = await ok(svc().from("commission_rates").select("rate_type, percent, effective_from"), "rates")
    const departments = (await ok(svc().from("commission_departments").select("*").order("name"), "departments")).map((d) => ({
        id: d.id,
        key: d.key,
        name: d.name,
        allocationPercent: Number(d.allocation_percent),
    }))
    const splits = await ok(svc().from("commission_splits").select("project_type, share_role, percent"), "splits")
    const splitsByProjectType = {}
    for (const s of splits) (splitsByProjectType[s.project_type] ??= []).push({ shareRole: s.share_role, percent: Number(s.percent) })
    return { opportunities, ratesResolver: (on) => resolveEffectiveRatesFromList(rates, on), departments, splitsByProjectType }
}

/** Order-free, and money to the centavo. `like` decides which keys are compared. */
function expectSame(actual, like, path) {
    if (typeof like === "number") {
        expect(Math.abs(actual - like), `${path}: ${actual} vs ${like}`).toBeLessThan(0.005)
    } else if (Array.isArray(like)) {
        expect(actual?.length, path).toBe(like.length)
        const keyOf = (x) => (typeof x === "object" && x ? [x.id, x.employeeId, x.name, x.role, x.employee?.id].join("|") : String(x))
        const ordered = (list) => (path.endsWith("dealLedger") ? list : [...list].sort((a, b) => keyOf(a).localeCompare(keyOf(b))))
        const mine = ordered(actual)
        ordered(like).forEach((item, i) => expectSame(mine[i], item, `${path}[${i}]`))
    } else if (like && typeof like === "object") {
        for (const [key, value] of Object.entries(like)) {
            if (value !== undefined) expectSame(actual?.[key], value, `${path}.${key}`)
        }
    } else if (path.endsWith(".createdAt")) {
        expect(new Date(actual).getTime(), path).toBe(new Date(like).getTime())
    } else {
        expect(actual ?? null, path).toBe(like ?? null)
    }
}

describe("commission_dashboard matches today's figures", () => {
    const cases = [
        ["ALL", null],
        ["REALIZED", null],
        ["FORECAST", null],
        ["ALL", { startDate: "2026-02-10", endDate: "2026-04-10" }],
        ["REALIZED", { startDate: "2026-03-01", endDate: null }],
    ]
    it.each(cases)("%s %j", async (scope, dateFilter) => {
        const expected = aggregateOpportunityCommissions({ ...(await todaysInputs()), scope, dateFilter })
        const { data, error } = await (await clientFor("superAdmin")).rpc("commission_dashboard", {
            p_scope: scope,
            p_start: dateFilter?.startDate ?? null,
            p_end: dateFilter?.endDate ?? null,
        })
        expect(error).toBeNull()
        expectSame(data, expected, "dashboard")
    })

    it("reads the fixed set the way it is meant to", async () => {
        const client = await clientFor("superAdmin")
        const keysIn = async (scope) => {
            const { data } = await client.rpc("commission_dashboard", { p_scope: scope })
            const listed = new Set(data.dealLedger.map((d) => d.id))
            return { listed: Object.keys(sorIds).filter((key) => listed.has(sorIds[key])), data }
        }
        const all = await keysIn("ALL")
        for (const key of ["unrated", "lostByCode", "flowLost", "scratch", "retail", "deleted"]) expect(all.listed).not.toContain(key)
        expect(all.data.unratedDeals.map((d) => d.id)).toContain(sorIds.unrated)
        const forecast = (await keysIn("FORECAST")).listed
        expect(forecast).toEqual(expect.arrayContaining(["openNoDate", "flowLead", "flowBackground", "nobody"]))
        for (const key of ["awardedNoDate", "flowWon", "flowDelivery", "flowClosed", "flowLoose", "ssp"]) expect(forecast).not.toContain(key)
    })
})

describe("commission_sor_breakdown matches today's figures", () => {
    it("for every SOR in the set that has a rate", async () => {
        const { ratesResolver, departments, splitsByProjectType } = await todaysInputs()
        const rows = await ok(
            svc().from("sales_opportunities").select(`id, expected_value, project_type, contract_date, ${EMBEDS}`).in("id", Object.values(sorIds)),
            "sors",
        )
        const client = await clientFor("superAdmin")
        for (const o of rows.filter((r) => r.id !== sorIds.unrated)) {
            const on = o.contract_date ?? manilaToday()
            const expected = calculateCommissionBreakdown({
                contractValue: Number(o.expected_value) || 0,
                ...ratesResolver(on),
                departments,
            })
            const sales = expected.departmentShares[departments.findIndex((d) => d.key === "sales")].amount
            const salesRoleShares = splitSalesShareForRoles(sales, splitsByProjectType[o.project_type] ?? [], {
                deal_owner: o.deal_owner,
                closing_salesperson: o.closing_sales,
                supporting_salespeople: [o.support_1, o.support_2],
                sales_director: o.sales_director,
            })
            const { data, error } = await client.rpc("commission_sor_breakdown", { p_opportunity_id: o.id })
            expect(error).toBeNull()
            expectSame(data, { ...expected, salesRoleShares, rateAsOfDate: on }, o.id)
        }
    })

    it("says there is no rate for a date before the first one", async () => {
        const { error } = await (await clientFor("superAdmin")).rpc("commission_sor_breakdown", { p_opportunity_id: sorIds.unrated })
        expect(error.message).toBe("No effective Commission Rate found as of 2019-06-01.")
    })
})
