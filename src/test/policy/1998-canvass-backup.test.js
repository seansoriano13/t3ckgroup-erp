/**
 * The backup supplier of a request line (#1998, spec #1994): who may mark one, what it may be, that it
 * goes by itself when it becomes the winner, loses its quote or the winner is cleared, and that each of
 * those leaves a history line on the request (ADR 0061).
 * 20270206170000_1998_canvass_backup.sql
 *
 *   outsider     Purchasing access, on the request  -> marks
 *   dealOwner    Deal Team, a member of the request  -> reads, writes nothing
 *   ordinary     nobody
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"

const svc = () => serviceClient()
const requestIds = []

const ok = async (query, what) => {
    const { data, error } = await query
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}
const as = async (who) => clientFor(who)

/** A request with `lines` lines and a Canvass of three suppliers (A, B, C) that quoted every line. */
async function canvassed(title, lines = 1) {
    const id = await ok(
        (await as("outsider")).rpc("purchase_request_open", {
            p_title: `${MARKER} ${title}`,
            p_items: Array.from({ length: lines }, (_, i) => ({ name: `${MARKER} ${title} line ${i + 1}`, quantity: 1, unit: "pc" })),
        }),
        "open",
    )
    requestIds.push(id)
    await ok(svc().from("purchase_request_members").upsert({ request_id: id, employee_id: ids.dealOwner, side: "sales" }, { onConflict: "request_id,employee_id" }), "member")
    const items = (await ok(svc().from("purchase_request_items").select("id, name").eq("request_id", id).order("name"), "items")).map((i) => i.id)
    const suppliers = []
    for (const letter of ["A", "B", "C"]) {
        const added = await ok(
            (await as("outsider")).rpc("canvass_add_supplier", { p_request_id: id, p_supplier: { supplier_name: `${MARKER} Supplier ${letter}` }, p_price: {} }),
            "supplier",
        )
        suppliers.push(added.supplier.id)
        for (const item of items) {
            await ok((await as("outsider")).rpc("canvass_save_quote", { p_supplier_id: added.supplier.id, p_item_id: item, p_quote: {}, p_price: { unit_price: 100 } }), "quote")
        }
    }
    return { id, items, suppliers }
}

const pick = async (item, supplier, who = "outsider") =>
    (await as(who)).from("request_canvass_winners").upsert({ item_id: item, supplier_id: supplier, reason: "Cheapest" }, { onConflict: "item_id" }).select()
const clearWinner = async (item) => (await as("outsider")).from("request_canvass_winners").delete().eq("item_id", item)
const mark = async (item, supplier, reason = "Slower to deliver", who = "outsider", extra = {}) =>
    (await as(who)).from("request_canvass_backups").upsert({ item_id: item, supplier_id: supplier, reason, ...extra }, { onConflict: "item_id" }).select()
const backupsOf = (item) => ok(svc().from("request_canvass_backups").select("supplier_id, reason, marked_by, marked_at").eq("item_id", item), "backups")
const history = async (request) =>
    ok(svc().from("purchase_request_messages").select("content, author_id, created_at").eq("request_id", request).eq("metadata->>event", "canvass_backup").order("created_at"), "history")
const lastLine = async (request) => (await history(request)).at(-1)?.content

beforeAll(async () => {
    await ensureCastLoaded()
    await ok(svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider), "purchasing flag")
})

afterAll(async () => {
    for (const id of requestIds) {
        await svc().from("request_canvasses").delete().eq("request_id", id)
        await svc().from("purchase_requests").delete().eq("id", id)
    }
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
})

describe("marking a backup", () => {
    let req, a, b, c, item

    beforeAll(async () => {
        req = await canvassed("Marking", 2)
        ;[a, b, c] = req.suppliers
        item = req.items[0]
        await ok(pick(item, a), "pick")
    })

    it("needs a winner on the line first", async () => {
        const refused = await mark(req.items[1], b)
        expect(refused.error.code).toBe("22023")
    })

    it("is never the winner, and needs a quote on the line and one line of why", async () => {
        expect((await mark(item, a)).error.code).toBe("22023")
        expect((await mark(item, "00000000-0000-0000-0000-000000000000")).error.code).toBe("23503")
        expect((await mark(item, b, "   ")).error.code).toBe("22023")
        expect((await mark(item, b, "two\nlines")).error.code).toBe("23514")
        expect((await mark(item, b, "x".repeat(201))).error.code).toBe("23514")
        expect(await backupsOf(item)).toEqual([])
    })

    it("is for those who may pick a winner; others read it or nothing", async () => {
        expect((await mark(item, b, "Sneaky", "dealOwner")).error.code).toBe("42501")
        expect((await mark(item, b, "Sneaky", "ordinary")).error.code).toBe("42501")
        expect(await backupsOf(item)).toEqual([])

        await ok(mark(item, b), "mark")
        const read = await (await as("dealOwner")).from("request_canvass_backups").select("supplier_id").eq("item_id", item)
        expect(read.data).toEqual([{ supplier_id: b }])
        expect((await (await as("ordinary")).from("request_canvass_backups").select("supplier_id").eq("item_id", item)).data).toEqual([])
        await (await as("dealOwner")).from("request_canvass_backups").delete().eq("item_id", item)
        expect(await backupsOf(item)).toHaveLength(1)
    })

    it("is one per line, stamped with who and when, and each change is a history line", async () => {
        const [first] = await backupsOf(item)
        expect(first.marked_by).toBe(ids.outsider)
        expect((await history(req.id)).at(-1)).toMatchObject({ author_id: ids.outsider })
        expect(await lastLine(req.id)).toContain("Supplier B marked as backup. Why it lost: Slower to deliver")

        await ok(mark(item, c, "  Dearer  ", "outsider", { marked_by: ids.dealOwner, marked_at: "2001-01-01T00:00:00Z" }), "change")
        const rows = await backupsOf(item)
        expect(rows).toEqual([expect.objectContaining({ supplier_id: c, reason: "Dearer", marked_by: ids.outsider })])
        expect(rows[0].marked_at > "2002").toBe(true)
        expect(await lastLine(req.id)).toMatch(/backup .*Supplier B → .*Supplier C\. Why it lost: Dearer/)

        await ok(mark(item, c, "No stock"), "reword")
        expect(await lastLine(req.id)).toContain('"Dearer" → "No stock"')

        await ok((await as("outsider")).from("request_canvass_backups").delete().eq("item_id", item).select(), "remove")
        expect(await lastLine(req.id)).toMatch(/backup .*Supplier C removed\./)
    })
})

