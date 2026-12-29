import { describe, it, expect, vi } from "vitest"
import { matchOrders, ordersDomain, productLines, saveEach } from "../../supabase/functions/_shared/retailLines.ts"
import { productSales } from "./retailReport"

const product = (id, name, type = "consu") => ({ id, display_name: name, type })
const odooLine = (id, productId, qty = 1, price = 100) => ({ id, display_type: false, name: "Line text", product_uom_qty: qty, price_unit: price, product_id: productId })
const stored = (id, odooId, number = `S${odooId}`) => ({ id, odoo_so_id: odooId, odoo_so_number: number })

describe("matching Retail orders to Odoo (#1988)", () => {
    it("gives an order with two products both of them", () => {
        const [match] = matchOrders(
            [stored("a", 11)],
            [{ id: 11, name: "S11", order_line: [odooLine(1, product(5, "Test Tent"), 2, 1500), odooLine(2, product(6, "Test Mat"))] }],
        )
        expect(match.lines).toEqual([
            { odoo_line_id: 1, odoo_product_id: 5, product_name: "Test Tent", quantity: 2, unit_price: 1500 },
            { odoo_line_id: 2, odoo_product_id: 6, product_name: "Test Mat", quantity: 1, unit_price: 100 },
        ])
    })

    it("tells an order Odoo does not know (null) from one with no product ([])", () => {
        const matches = matchOrders([stored("a", 11), stored("b", 12)], [{ id: 12, name: "S12", order_line: [] }])
        expect(matches).toEqual([{ id: "a", lines: null }, { id: "b", lines: [] }])
    })

    it("leaves out shipping, notes, sections, lines with no product and lines with no quantity", () => {
        const lines = productLines([
            odooLine(1, product(5, "Test Tent")),
            odooLine(2, product(7, "Shipping fee", "service")),
            { id: 3, display_type: "line_note", name: "Please call first", product_id: false },
            { id: 4, display_type: "line_section", name: "Extras", product_id: false },
            odooLine(5, false),
            odooLine(6, product(6, "Test Mat"), 0),
        ])
        expect(lines.map((l) => l.product_name)).toEqual(["Test Tent"])
    })

    it("matches a row with no Odoo id by its order number", () => {
        const orders = [stored("a", null, "S99")]
        expect(ordersDomain(orders)).toEqual(["|", ["id", "in", []], ["name", "in", ["S99"]]])
        const [match] = matchOrders(orders, [{ id: 40, name: "S99", order_line: [odooLine(1, product(5, "Test Tent"))] }])
        expect(match.lines).toHaveLength(1)
    })
})

describe("products sold (#1988)", () => {
    const order = (id, shop, lines) => ({
        id,
        partner_name: shop,
        retail_order_lines: lines.map(([productId, name, quantity], i) => ({ odoo_line_id: i, odoo_product_id: productId, product_name: name, quantity, unit_price: 100 })),
    })

    it("adds up quantity per product and per shop, most sold first", () => {
        const { products, withoutProduct } = productSales([
            order("a", "Shop One", [[5, "Test Tent", 1], [6, "Test Mat", 5]]),
            order("b", "Shop Two", [[5, "Test Tent", 2]]),
            order("c", "Shop One", []),
        ])
        expect(products).toEqual([
            { key: 6, name: "Test Mat", quantity: 5, sales: 500, orderCount: 1, shops: [{ name: "Shop One", quantity: 5 }] },
            { key: 5, name: "Test Tent", quantity: 3, sales: 300, orderCount: 2, shops: [{ name: "Shop Two", quantity: 2 }, { name: "Shop One", quantity: 1 }] },
        ])
        expect(withoutProduct).toBe(1)
    })

    it("does not count a cancelled order the report has already set aside", async () => {
        const { applyFilters } = await import("./retailReport")
        const cancelled = { ...order("a", "Shop One", [[5, "Test Tent", 4]]), odoo_state: "cancel" }
        expect(productSales(applyFilters([cancelled])).products).toEqual([])
    })
})

describe("saving the products read (#1988)", () => {
    it("carries on past an order that fails to save, and puts that one off", async () => {
        const quiet = vi.spyOn(console, "error").mockImplementation(() => {})
        const saved = []
        const postpone = vi.fn()
        const failed = await saveEach(
            [{ id: "a" }, { id: "b" }, { id: "c" }],
            async ({ id }) => {
                if (id === "b") throw new Error("refused")
                saved.push(id)
            },
            postpone,
        )
        expect(saved).toEqual(["a", "c"])
        expect(failed).toEqual(["b"])
        expect(postpone).toHaveBeenCalledWith({ id: "b" })
        quiet.mockRestore()
    })
})
