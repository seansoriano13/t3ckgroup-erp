/**
 * S0 Evaluation, Other costs start at the cost guide's middle value (#1604, spec #1587 decision 6).
 *
 * When the database creates an evaluation it also creates the five usual Other costs rows, each at the middle
 * percent of its cost guide range, as a percent of the ABC. The amount is blank until the ABC is typed, then
 * follows it. A typed value is never overwritten, a later change to the guide moves no saved row, and nothing
 * else (an evaluation that is opened again) adds a row.
 *
 * The cast, on one SOR:
 *   dealOwner   Deal Team  -> closed_book tier, Sales band
 *   ordinary    nobody     -> reads the guide's ranges (any signed-in employee), nothing of the evaluation
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER, makeSor } from "./support/rows.js"
import { purgeCostingForSors, purgeCostingMatrices } from "./support/costing.js"
import { USUAL_COST_CATEGORIES } from "../../constants/costing.js"
import { guideMiddlePct } from "../../utils/costingMath.js"

const svc = () => serviceClient()

let sorId, matrixId, standaloneId
const sorIds = []

const asSvc = async (query, what) => {
    const { data, error } = await query
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}
const rowsOf = (id) => asSvc(svc().from("costing_cost_rows").select("*").eq("matrix_id", id).order("position"), "cost rows")
const guide = async () =>
    new Map((await asSvc(svc().from("costing_cost_categories").select("key, label, low_pct, high_pct, sort"), "guide")).map((c) => [c.key, c]))

beforeAll(async () => {
    await ensureCastLoaded()
    sorId = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
    sorIds.push(sorId)
    const opened = await svc().rpc("costing_open_matrix", { p_opportunity_id: sorId })
    if (opened.error) throw new Error(`costing_open_matrix: ${opened.error.message}`)
    matrixId = opened.data
})

afterAll(async () => {
    await purgeCostingMatrices(standaloneId ? [standaloneId] : [])
    await purgeCostingForSors(sorIds)
    await svc().from("sales_opportunities").delete().in("id", sorIds)
})

describe("a new evaluation", () => {
    it("starts with the five usual rows, each at the middle of its guide range as a percent of the ABC", async () => {
        const ranges = await guide()
        const rows = await rowsOf(matrixId)
        expect(rows.map((r) => r.category_key).sort()).toEqual([...USUAL_COST_CATEGORIES].sort())
        for (const row of rows) {
            const range = ranges.get(row.category_key)
            expect(Number(row.abc_pct), row.category_key).toBe(guideMiddlePct({ lowPct: range.low_pct, highPct: range.high_pct }))
            expect(row.description).toBe(range.label)
            expect(Number(row.quantity)).toBe(1)
        }
        // The sheet's own numbers, from the seeded guide.
        const pct = Object.fromEntries(rows.map((r) => [r.category_key, Number(r.abc_pct)]))
        expect(pct).toEqual({ labor: 11.5, logistics: 5, equipment: 2, permits: 1.5, overhead: 3.5 })
    })

    it("shows no amount while there is no ABC, and follows the ABC once it is typed and when it changes", async () => {
        expect((await rowsOf(matrixId)).every((r) => r.acquire_unit === null)).toBe(true)
        // The ABC counts only once the evaluation has a line.
        await asSvc(svc().from("costing_tender_lines").insert({ matrix_id: matrixId, position: 1, tender_specification: "Line", quantity: 1, created_by: ids.dealOwner }).select("id").single(), "line")
        await asSvc(svc().from("costing_matrices").update({ abc_mode: "total_only", abc_total: 1000000 }).eq("id", matrixId), "abc")
        const labor = (await rowsOf(matrixId)).find((r) => r.category_key === "labor")
        expect(Number(labor.acquire_unit)).toBe(115000)
        await asSvc(svc().from("costing_matrices").update({ abc_total: 2000000 }).eq("id", matrixId), "abc changes")
        expect(Number((await rowsOf(matrixId)).find((r) => r.category_key === "labor").acquire_unit)).toBe(230000)
    })

    it("is made the same way for a standalone S0 Evaluation", async () => {
        const made = await asSvc(svc().from("costing_matrices").insert({ opportunity_id: null, s0_number: "S0160401" }).select("id").single(), "standalone matrix")
        standaloneId = made.id
        expect((await rowsOf(standaloneId)).map((r) => r.category_key).sort()).toEqual([...USUAL_COST_CATEGORIES].sort())
    })

    it("lets the Deal Team type a percent, which is kept", async () => {
        const row = (await rowsOf(matrixId)).find((r) => r.category_key === "overhead")
        const set = await (await clientFor("dealOwner")).rpc("costing_set_money", { p_table: "costing_cost_rows", p_row: row.id, p_patch: { abc_pct: 9 } })
        expect(set.error).toBeNull()
        expect(Number((await rowsOf(matrixId)).find((r) => r.id === row.id).abc_pct)).toBe(9)
    })
})

describe("what is already saved", () => {
    it("moves no row when the guide's ranges change, and a typed percent stays", async () => {
        const before = await rowsOf(matrixId)
        await asSvc(svc().from("costing_cost_categories").update({ low_pct: 20, high_pct: 30 }).eq("key", "labor"), "guide changes")
        try {
            const after = await rowsOf(matrixId)
            expect(after.map((r) => [r.id, r.abc_pct])).toEqual(before.map((r) => [r.id, r.abc_pct]))
            // A new evaluation reads the guide as it is now.
            const other = await asSvc(svc().from("costing_matrices").insert({ opportunity_id: null, s0_number: "S0160402" }).select("id").single(), "matrix")
            try {
                expect(Number((await rowsOf(other.id)).find((r) => r.category_key === "labor").abc_pct)).toBe(25)
            } finally {
                await purgeCostingMatrices([other.id])
            }
        } finally {
            await asSvc(svc().from("costing_cost_categories").update({ low_pct: 8, high_pct: 15 }).eq("key", "labor"), "restore guide")
        }
    })

    it("adds no row when the evaluation is opened again, and writes nothing on its own", async () => {
        const before = await rowsOf(matrixId)
        const again = await svc().rpc("costing_open_matrix", { p_opportunity_id: sorId })
        expect(again.error).toBeNull()
        expect(again.data).toBe(matrixId)
        expect((await rowsOf(matrixId)).map((r) => r.id)).toEqual(before.map((r) => r.id))
    })
})

describe("the guide's ranges", () => {
    it("are readable by any signed-in employee, so everyone sees the same middle value", async () => {
        const read = await (await clientFor("ordinary")).from("costing_cost_categories").select("key, low_pct, high_pct")
        expect(read.error).toBeNull()
        expect(read.data.map((c) => c.key)).toEqual(expect.arrayContaining(USUAL_COST_CATEGORIES))
    })
})
