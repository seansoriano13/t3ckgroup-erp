/**
 * M1 — an S0 line priced at ₱0 is included in the line above it (#700). The sheet shows its ABC and
 * Final Offer as ₱0 and calls every line priced; the database must agree, or deciding the bid fails
 * with "every Tender Line needs a Final Offer" while the card says it is ready.
 *
 * One SOR with two S0 lines: a tower at ₱5,000 and a battery at ₱0 (included). Both are Tender Lines
 * taken from the S0; only the tower gets a Final Offer and an ABC typed.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { makeSor, MARKER } from "./support/rows.js"
import { purgeCostingForSors, clearSeededCostRows } from "./support/costing.js"

const svc = () => serviceClient()
const asSvc = async (query, what) => {
    const { data, error } = await query
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}

let sorId, matrixId, towerLine, batteryLine, firstZeroSor, firstZeroMatrix

async function sorWithLines(prices) {
    const id = await makeSor({ registeredBy: ids.dealOwner, dealOwnerId: ids.dealOwner })
    const items = []
    for (const [i, price] of prices.entries()) {
        items.push(
            (await asSvc(
                svc().from("sales_opportunity_items").insert({ opportunity_id: id, product_name: `${MARKER} item ${i}`, quantity: 1, unit_price: price, sort_order: i }).select("id").single(),
                "S0 line",
            )).id,
        )
    }
    const opened = await svc().rpc("costing_open_matrix", { p_opportunity_id: id })
    if (opened.error) throw new Error(`costing_open_matrix: ${opened.error.message}`)
    await clearSeededCostRows(opened.data)
    await svc().from("costing_tender_lines").delete().eq("matrix_id", opened.data)
    const lines = []
    for (const [i, itemId] of items.entries()) {
        lines.push(
            (await asSvc(
                svc().from("costing_tender_lines").insert({ matrix_id: opened.data, position: i + 1, source: "sor_line", sor_item_id: itemId, tender_specification: `${MARKER} line ${i}`, quantity: 2, created_by: ids.dealOwner }).select("id").single(),
                "Tender Line",
            )).id,
        )
    }
    return { id, matrix: opened.data, lines }
}

const totals = async (matrix) => (await asSvc(svc().rpc("costing_bid_totals", { p_matrix_id: matrix }), "bid totals"))[0]
const setMoney = async (row, patch) =>
    (await (await clientFor("dealOwner")).rpc("costing_set_money", { p_table: "costing_tender_line_prices", p_row: row, p_patch: patch })).error

beforeAll(async () => {
    await ensureCastLoaded()
    const a = await sorWithLines([5000, 0])
    sorId = a.id
    matrixId = a.matrix
    ;[towerLine, batteryLine] = a.lines
    expect(await setMoney(towerLine, { abc_unit: 6000, final_offer_unit: 5500 })).toBeNull()

    const b = await sorWithLines([0, 100])
    firstZeroSor = b.id
    firstZeroMatrix = b.matrix
})

afterAll(async () => {
    const sors = [sorId, firstZeroSor]
    await svc().from("costing_bid_decisions").delete().in("matrix_id", [matrixId, firstZeroMatrix])
    await purgeCostingForSors(sors)
    await svc().from("sales_opportunity_items").delete().in("opportunity_id", sors)
    await svc().from("sales_opportunities").delete().in("id", sors)
})

describe("M1: included S0 lines count as ₱0 in the bid totals", () => {
    it("counts the ₱0 line as priced, as the sheet does", async () => {
        const t = await totals(matrixId)
        expect(t).toMatchObject({ line_count: 2, missing_offer: 0, missing_abc: 0 })
        expect(Number(t.final_offer_total)).toBe(11000)
        expect(Number(t.abc_total)).toBe(12000)
    })

    it("lets the bid be decided once the real lines have offers", async () => {
        const { error } = await (await clientFor("superAdmin")).rpc("costing_decide_bid", { p_matrix_id: matrixId, p_verdict: "no_go", p_reason: "Testing the included line" })
        expect(error).toBeNull()
    })

    it("keeps a typed price on an included line", async () => {
        expect(await setMoney(batteryLine, { final_offer_unit: 10 })).toBeNull()
        expect(Number((await totals(matrixId)).final_offer_total)).toBe(11020)
    })

    it("never treats the first line as included, even at ₱0", async () => {
        expect(await totals(firstZeroMatrix)).toMatchObject({ line_count: 2, missing_offer: 2, final_offer_total: null })
    })
})
