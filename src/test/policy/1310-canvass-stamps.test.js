/**
 * #1310 (spec #1307, finding B1): a Canvass winner and a "No other supplier" note stamp the real
 * person and time, whatever the browser sends; a supplier's created_by can't be changed.
 *
 * The cast:
 *   outsider     Purchasing access, on the request  -> the caller
 *   superAdmin                                       -> the "other person" the browser claims
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { MARKER } from "./support/rows.js"

const svc = () => serviceClient()
const OLD_DATE = "2020-01-01T00:00:00Z"
const requestIds = []

const asSvc = async (query, what) => {
    const { data, error } = await query
    if (error) throw new Error(`${what}: ${error.message}`)
    return data
}

const recent = (iso) => Math.abs(Date.now() - new Date(iso).getTime()) < 5 * 60 * 1000

async function openRequest(title, lines = 1) {
    const purchaser = await clientFor("outsider")
    const made = await purchaser.rpc("purchase_request_open", {
        p_title: `${MARKER} ${title}`,
        p_items: Array.from({ length: lines }, (_, i) => ({ name: `${MARKER} ${title} line ${i + 1}`, quantity: 1, unit: "pc" })),
    })
    if (made.error) throw new Error(`purchase_request_open: ${made.error.message}`)
    requestIds.push(made.data)
    const items = await asSvc(svc().from("purchase_request_items").select("id").eq("request_id", made.data), "items")
    return { id: made.data, items: items.map((i) => i.id) }
}

/** One supplier quoting every line; returns the Canvass and supplier ids. */
async function oneSupplier(request) {
    const client = await clientFor("outsider")
    const added = await client.rpc("canvass_add_supplier", {
        p_request_id: request.id,
        p_supplier: { supplier_name: `${MARKER} Supplier ${Math.random().toString(36).slice(2, 8)}` },
        p_price: {},
    })
    if (added.error) throw new Error(`canvass_add_supplier: ${added.error.message}`)
    for (const item of request.items) {
        const saved = await client.rpc("canvass_save_quote", { p_supplier_id: added.data.supplier.id, p_item_id: item, p_quote: {}, p_price: { unit_price: 100 } })
        if (saved.error) throw new Error(`canvass_save_quote: ${saved.error.message}`)
    }
    return { canvass: added.data.canvass_id, supplier: added.data.supplier.id }
}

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

describe("Canvass stamps (#1310)", () => {
    let request, canvass, supplier

    beforeAll(async () => {
        request = await openRequest("Stamps", 1)
        ;({ canvass, supplier } = await oneSupplier(request))
    })

    it("stamps the note with the caller and now, not the sent person and date", async () => {
        const client = await clientFor("outsider")
        const note = await client
            .from("request_canvass_no_other_supplier")
            .insert({ canvass_id: canvass, reason: "Sole distributor", actor_id: ids.superAdmin, created_at: OLD_DATE })
        expect(note.error).toBeNull()
        let row = await asSvc(svc().from("request_canvass_no_other_supplier").select("actor_id, created_at").eq("canvass_id", canvass).single(), "note")
        expect(row.actor_id).toBe(ids.outsider)
        expect(recent(row.created_at)).toBe(true)

        const edited = await client
            .from("request_canvass_no_other_supplier")
            .update({ reason: "Only one stocks it", actor_id: ids.superAdmin, created_at: OLD_DATE })
            .eq("canvass_id", canvass)
        expect(edited.error).toBeNull()
        row = await asSvc(svc().from("request_canvass_no_other_supplier").select("actor_id, created_at").eq("canvass_id", canvass).single(), "note")
        expect(row.actor_id).toBe(ids.outsider)
        expect(recent(row.created_at)).toBe(true)
    })

    it("stamps the winner with the caller and now, not the sent person and date", async () => {
        const client = await clientFor("outsider")
        const picked = await client
            .from("request_canvass_winners")
            .upsert({ item_id: request.items[0], supplier_id: supplier, reason: "Best price", chosen_by: ids.superAdmin, chosen_at: OLD_DATE }, { onConflict: "item_id" })
        expect(picked.error).toBeNull()
        let row = await asSvc(svc().from("request_canvass_winners").select("chosen_by, chosen_at").eq("item_id", request.items[0]).single(), "winner")
        expect(row.chosen_by).toBe(ids.outsider)
        expect(recent(row.chosen_at)).toBe(true)

        const edited = await client
            .from("request_canvass_winners")
            .update({ reason: "Faster", chosen_by: ids.superAdmin, chosen_at: OLD_DATE })
            .eq("item_id", request.items[0])
        expect(edited.error).toBeNull()
        row = await asSvc(svc().from("request_canvass_winners").select("chosen_by, chosen_at").eq("item_id", request.items[0]).single(), "winner")
        expect(row.chosen_by).toBe(ids.outsider)
        expect(recent(row.chosen_at)).toBe(true)
    })

    it("keeps the original person and time on a reason-only edit by someone else", async () => {
        // The service role is trusted, so it can set a known earlier chooser and time.
        await asSvc(
            svc().from("request_canvass_winners").update({ chosen_by: ids.superAdmin, chosen_at: OLD_DATE }).eq("item_id", request.items[0]).select(),
            "backdate winner",
        )
        const edited = await (await clientFor("outsider"))
            .from("request_canvass_winners")
            .update({ reason: "Use the same reason for all", chosen_by: ids.outsider, chosen_at: new Date().toISOString() })
            .eq("item_id", request.items[0])
        expect(edited.error).toBeNull()
        const row = await asSvc(svc().from("request_canvass_winners").select("chosen_by, chosen_at, reason").eq("item_id", request.items[0]).single(), "winner")
        expect(row.reason).toBe("Use the same reason for all")
        expect(row.chosen_by).toBe(ids.superAdmin)
        expect(new Date(row.chosen_at).toISOString()).toBe(new Date(OLD_DATE).toISOString())
    })

    it("ignores a change to a supplier's created_by", async () => {
        const before = await asSvc(svc().from("request_canvass_suppliers").select("created_by").eq("id", supplier).single(), "supplier")
        const changed = await (await clientFor("outsider"))
            .from("request_canvass_suppliers")
            .update({ created_by: ids.superAdmin })
            .eq("id", supplier)
        expect(changed.error).toBeNull()
        const after = await asSvc(svc().from("request_canvass_suppliers").select("created_by").eq("id", supplier).single(), "supplier")
        expect(after.created_by).toBe(before.created_by)
        expect(after.created_by).not.toBe(ids.superAdmin)
    })
})
