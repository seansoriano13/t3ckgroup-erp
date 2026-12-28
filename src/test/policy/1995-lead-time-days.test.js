/**
 * A supplier's lead time on a Canvass is a number of days (#1995, spec #1994): the text beside it
 * is the note, the database reads days from a clear text, and a change leaves a line in the
 * request's chat that notifies nobody.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"

const svc = () => serviceClient()
let requestId

const asSvc = async (query, what) => {
    const { data, error } = await query
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}

async function add(supplier, who = "outsider") {
    const client = await clientFor(who)
    return client.rpc("canvass_add_supplier", {
        p_request_id: requestId,
        p_supplier: { supplier_name: `[policy-tier] Redleaf ${Math.random().toString(36).slice(2, 8)}`, ...supplier },
        p_price: {},
    })
}

const added = async (supplier) => {
    const { data, error } = await add(supplier)
    if (error) throw new Error(error.message)
    return data.supplier
}

async function edit(id, patch, who = "outsider") {
    const client = await clientFor(who)
    return client.from("request_canvass_suppliers").update(patch).eq("id", id).select("lead_time, lead_time_days")
}

const lines = async (supplierId) =>
    (await asSvc(svc().from("purchase_request_messages").select("author_id, content, metadata").eq("request_id", requestId).order("created_at"), "chat"))
        .filter((m) => m.metadata?.event === "canvass_lead_time" && m.metadata.supplier_id === supplierId)

beforeAll(async () => {
    await ensureCastLoaded()
    await asSvc(svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider), "purchasing flag")
    const purchaser = await clientFor("outsider")
    const made = await purchaser.rpc("purchase_request_open", {
        p_title: "[policy-tier] Lead time",
        p_items: [{ name: "[policy-tier] Lead time line", quantity: 1, unit: "pc" }],
    })
    if (made.error) throw new Error(made.error.message)
    requestId = made.data
})

afterAll(async () => {
    await svc().from("request_canvasses").delete().eq("request_id", requestId)
    await svc().from("purchase_request_items").delete().eq("request_id", requestId)
    await svc().from("purchase_request_messages").delete().eq("request_id", requestId)
    await svc().from("purchase_request_members").delete().eq("request_id", requestId)
    await svc().from("purchase_requests").delete().eq("id", requestId)
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
})

describe("reading days from a text", () => {
    it.each([
        ["10 days", 10],
        ["1 day", 1],
        ["14 calendar days", 14],
        [" 2 Weeks. ", 14],
        ["1 month", 30],
        ["2 to 3 weeks", 21],
        ["2-3 weeks", 21],
        ["2 – 3 weeks", 21],
        ["3 to 2 weeks", 21],
        ["ex stock", null],
        ["14", null],
        ["10 working days", null],
        ["2 weeks after down payment", null],
        ["about 2 weeks", null],
        ["0 days", null],
        ["9999 months", null],
        ["", null],
        [null, null],
    ])("%j gives %j", async (text, days) => {
        const { rows } = await sql().query("select public.lead_time_days_from_text($1) as days", [text])
        expect(rows[0].days).toBe(days)
    })
})

describe("saving a supplier", () => {
    it("reads days from a clear text and keeps the text as the note", async () => {
        expect(await added({ lead_time: "2 to 3 weeks" })).toMatchObject({ lead_time: "2 to 3 weeks", lead_time_days: 21 })
        expect(await added({ lead_time: "ex stock" })).toMatchObject({ lead_time: "ex stock", lead_time_days: null })
    })

    it("keeps the days typed over what the note says", async () => {
        const supplier = await added({ lead_time: "2 weeks", lead_time_days: 25 })
        expect(supplier).toMatchObject({ lead_time: "2 weeks", lead_time_days: 25 })
        expect((await edit(supplier.id, { lead_time: "3 weeks" })).data).toEqual([{ lead_time: "3 weeks", lead_time_days: 25 }])
    })

    it("serves an older app copy that edits only the text", async () => {
        const supplier = await added({ lead_time: "2 weeks" })
        expect((await edit(supplier.id, { lead_time: "1 month" })).data).toEqual([{ lead_time: "1 month", lead_time_days: 30 }])
        expect((await edit(supplier.id, { lead_time: "from Manila" })).data).toEqual([{ lead_time: "from Manila", lead_time_days: 30 }])
    })

    it("lets the days be cleared", async () => {
        const supplier = await added({ lead_time: "2 weeks" })
        expect((await edit(supplier.id, { lead_time_days: null })).data).toEqual([{ lead_time: "2 weeks", lead_time_days: null }])
    })

    it("takes only 1 to 999 days", async () => {
        for (const lead_time_days of [0, -1, 1000]) {
            expect((await add({ lead_time_days })).error?.code, String(lead_time_days)).toBe("23514")
        }
    })

    it("is refused to someone who only reads the Canvass", async () => {
        const supplier = await added({ lead_time_days: 5 })
        expect((await add({ lead_time_days: 5 }, "ordinary")).error?.code).toBe("42501")
        expect((await edit(supplier.id, { lead_time_days: 9 }, "ordinary")).data).toEqual([])
    })
})

describe("history", () => {
    it("says who set and changed the lead time, from what to what", async () => {
        const supplier = await added({ lead_time: "ex stock" })
        await edit(supplier.id, { lead_time_days: 3 })
        await edit(supplier.id, { lead_time_days: 3, quality_note: "ISO 9001" })
        await edit(supplier.id, { lead_time_days: null, lead_time: null })

        const written = await lines(supplier.id)
        expect(written.map((m) => m.author_id)).toEqual([ids.outsider, ids.outsider, ids.outsider])
        expect(written[0].content).toContain(`lead time of ${supplier.supplier_name} is "ex stock".`)
        expect(written[1].content).toContain('changed from "ex stock" to 3 days (note: ex stock).')
        expect(written[2].content).toContain("changed from 3 days (note: ex stock) to blank.")
        expect(written[0].content).toMatch(/^CNV_\d{4}: /)
    })

    it("writes no line for a supplier added with no lead time, and notifies nobody", async () => {
        const count = async () => (await sql().query("select count(*)::integer as n from public.notifications")).rows[0].n
        const before = await count()
        const supplier = await added({})
        expect(await lines(supplier.id)).toEqual([])
        await edit(supplier.id, { lead_time_days: 7 })
        expect(await lines(supplier.id)).toHaveLength(1)
        expect(await count()).toBe(before)
    })
})
