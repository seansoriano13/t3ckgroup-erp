/**
 * Privacy Masking is done by the database (#1612, ADR 0065).
 *
 * Full view: Super Admin, the Commission Management list, Finance access.
 * Everyone else gets their own amounts, their department's total and the percentages; every other
 * amount is an absent key.
 *
 * The cast on one CP SOR of 125,000:
 *   superAdmin, finance, checkByTwo (on the list)  -> full view
 *   dealOwner, support                            -> own share and the Sales total
 *   head (director)                               -> also each person in Sales
 *   ordinary (department "Finance & Accounting", no Finance access) -> normal
 *   outsider                                       -> no share
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, anonymousClient, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { makeSor } from "./support/rows.js"
import { ok, useCommissionSetup } from "./support/commission.js"

const svc = () => serviceClient()
const LIST = "commission_management"
const FULL = ["superAdmin", "finance", "checkByTwo"]

// 125000 / 1.12 * 0.92 = 102678.571428...; pool 1% = 1026.7857; Sales 50% = 513.3929
const REVENUE = 102678.57
const POOL = 1026.79
const SALES = 513.39

/** Every key that would tell a normal viewer a figure that is not theirs. */
const HIDDEN_KEYS = [
    "contractValue",
    "commissionableRevenue",
    "commissionPool",
    "salesShareAmount",
    "unattributedSalesAmount",
    "totalContractValue",
    "totalCommissionableRevenue",
    "totalCommissionPool",
    "salesDeptTotal",
    "otherDeptsTotal",
]

let restore
let sorId
let ordinaryBefore

/** Every object in a payload, at every depth. */
const objectsIn = (value) =>
    value && typeof value === "object" ? [value, ...Object.values(value).flatMap(objectsIn)] : []

const dashboard = async (key) => {
    const { data, error } = await (await clientFor(key)).rpc("commission_dashboard", { p_scope: "REALIZED" })
    expect(error).toBeNull()
    return data
}
const breakdown = async (key, id = sorId) => (await clientFor(key)).rpc("commission_sor_breakdown", { p_opportunity_id: id })
const setList = async (key, members) =>
    (await clientFor(key)).rpc("ipas_set_signer_list", { p_list_key: LIST, p_employee_ids: members })

beforeAll(async () => {
    await ensureCastLoaded()
    restore = await useCommissionSetup()
    ordinaryBefore = (await ok(svc().from("employees").select("department").eq("id", ids.ordinary).single(), "department")).department
    await ok(svc().from("employees").update({ department: "Finance & Accounting" }).eq("id", ids.ordinary), "department")
    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, supportSales1Id: ids.support, salesDirectorId: ids.head })
    await ok(svc().from("sales_opportunities").update({ project_type: "CP", contract_date: "2026-02-10" }).eq("id", sorId), "sor")
})

afterAll(async () => {
    await svc().from("sales_opportunities").delete().eq("id", sorId)
    await svc().from("ipas_signer_lists").delete().eq("list_key", LIST)
    await svc().from("ipas_signer_list_log").delete().eq("list_key", LIST)
    await svc().from("employees").update({ department: ordinaryBefore }).eq("id", ids.ordinary)
    await restore()
})

describe("Commission Management list", () => {
    it("is changed by a Super Admin, with a history line", async () => {
        const { error } = await setList("superAdmin", [ids.checkByTwo, ids.ipasSigner])
        expect(error).toBeNull()
        expect((await setList("superAdmin", [ids.checkByTwo])).error).toBeNull()

        const log = await ok(
            (await clientFor("superAdmin")).from("ipas_signer_list_log").select("employee_id, action, actor_id").eq("list_key", LIST),
            "log",
        )
        expect(log).toContainEqual({ employee_id: ids.ipasSigner, action: "removed", actor_id: ids.superAdmin })
        expect(log).toContainEqual({ employee_id: ids.checkByTwo, action: "added", actor_id: ids.superAdmin })
    })

    it("cannot be changed by anyone else", async () => {
        for (const key of ["checkByTwo", "finance", "hr", "head", "ordinary"]) {
            const { error } = await setList(key, [ids[key]])
            expect(error?.code, key).toBe("42501")
            const client = await clientFor(key)
            await client.from("ipas_signer_lists").insert({ list_key: LIST, employee_id: ids.outsider })
            await client.from("ipas_signer_lists").delete().eq("list_key", LIST)
        }
        const rows = await ok(svc().from("ipas_signer_lists").select("employee_id").eq("list_key", LIST), "members")
        expect(rows).toEqual([{ employee_id: ids.checkByTwo }])
    })

    it("gives no IPAS read access", async () => {
        const client = await clientFor("checkByTwo")
        expect((await client.rpc("ipas_can_read")).data).toBe(false)
        const { rows } = await sql().query("select public._ipas_employee_can_read($1) as can", [ids.checkByTwo])
        expect(rows[0].can).toBe(false)
    })
})

