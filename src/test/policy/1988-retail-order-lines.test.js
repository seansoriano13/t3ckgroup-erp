/**
 * Issue #1988 (spec #1984) — the products on a Retail Order.
 *
 * The service role plays the sync: it is the only writer. Readers are whoever may read the
 * order. Made-up values only.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { closeSql, serviceClient, sql } from "./support/stack.js"
import { clientFor, ensureCastLoaded, ids } from "./support/cast.js"
import { trySetAccess } from "./support/access.js"

const svc = () => serviceClient()
const NUMBERS = ["S9880001", "S9880002"]
const line = (id, name, quantity = 1) => ({ odoo_line_id: id, odoo_product_id: id + 100, product_name: name, quantity, unit_price: 250 })

let orderId
let reader
let outsider

const save = (lines, id = orderId) => svc().rpc("save_retail_order_lines", { p_order_id: id, p_lines: lines })
const stored = async () =>
    (await svc().from("retail_order_lines").select("product_name").eq("retail_order_id", orderId).order("odoo_line_id")).data.map((l) => l.product_name)
const orderRow = async () =>
    (await sql().query(
        "select amount, lines_tried_on::text, lines_due_on::text, ((now() at time zone 'Asia/Manila')::date)::text as today, ((now() at time zone 'Asia/Manila')::date + 1)::text as tomorrow from public.retail_orders where id = $1",
        [orderId],
    )).rows[0]
const history = async () =>
    (await svc().from("system_audit_logs").select("author_id, content").eq("entity_type", "RETAIL_ORDER").eq("entity_id", orderId).order("created_at")).data

beforeAll(async () => {
    await ensureCastLoaded()
    const granted = await trySetAccess(await clientFor("superAdmin"), ids.ordinary, "retail", true)
    if (!granted.ok) throw new Error(granted.message)
    reader = await clientFor("ordinary")
    outsider = await clientFor("outsider")
    const { data, error } = await svc()
        .from("retail_orders")
        .insert({ odoo_so_number: NUMBERS[0], odoo_so_id: 988001, marketplace: "Test Shop", partner_name: "Test Shop", amount: 900, odoo_state: "sale" })
        .select("id")
        .single()
    if (error) throw error
    orderId = data.id
})

afterAll(async () => {
    await svc().from("system_audit_logs").delete().eq("entity_type", "RETAIL_ORDER").eq("entity_id", orderId)
    await svc().from("retail_orders").delete().in("odoo_so_number", NUMBERS)
    await trySetAccess(await clientFor("superAdmin"), ids.ordinary, "retail", false)
    await closeSql()
})

describe("retail_order_lines (#1988)", () => {
    it("makes a newly stored order due today, and leaves its amount alone", async () => {
        const row = await orderRow()
        expect(row.lines_due_on).toBe(row.today)
        expect(row.lines_tried_on).toBeNull()
    })

    it("tries an order Odoo does not know again the next day", async () => {
        expect((await save(null)).error).toBeNull()
        const row = await orderRow()
        expect(row.lines_tried_on).toBe(row.today)
        expect(row.lines_due_on).toBe(row.tomorrow)
        expect(await stored()).toEqual([])
        expect(await history()).toEqual([])
    })

    it("stores every product, replaces rather than doubles them, and writes history naming nobody", async () => {
        const two = [line(1, "Test Tent", 2), line(2, "Test Mat")]
        expect((await save(two)).error).toBeNull()
        expect((await save(two)).error).toBeNull()
        expect(await stored()).toEqual(["Test Tent", "Test Mat"])

        await save([line(1, "Test Tent", 3)])
        expect(await stored()).toEqual(["Test Tent"])

        const row = await orderRow()
        expect(row.lines_due_on).toBeNull()
        expect(Number(row.amount)).toBe(900)

        const lines = await history()
        expect(lines.map((h) => h.content)).toEqual([
            "Products on S9880001 read from Odoo: was no product, now 2 x Test Tent at 250, 1 x Test Mat at 250.",
            "Products on S9880001 read from Odoo: was 2 x Test Tent at 250, 1 x Test Mat at 250, now 3 x Test Tent at 250.",
        ])
        expect(lines.every((h) => h.author_id === null)).toBe(true)
    })

    it("keeps stored products when Odoo no longer returns the order", async () => {
        await save(null)
        expect(await stored()).toEqual(["Test Tent"])
    })

    it("reads an order again when its amount or state changes", async () => {
        await svc().from("retail_orders").update({ buyer_name: "Test Buyer" }).eq("id", orderId)
        expect((await orderRow()).lines_due_on).toBeNull()

        await svc().from("retail_orders").update({ odoo_state: "cancel" }).eq("id", orderId)
        const row = await orderRow()
        expect(row.lines_due_on).toBe(row.today)
    })

    it("shows the lines to those who may read the order, and to nobody else", async () => {
        const seen = await reader.from("retail_orders").select("id, retail_order_lines(product_name)").eq("id", orderId)
        expect(seen.data[0].retail_order_lines).toEqual([{ product_name: "Test Tent" }])

        const hidden = await outsider.from("retail_order_lines").select("id").eq("retail_order_id", orderId)
        expect(hidden.error).toBeNull()
        expect(hidden.data).toEqual([])
    })

    it("lets no person write lines, not even a reader", async () => {
        const insert = await reader.from("retail_order_lines").insert({ ...line(9, "Sneaked"), retail_order_id: orderId })
        expect(insert.error).not.toBeNull()
        const change = await reader.from("retail_order_lines").update({ quantity: 99 }).eq("retail_order_id", orderId)
        expect(change.error).not.toBeNull()
        const drop = await reader.from("retail_order_lines").delete().eq("retail_order_id", orderId)
        expect(drop.error).not.toBeNull()
        const rpc = await reader.rpc("save_retail_order_lines", { p_order_id: orderId, p_lines: [] })
        expect(rpc.error).not.toBeNull()
        expect(await stored()).toEqual(["Test Tent"])
    })
})
