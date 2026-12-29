/**
 * "It's right" on a round cost (#1992): who may answer, who may read the answer, the history line, and that
 * a changed figure is asked about again.
 *
 * The cast, on one SOR:
 *   outsider          Purchasing access          -> may change Acquire and an Other costs amount
 *   ipasSigner        the Final Acquire list     -> may change a Final Acquire
 *   dealOwner         Deal Team, Sales band      -> reads the figures, may change no Acquire
 *   stageParticipant  open Stage Participant     -> is sent no cost
 *   ordinary          nobody                     -> sees nothing
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"
import { purgeCostingForSors, clearSeededCostRows } from "./support/costing.js"

const svc = () => serviceClient()

let saleTypeId, flowId, stageId
let sorId, matrixId, lineId, partId, rowId
const sorIds = []

const asSvc = async (query, what) => {
    const { data, error } = await query
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}
const setMoney = async (who, table, row, patch) =>
    (await (await clientFor(who)).rpc("costing_set_money", { p_table: table, p_row: row, p_patch: patch })).error
const confirm = async (who, table, row, column, seen, source = null) =>
    (await (await clientFor(who)).rpc("costing_confirm_guess", { p_table: table, p_row: row, p_column: column, p_seen: seen, p_source: source })).error
const oks = async (who) => {
    const { data, error } = await (await clientFor(who)).from("costing_guess_oks").select("*").eq("matrix_id", matrixId)
    if (error) throw new Error(`costing_guess_oks as ${who}: ${error.message}`)
    return data
}
const answered = async () => (await oks("outsider")).map((ok) => `${ok.table_name}.${ok.column_name}`).sort()
const PART = "costing_component_costs"
const ROW = "costing_cost_rows"

beforeAll(async () => {
    await ensureCastLoaded()
    saleTypeId = (await asSvc(svc().from("sale_types").insert({ name: `${MARKER} GuessMark` }).select("id").single(), "sale type")).id
    flowId = (await asSvc(svc().from("sales_flows").insert({ sale_type_id: saleTypeId }).select("id").single(), "flow")).id
    stageId = (await asSvc(svc().from("flow_stages").insert({ flow_id: flowId, name: `${MARKER} GuessMark Stage`, sort_order: 10 }).select("id").single(), "stage")).id
    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner, saleTypeId, flowStageId: stageId })
    sorIds.push(sorId)
    const visit = await asSvc(svc().from("sor_stage_visits").select("id").eq("opportunity_id", sorId).single(), "visit")
    await asSvc(
        svc().from("sor_stage_participants").insert({ opportunity_id: sorId, employee_id: ids.stageParticipant, source: "action", opened_visit_id: visit.id, until_rule: "stage_left" }),
        "participant window",
    )
    await asSvc(svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider), "purchasing flag")
    await asSvc(svc().from("costing_signer_lists").insert({ list_key: "final_acquire", employee_id: ids.ipasSigner }), "signer list")
    const opened = await svc().rpc("costing_open_matrix", { p_opportunity_id: sorId })
    if (opened.error) throw new Error(`costing_open_matrix: ${opened.error.message}`)
    matrixId = opened.data
    await clearSeededCostRows(matrixId)
    lineId = (await asSvc(svc().from("costing_tender_lines").insert({ matrix_id: matrixId, position: 1, tender_specification: "Rescue boat", quantity: 1, created_by: ids.dealOwner }).select("id").single(), "Tender Line")).id
    partId = (await asSvc(svc().from("costing_components").insert({ tender_line_id: lineId, position: 1, name: "Hull", quantity: 2 }).select("id").single(), "component")).id
    await asSvc(svc().from(PART).insert({ component_id: partId, acquire_unit: 5000 }), "costs")
    const added = await (await clientFor("outsider")).rpc("costing_add_cost_row", { p_matrix_id: matrixId, p_description: "Labor", p_quantity: 3, p_category_key: "labor" })
    if (added.error) throw new Error(`costing_add_cost_row: ${added.error.message}`)
    rowId = added.data
    await asSvc(svc().from(ROW).update({ acquire_unit: 1000 }).eq("id", rowId), "row amount")
})

afterAll(async () => {
    await sql().query(`delete from public.costing_guess_oks where matrix_id = $1`, [matrixId])
    await svc().from("costing_signer_lists").delete().eq("employee_id", ids.ipasSigner)
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
    await purgeCostingForSors(sorIds)
    await svc().from("sor_stage_participants").delete().in("opportunity_id", sorIds)
    await svc().from("sales_opportunities").delete().in("id", sorIds)
    await svc().from("flow_stages").delete().eq("flow_id", flowId)
    await svc().from("sales_flows").delete().eq("id", flowId)
    await svc().from("sale_types").delete().eq("id", saleTypeId)
})

describe("who may say a round cost is right", () => {
    it("refuses whoever may not change the figure", async () => {
        for (const who of ["dealOwner", "stageParticipant", "ordinary"]) {
            expect((await confirm(who, PART, partId, "acquire_unit", 5000))?.code, who).toBe("42501")
        }
        expect(await answered()).toEqual([])
    })

    it("refuses a figure that is not the one the person saw, and one that takes no answer", async () => {
        expect((await confirm("outsider", PART, partId, "acquire_unit", 4000))?.code).toBe("22023")
        expect((await confirm("outsider", PART, partId, "odoo_unit", 5000))?.code).toBe("22023")
    })

    it("nobody writes the answers straight", async () => {
        const { error } = await (await clientFor("outsider")).from("costing_guess_oks").insert({ matrix_id: matrixId, table_name: PART, row_id: partId, column_name: "acquire_unit", amount: 5000 })
        expect(error?.code).toBe("42501")
    })

    it("keeps who, when, the source and the figure, changes no figure, and writes the history", async () => {
        expect(await confirm("outsider", PART, partId, "acquire_unit", 5000, "  Price list ")).toBeNull()
        const [ok] = await oks("outsider")
        expect(ok).toMatchObject({ row_id: partId, column_name: "acquire_unit", source: "Price list", confirmed_by: ids.outsider })
        expect(Number(ok.amount)).toBe(5000)
        expect(ok.confirmed_at).toBeTruthy()
        const costs = await asSvc(svc().from(PART).select("acquire_unit").eq("component_id", partId).single(), "costs")
        expect(Number(costs.acquire_unit)).toBe(5000)
        const history = (await (await clientFor("dealOwner")).rpc("costing_history", { p_opportunity_id: sorId, p_table: PART, p_row: partId })).data
        const line = history.find((e) => e.detail.said)
        expect(line).toMatchObject({ actor_id: ids.outsider, kind: "changed", detail: { column: "acquire_unit", source: "Price list" } })
    })

    it("shows the answer only to those who are sent the figure", async () => {
        expect(await oks("dealOwner")).toHaveLength(1)
        expect(await oks("stageParticipant")).toEqual([])
        expect(await oks("ordinary")).toEqual([])
    })

    it("judges an Other costs row by its amount, unit cost times quantity", async () => {
        expect((await confirm("outsider", ROW, rowId, "acquire_unit", 1000))?.code).toBe("22023")
        expect(await confirm("outsider", ROW, rowId, "acquire_unit", 3000)).toBeNull()
    })
})

describe("a changed figure is asked about again", () => {
    it("drops the answer when the Acquire changes, even back to the old figure", async () => {
        expect(await setMoney("outsider", PART, partId, { acquire_unit: 6000 })).toBeNull()
        expect(await answered()).toEqual([`${ROW}.acquire_unit`])
        expect(await setMoney("outsider", PART, partId, { acquire_unit: 5000 })).toBeNull()
        expect(await answered()).toEqual([`${ROW}.acquire_unit`])
    })

    it("keeps it when another figure on the same row changes", async () => {
        expect(await confirm("outsider", PART, partId, "acquire_unit", 5000)).toBeNull()
        expect(await setMoney("ipasSigner", PART, partId, { final_acquire_unit: 7000 })).toBeNull()
        expect(await answered()).toContain(`${PART}.acquire_unit`)
        expect((await confirm("outsider", PART, partId, "final_acquire_unit", 7000))?.code).toBe("42501")
        expect(await confirm("ipasSigner", PART, partId, "final_acquire_unit", 7000)).toBeNull()
    })

    it("drops a row's answer when its quantity changes", async () => {
        await asSvc(svc().from(ROW).update({ quantity: 4 }).eq("id", rowId), "quantity")
        expect(await answered()).not.toContain(`${ROW}.acquire_unit`)
    })
})

describe("a Go", () => {
    it("takes no answer while the sheet is locked", async () => {
        await asSvc(
            svc().from("costing_bid_decisions").insert({ matrix_id: matrixId, verdict: "go", reason: "Fixture", final_offer_total: 1 }),
            "a Go",
        )
        const error = await confirm("outsider", ROW, rowId, "acquire_unit", 4000)
        expect(error?.code).toBe("42501")
        expect(error.message).toMatch(/locked by a Go/)
    })
})