describe("full view", () => {
    it.each(FULL)("%s sees every figure", async (key) => {
        const data = await dashboard(key)
        expect(data.fullView).toBe(true)
        const deal = data.dealLedger.find((d) => d.id === sorId)
        expect(deal.contractValue).toBe(125000)
        expect(deal.commissionableRevenue).toBeCloseTo(REVENUE, 2)
        expect(deal.commissionPool).toBeCloseTo(POOL, 2)
        expect(deal.salesShareAmount).toBeCloseTo(SALES, 2)
        expect(data.totalCommissionPool).toBeGreaterThan(0)

        const { data: one, error } = await breakdown(key)
        expect(error).toBeNull()
        expect(one.fullView).toBe(true)
        expect(one.commissionPool).toBeCloseTo(POOL, 2)
        expect(one.salesRoleShares).toHaveLength(3)
        expect(one.salesRoleShares.every((s) => s.amount > 0)).toBe(true)
    })
})

describe("normal view", () => {
    const cases = [
        ["dealOwner", 308.04, 60],
        ["support", 128.35, 25],
        ["head", 77.01, 15],
    ]

    it.each(cases)("%s gets their own amount, their department's total and the percentages", async (key, amount, percent) => {
        const data = await dashboard(key)
        const { data: one, error } = await breakdown(key)
        expect(error).toBeNull()

        for (const payload of [data, one]) {
            expect(payload.fullView).toBe(false)
            const objects = objectsIn(payload)
            for (const object of objects) for (const hidden of HIDDEN_KEYS) expect(object).not.toHaveProperty(hidden)
            // An amount sits only on the viewer's own share and their department's total; the Sales
            // Director (head) also sees each person in Sales (#1903, 1903-commission-view-levels.test.js).
            for (const object of objects.filter((o) => "amount" in o)) {
                if (object.employee) expect(key === "head" ? [ids.dealOwner, ids.support, ids.head] : [ids[key]]).toContain(object.employee.id)
                else expect(object.name).toBe("Sales")
            }
        }

        const mine = one.salesRoleShares.find((s) => s.employee.id === ids[key])
        expect(mine.amount).toBeCloseTo(amount, 2)
        expect(one.salesRoleShares.map((s) => s.percent).sort((a, b) => a - b)).toEqual([15, 25, 60])
        expect(one.departmentShares.map((d) => d.allocationPercent)).toContain(25)

        const deal = data.dealLedger.find((d) => d.id === sorId)
        expect(deal.salesRoleShares.find((s) => s.employee.id === ids[key]).percent).toBe(percent)
        expect(data.salesEmployees.map((e) => e.employeeId).sort()).toEqual((key === "head" ? [ids.dealOwner, ids.support, ids.head] : [ids[key]]).sort())
        expect(data.salesEmployees[0]).not.toHaveProperty("totalContractValue")
        for (const d of data.dealLedger) expect(d.salesRoleShares.some((s) => s.employee.id === ids[key])).toBe(true)
    })

    it("lists no SOR for someone with no share, whatever their department is called", async () => {
        const data = await dashboard("ordinary")
        expect(data.fullView).toBe(false)
        expect(data.dealLedger).toEqual([])
        expect(data.salesEmployees).toEqual([])
        expect(data.totalDealsCount).toBe(0)
        expect(data).not.toHaveProperty("totalCommissionPool")
    })

    it("gives the breakdown of a won SOR without a single amount to anyone with no share, and refuses one with no Contract Date", async () => {
        // Every employee may see a won SOR's commission since #1905 (1905-won-projects.test.js).
        for (const key of ["ordinary", "outsider", "hr"]) {
            const { data, error } = await breakdown(key)
            expect(error, key).toBeNull()
            for (const object of objectsIn(data)) for (const hidden of [...HIDDEN_KEYS, "amount"]) expect(object, key).not.toHaveProperty(hidden)
        }
        await ok(svc().from("sales_opportunities").update({ contract_date: null }).eq("id", sorId), "no Contract Date")
        try {
            for (const key of ["ordinary", "outsider", "hr"]) {
                const { data, error } = await breakdown(key)
                expect(data, key).toBeNull()
                expect(error.code, key).toBe("42501")
            }
        } finally {
            await ok(svc().from("sales_opportunities").update({ contract_date: "2026-02-10" }).eq("id", sorId), "back")
        }
    })

    it("never gives a deleted employee the full view", async () => {
        const client = await clientFor("deleted")
        await ok(svc().from("employees").update({ has_finance_flow: true }).eq("id", ids.deleted), "flag")
        try {
            expect((await client.rpc("commission_full_view")).data).toBe(false)
        } finally {
            await ok(svc().from("employees").update({ has_finance_flow: false }).eq("id", ids.deleted), "flag")
        }
    })
})

