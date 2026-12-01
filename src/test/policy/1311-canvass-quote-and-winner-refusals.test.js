/**
 * #1311 (spec #1307, findings B2 and B4): a Cancelled or Cannot source line takes no quote, and a
 * person without Purchasing who picks a winner is told they are not allowed, whatever the supplier
 * count. (B3, the past "valid until" warning, is a form warning: CanvassSupplierDialog.test.jsx.)
 *
 * The cast:
 *   outsider   Purchasing access -> the purchaser
 *   ordinary   no Purchasing     -> the person who may not pick a winner
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"

const svc = () => serviceClient()
const requestIds = []

const asSvc = async (query, what) => {
    const { data, error } = await query
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}

async function openRequest(title, lines) {
    const purchaser = await clientFor("outsider")
    const made = await purchaser.rpc("purchase_request_open", {
        p_title: `${MARKER} ${title}`,
        p_items: Array.from({ length: lines }, (_, i) => ({ name: `${MARKER} ${title} line ${i + 1}`, quantity: 1, unit: "pc" })),
    })
    if (made.error) throw new Error(`purchase_request_open: ${made.error.message}`)
    requestIds.push(made.data)
    const items = await asSvc(svc().from("purchase_request_items").select("id").eq("request_id", made.data).order("created_at"), "items")
    return { id: made.data, items: items.map((i) => i.id) }
}

async function addSupplier(requestId) {
    const added = await (await clientFor("outsider")).rpc("canvass_add_supplier", {
        p_request_id: requestId,
        p_supplier: { supplier_name: `${MARKER} Supplier ${Math.random().toString(36).slice(2, 8)}` },
        p_price: {},
    })
    if (added.error) throw new Error(`canvass_add_supplier: ${added.error.message}`)
    return added.data.supplier.id
}

const saveQuote = async (supplier, item) =>
    (await clientFor("outsider")).rpc("canvass_save_quote", { p_supplier_id: supplier, p_item_id: item, p_quote: {}, p_price: { unit_price: 100 } })

beforeAll(async () => {
    await ensureCastLoaded()
    await asSvc(svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider), "purchasing flag")
})

afterAll(async () => {
    for (const id of requestIds) {
        await svc().from("request_canvasses").delete().eq("request_id", id)
        await svc().from("purchase_request_items").delete().eq("request_id", id)
        await svc().from("purchase_request_messages").delete().eq("request_id", id)
        await svc().from("purchase_request_members").delete().eq("request_id", id)
        await svc().from("purchase_requests").delete().eq("id", id)
    }
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
})

describe("quotes on closed lines (#1311 B2)", () => {
    it("refuses a quote on a Cancelled or Cannot source line, with a plain message", async () => {
        const request = await openRequest("Closed lines", 3)
        const supplier = await addSupplier(request.id)
        await asSvc(svc().from("purchase_request_items").update({ status: "cancelled" }).eq("id", request.items[0]), "cancel")
        await asSvc(svc().from("purchase_request_items").update({ status: "cannot_source" }).eq("id", request.items[1]), "cannot source")

        const cancelled = await saveQuote(supplier, request.items[0])
        expect(cancelled.error?.code).toBe("22023")
        expect(cancelled.error.message).toBe("This line is Cancelled, so it can't take a quote.")

        const unsourced = await saveQuote(supplier, request.items[1])
        expect(unsourced.error?.code).toBe("22023")
        expect(unsourced.error.message).toBe("This line is Cannot source, so it can't take a quote.")

        const quotes = await asSvc(svc().from("request_canvass_quotes").select("id").in("item_id", request.items.slice(0, 2)), "quotes")
        expect(quotes).toEqual([])

        const open = await saveQuote(supplier, request.items[2])
        expect(open.error).toBeNull()
    })
})

describe("a winner picked by someone without Purchasing (#1311 B4)", () => {
    it("is told they are not allowed, even when the suppliers are short", async () => {
        const request = await openRequest("Not allowed", 1)
        const supplier = await addSupplier(request.id)
        expect((await saveQuote(supplier, request.items[0])).error).toBeNull()

        const picked = await (await clientFor("ordinary"))
            .from("request_canvass_winners")
            .insert({ item_id: request.items[0], supplier_id: supplier, reason: "Best price" })
        expect(picked.error?.code).toBe("42501")
        expect(picked.error.message).toMatch(/not allowed/i)
        expect(picked.error.message).not.toMatch(/three suppliers/i)
    })
})