describe("the mark goes by itself", () => {
    let req, a, b, c

    beforeAll(async () => {
        req = await canvassed("Goes", 6)
        ;[a, b, c] = req.suppliers
        for (const item of req.items) {
            await ok(pick(item, a), "pick")
            await ok(mark(item, b), "mark")
        }
    })

    it("when the backup is made the winner, by the ordinary pick", async () => {
        const item = req.items[0]
        await ok(pick(item, b), "use backup")
        expect(await backupsOf(item)).toEqual([])
        expect(await lastLine(req.id)).toMatch(/Supplier B was the backup and is now the winner\./)
    })

    it("stays when another supplier is picked", async () => {
        const item = req.items[1]
        await ok(pick(item, c), "pick c")
        expect((await backupsOf(item))[0].supplier_id).toBe(b)
    })

    it("when the winner is cleared", async () => {
        const item = req.items[2]
        await ok(clearWinner(item), "clear")
        expect(await backupsOf(item)).toEqual([])
        expect(await lastLine(req.id)).toMatch(/backup .*Supplier B removed, because the winner was cleared\./)
    })

    it("when its quote is removed, and when the winner's quote is", async () => {
        const quoteOf = async (supplier, item) =>
            (await ok(svc().from("request_canvass_quotes").select("id").eq("supplier_id", supplier).eq("item_id", item).single(), "quote")).id
        await ok((await as("outsider")).from("request_canvass_quotes").delete().eq("id", await quoteOf(b, req.items[3])).select(), "remove quote")
        expect(await backupsOf(req.items[3])).toEqual([])
        expect(await lastLine(req.id)).toMatch(/backup .*Supplier B removed with its quote\./)

        await ok((await as("outsider")).from("request_canvass_quotes").delete().eq("id", await quoteOf(a, req.items[4])).select(), "remove winner's quote")
        expect(await backupsOf(req.items[4])).toEqual([])
        expect(await lastLine(req.id)).toContain("because the winner was cleared")
    })

    it("follows its quote when the quote moves to another line", async () => {
        const other = await canvassed("Moving", 2)
        const [from, to] = other.items
        await ok(svc().from("request_canvass_quotes").delete().eq("item_id", to), "free the line")
        await ok(pick(from, other.suppliers[0]), "pick")
        await ok(mark(from, other.suppliers[1]), "mark")
        const before = (await history(other.id)).length
        await ok(svc().from("request_canvass_quotes").update({ item_id: to }).eq("item_id", from), "move")
        expect((await backupsOf(to))[0].supplier_id).toBe(other.suppliers[1])
        expect(await history(other.id)).toHaveLength(before)
    })

    it("when its supplier is taken off the Canvass, naming the supplier", async () => {
        // Line 6 still has B as backup; line 2 too. A fourth supplier keeps the winners covered.
        await ok((await as("outsider")).rpc("canvass_add_supplier", { p_request_id: req.id, p_supplier: { supplier_name: `${MARKER} Supplier D` }, p_price: {} }), "fourth")
        const before = (await history(req.id)).length
        await ok((await as("outsider")).from("request_canvass_suppliers").delete().eq("id", b).select(), "remove supplier")
        expect(await backupsOf(req.items[5])).toEqual([])
        const added = (await history(req.id)).slice(before).map((m) => m.content)
        expect(added.length).toBeGreaterThan(0)
        for (const line of added) expect(line).toContain("Supplier B")
    })
})

describe("a line that is over", () => {
    it("takes no backup once cancelled, and its backup can still be used on Cannot source", async () => {
        const req = await canvassed("Over", 2)
        const [a, b] = req.suppliers
        const [cancelled, unsourced] = req.items
        for (const item of req.items) await ok(pick(item, a), "pick")
        await ok(mark(unsourced, b), "mark")
        await ok(svc().from("purchase_request_items").update({ status: "cancelled" }).eq("id", cancelled), "cancel")
        await ok(svc().from("purchase_request_items").update({ status: "cannot_source" }).eq("id", unsourced), "cannot source")
        expect((await mark(cancelled, b)).error.code).toBe("22023")
        await ok(pick(unsourced, b), "use the backup")
        expect(await backupsOf(unsourced)).toEqual([])
    })

    it("goes with its request without a history line getting in the way", async () => {
        const req = await canvassed("Deleted")
        await ok(pick(req.items[0], req.suppliers[0]), "pick")
        await ok(mark(req.items[0], req.suppliers[1]), "mark")
        await ok(svc().from("purchase_requests").delete().eq("id", req.id), "delete")
        expect(await backupsOf(req.items[0])).toEqual([])
    })
})