describe("reading directly", () => {
    it("gives an anonymous caller nothing", async () => {
        const anon = anonymousClient()
        for (const [fn, args] of [
            ["commission_dashboard", {}],
            ["commission_sor_breakdown", { p_opportunity_id: sorId }],
            ["commission_full_view", {}],
        ]) {
            const { data, error } = await anon.rpc(fn, args)
            expect(data, fn).toBeNull()
            expect(error, fn).toBeTruthy()
        }
    })

    it("lets a signed-in caller run only the public functions", async () => {
        const { rows } = await sql().query(
            `select p.proname, has_function_privilege('anon', p.oid, 'execute') as anon,
                    has_function_privilege('authenticated', p.oid, 'execute') as signed_in
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname ~ '^_?commission_'`,
        )
        expect(rows.filter((r) => r.anon).map((r) => r.proname)).toEqual([])
        expect(rows.filter((r) => r.signed_in).map((r) => r.proname).sort()).toEqual(
            [
                "commission_agree_kpi_keep",
                "commission_answer_dispute",
                "commission_answer_kpi_question",
                "commission_answer_negligence_case",
                "commission_confirm_receipt",
                "commission_create_release",
                "commission_dashboard",
                "commission_delete_computation",
                "commission_draft_not_regular",
                "commission_file_negligence_case",
                "commission_follow_up_releases",
                "commission_full_view",
                "commission_kpi_access",
                "commission_kpi_score",
                "commission_kpi_scores",
                "commission_line_release",
                "commission_mark_released",
                "commission_negligence_case",
                "commission_negligence_cases",
                "commission_negligence_file_readable",
                "commission_person",
                "commission_person_employment",
                "commission_propose_kpi_keep",
                "commission_question_kpi_score",
                "commission_record_warranty_return",
                "commission_release",
                "commission_release_card",
                "commission_release_confirmations",
                "commission_release_readiness",
                "commission_releases",
                "commission_sales_target",
                "commission_save_computation",
                "commission_set_adjustment",
                "commission_set_cut_start",
                "commission_set_grade_points",
                "commission_set_kpi_bands",
                "commission_set_kpi_score",
                "commission_set_line_aside",
                "commission_set_manager_position",
                "commission_set_negligence_rates",
                "commission_set_position_holders",
                "commission_set_release_cutoff",
                "commission_set_sales_target",
                "commission_set_sales_target_bands",
                "commission_set_sor_departments",
                "commission_sor_breakdown",
                "commission_sor_conditions",
                "commission_sor_view",
                "commission_task_summary",
                "commission_tick_condition",
                "commission_undo_condition",
                "commission_withdraw_negligence_case",
                "commission_won_projects",
            ],
        )
    })
})
