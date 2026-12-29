/**
 * Blind count (#2010, spec #2009), against the real database: what the person counting can read, what a saved
 * count does, and who hears of a difference.
 *
 * `outsider` has Purchasing access, raises the IPAS and prepares the slips. `warehouse` and `dealOwner` are on
 * the Warehouse list, `technical` on the Technical list.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { raiseAsPurchaser } from "./support/ipas.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)

let poSeq = 0
const nextPo = () => `P8${String(64000 + (poSeq += 1)).padStart(6, "0")}`

const odooCopy = (po) => ({
    po: { id: 996000 + poSeq, name: po, state: "purchase", company: "T3ck Trading", company_id: 1, currency: "Php", origin: null, partner_ref: null },
    supplier: { id: 553, name: "Scorpe Technologies", contact: null },
    lines: [
        { line_id: 946000 + poSeq * 10, product_id: 5350, name: "Cutter", quantity: 6, unit: "Unit", price_unit: 1250, price_subtotal: 7500, taxes: [], analytic: [], brand: "SCORPE" },
    ],
    receipts: { status: "pending", done: 0, total: 1 },
    bills: { count: 0, draft: 0 },
})

async function raiseIpas() {
    const po = nextPo()
    const { data, error } = await raiseAsPurchaser({
        p_po_number: po,
        p_priority: "high",
        p_source: "local",
        p_purpose: "inventory",
        p_sor_ids: [],
        p_remarks: null,
        p_odoo_copy: odooCopy(po),
    })
    if (error) throw new Error(`ipas_create ${po}: ${error.message}`)
    return data
}

const HEADER = { origin: "purchasing", check_warehouse: true, check_technical: true, priority: "high", entity: "T3ck Trading" }
const TECHNICAL_ONLY = { ...HEADER, check_warehouse: false }

/** A submitted slip (as the warehouse member), with one P0 line. Returns its id. */
const PREPARER = "outsider"

/** A slip with one P0 line of 6 and one typed line of 4, submitted by the preparer. */
async function slipToCount(header = HEADER, preparer = PREPARER) {
    const ipas = await raiseIpas()
    const lines = [
        { kind: "po_line", ipas_id: ipas.id, odoo_po_line_id: ipas.odoo_copy.lines[0].line_id, quantity: 6 },
        { kind: "typed", description: "Cable", unit: "Pcs", quantity: 4 },
    ]
    const made = await rpc(preparer, "transmittal_create", { p_fields: header, p_product_ids: [], p_reference_ids: [], p_lines: lines })
    if (made.error) throw new Error(`transmittal_create: ${made.error.message}`)
    const submitted = await rpc(preparer, "transmittal_submit", { p_transmittal_id: made.data.id })
    if (submitted.error) throw new Error(`transmittal_submit: ${submitted.error.message}`)
    const stored = await linesOf(made.data.id)
    return { id: made.data.id, ipas, cutter: stored[0].id, cable: stored[1].id, header, lines }
}

async function linesOf(slipId) {
    const { data, error } = await svc().from("transmittal_lines").select("*").eq("transmittal_id", slipId).order("position")
    if (error) throw error
    return data
}

const readLines = async (who, slipId) => {
    const { data, error } = await (await clientFor(who)).from("transmittal_lines").select("*").eq("transmittal_id", slipId).order("position")
    if (error) throw error
    return data
}
const view = async (who, slipId) => {
    const { data, error } = await rpc(who, "transmittal_blind_view", { p_transmittal_ids: [slipId] })
    if (error) throw error
    return data
}
const count = (who, slip, counts) =>
    rpc(who, "transmittal_save_counts", {
        p_transmittal_id: slip.id,
        p_counts: Object.entries(counts).map(([name, n]) => ({ line_id: slip[name], count: n })),
    })
const rate = (who, slip, line, extra = {}) =>
    rpc(who, "transmittal_rate", { p_transmittal_id: slip.id, p_line_ratings: [{ line_id: slip[line], rating: "gc", ...extra }] })

const messagesOf = async (who, slipId) => {
    const { data, error } = await (await clientFor(who)).from("transmittal_messages").select("content, metadata").eq("transmittal_id", slipId).order("created_at")
    if (error) throw error
    return data
}
const eventsOf = async (who, slipId) => {
    const { data, error } = await (await clientFor(who)).from("pms_handoff_events").select("kind, detail").eq("record_id", slipId)
    if (error) throw error
    return data
}
const noticesFor = async (who, slipId, type) => {
    const { data, error } = await svc().from("notifications").select("type, message").eq("recipient_id", ids[who]).eq("reference_id", slipId).eq("type", type)
    if (error) throw error
    return data
}
const setBlind = async (on) => {
    const { error } = await rpc("superAdmin", "transmittal_set_blind_count", { p_on: on })
    if (error) throw new Error(`transmittal_set_blind_count: ${error.message}`)
}

beforeAll(async () => {
    await ensureCastLoaded()
    const flag = await svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider)
    if (flag.error) throw flag.error
    for (const [who, listKey] of [["warehouse", "transmittal_warehouse"], ["dealOwner", "transmittal_warehouse"], ["technical", "transmittal_technical"]]) {
        const { error } = await svc().from("ipas_signer_lists").upsert({ list_key: listKey, employee_id: ids[who] }, { onConflict: "list_key,employee_id" })
        if (error) throw new Error(`Seeding ${listKey}: ${error.message}`)
    }
    await setBlind(true)
})

afterAll(async () => {
    await setBlind(true)
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
    await svc().from("ipas_signer_lists").delete().in("list_key", ["transmittal_warehouse", "transmittal_technical"]).in("employee_id", [ids.warehouse, ids.dealOwner, ids.technical])
})

describe("the expected number before the count is saved", () => {
    it("isn't in anything the counter can read", async () => {
        const slip = await slipToCount()

        expect(await readLines("warehouse", slip.id)).toEqual([])
        const filtered = await (await clientFor("warehouse")).from("transmittal_lines").select("quantity").eq("id", slip.cutter)
        expect(filtered.data).toEqual([])
        const embedded = await (await clientFor("warehouse")).from("transmittals").select("lines:transmittal_lines(*)").eq("id", slip.id).single()
        expect(embedded.data.lines).toEqual([])

        const { lines } = await view("warehouse", slip.id)
        expect(lines.map((l) => l.description)).toEqual(["Cutter", "Cable"])
        for (const line of lines) {
            expect(line.quantity_hidden).toBe(true)
            expect(line).not.toHaveProperty("quantity")
            expect(line).not.toHaveProperty("quantity_received")
            expect(line).not.toHaveProperty("over_claim_remark")
            expect(line).not.toHaveProperty("box_quantity")
        }
        const refs = await rpc("warehouse", "transmittal_line_refs", { p_transmittal_id: slip.id })
        expect(refs.data).toHaveLength(2)
        expect(Object.keys(refs.data[0])).not.toContain("quantity")
        const own = await rpc("warehouse", "_transmittal_blind_line_ids", { p_employee: ids.warehouse })
        expect(own.error).toBeTruthy()
    })

    it("isn't on the Repair list either, until the count is saved", async () => {
        const slip = await slipToCount()
        const rated = await rpc("warehouse", "transmittal_rate", {
            p_transmittal_id: slip.id, p_line_ratings: [{ line_id: slip.cutter, rating: "na", remark: "Bent" }],
        })
        expect(rated.error).toBeNull()
        const item = async (who) => (await rpc(who, "repair_list")).data.find((r) => r.transmittal_id === slip.id)
        const stored = (await linesOf(slip.id))[0].quantity

        expect((await item("warehouse")).quantity).toBeNull()
        const direct = await (await clientFor("warehouse")).from("repairs").select("quantity").eq("transmittal_line_id", slip.cutter)
        expect(direct.data).toEqual([])
        expect((await item("technical")).quantity).toBe(stored)

        expect((await count("warehouse", slip, { cutter: stored })).error).toBeNull()
        expect((await item("warehouse")).quantity).toBe(stored)
    })

    it("is read as before by the preparer, Technical and a preparer who is on the Warehouse list", async () => {
        const slip = await slipToCount()
        for (const who of [PREPARER, "technical"]) {
            expect((await readLines(who, slip.id)).map((l) => Number(l.quantity)), who).toEqual([6, 4])
            expect((await view(who, slip.id)).lines, who).toEqual([])
        }
        const own = await slipToCount(HEADER, "warehouse")
        expect(await readLines("warehouse", own.id)).toHaveLength(2)
        expect(await readLines("dealOwner", own.id)).toHaveLength(0)
    })

    it("is hidden from Technical, not the Warehouse, on a slip with no Warehouse checking", async () => {
        const slip = await slipToCount(TECHNICAL_ONLY)
        expect(await readLines("technical", slip.id)).toHaveLength(0)
        expect(await readLines("warehouse", slip.id)).toHaveLength(2)

        const saved = await count("technical", slip, { cutter: 6 })
        expect(saved.error).toBeNull()
        expect((await readLines("technical", slip.id)).map((l) => l.description)).toEqual(["Cutter"])
    })

    it("can't be worked out by editing the slip or sending a quantity received with a rating", async () => {
        const slip = await slipToCount()

        for (const n of [6, 5]) {
            const { error } = await rate("warehouse", slip, "cutter", { quantity_received: n })
            expect(error?.message, `quantity_received ${n}`).toMatch(/count line 1 first/)
        }
        // A rating on its own still saves.
        expect((await rate("warehouse", slip, "cutter")).error).toBeNull()

        const flag = await svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.warehouse)
        expect(flag.error).toBeNull()
        const edit = await rpc("warehouse", "transmittal_update_draft", {
            p_transmittal_id: slip.id, p_fields: slip.header, p_product_ids: [], p_reference_ids: [], p_lines: slip.lines,
        })
        await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.warehouse)
        expect(edit.error?.message).toMatch(/count the lines/)
    })
})

describe("saving counts", () => {
    it("takes some lines now and the rest later, and a matching count is final at once", async () => {
        const slip = await slipToCount()

        const first = await count("warehouse", slip, { cutter: 6 })
        expect(first.data.results).toEqual([{ line_id: slip.cutter, result: "matched" }])
        expect((await readLines("warehouse", slip.id)).map((l) => [l.description, Number(l.quantity), l.quantity_received])).toEqual([["Cutter", 6, null]])
        expect((await view("warehouse", slip.id)).lines.map((l) => l.id)).toEqual([slip.cable])

        expect((await count("warehouse", slip, { cable: 4 })).error).toBeNull()
        expect(await readLines("warehouse", slip.id)).toHaveLength(2)
        expect(await noticesFor(PREPARER, slip.id, "TRANSMITTAL_COUNT_DIFFERENCE")).toEqual([])
    })

    it("asks for one more count without saying which way, then accepts the same one and tells Purchasing", async () => {
        const slip = await slipToCount()

        const first = await count("warehouse", slip, { cutter: 5, cable: 9 })
        expect(first.data.results.map((r) => r.result)).toEqual(["again", "again"])
        expect(await readLines("warehouse", slip.id)).toHaveLength(0)
        expect((await linesOf(slip.id)).map((l) => l.quantity_received)).toEqual([null, null])
        for (const text of [(await messagesOf("warehouse", slip.id)).at(-1).content, (await eventsOf("warehouse", slip.id)).find((e) => e.kind === "counted").detail.changes]) {
            expect(text).toContain("counted 5")
            expect(text).not.toMatch(/expected|short|over|\b6\b|\b4\b/i)
        }
        expect(await noticesFor(PREPARER, slip.id, "TRANSMITTAL_COUNT_DIFFERENCE")).toEqual([])

        const second = await count("warehouse", slip, { cutter: 5, cable: 7 })
        expect(second.data.results.map((r) => r.result)).toEqual(["short", "over"])
        expect((await readLines("warehouse", slip.id)).map((l) => Number(l.quantity_received))).toEqual([5, 7])
        const { counts } = await view("warehouse", slip.id)
        expect(counts.filter((c) => c.line_id === slip.cable).map((c) => [c.attempt, Number(c.counted), c.is_final])).toEqual([[1, 9, false], [2, 7, true]])
        expect((await messagesOf("warehouse", slip.id)).at(-1).content).toContain("counted 5 Unit, expected 6, 1 short.")

        const notices = await noticesFor(PREPARER, slip.id, "TRANSMITTAL_COUNT_DIFFERENCE")
        expect(notices).toHaveLength(1)
        expect(notices[0].message).toContain("Cutter: 1 short (counted 5, expected 6)")
        expect(notices[0].message).toContain("Cable: 3 over (counted 7, expected 4)")
        expect(await noticesFor("warehouse", slip.id, "TRANSMITTAL_COUNT_DIFFERENCE")).toEqual([])

        // Final: no third try.
        expect((await count("warehouse", slip, { cutter: 6 })).error).toBeTruthy()
    })

    it("keeps the counted result when the line is rated, and still takes a correction", async () => {
        const slip = await slipToCount()
        await count("warehouse", slip, { cutter: 5 })
        await count("warehouse", slip, { cutter: 5 })
        const received = async () => (await linesOf(slip.id))[0].quantity_received

        expect((await rate("warehouse", slip, "cutter")).error).toBeNull()
        expect(Number(await received())).toBe(5)
        expect((await rate("warehouse", slip, "cutter", { quantity_received: 6 })).error).toBeNull()
        expect(await received()).toBeNull()
    })

    it("is for the checking list only", async () => {
        const slip = await slipToCount()
        for (const who of ["technical", "ordinary", PREPARER]) {
            expect((await count(who, slip, { cutter: 6 })).error, who).toBeTruthy()
        }
        expect((await count("warehouse", slip, { cutter: -1 })).error).toBeTruthy()
        expect((await count("warehouse", slip, { cutter: "NaN" })).error).toBeTruthy()
        const direct = await (await clientFor("warehouse")).from("transmittal_line_counts")
            .insert({ transmittal_id: slip.id, line_id: slip.cutter, attempt: 1, counted: 6, is_final: true, counted_by: ids.warehouse })
        expect(direct.error).toBeTruthy()
    })

    it("doesn't block signing with a line still uncounted", async () => {
        const slip = await slipToCount()
        await rate("warehouse", slip, "cutter")
        await rate("warehouse", slip, "cable")
        const signed = await rpc("warehouse", "transmittal_complete_stage", {
            p_transmittal_id: slip.id, p_stage: "warehouse_checking", p_other_signer_id: ids.dealOwner,
            p_other_signer_name: null, p_remarks: null, p_no_pictures_reason: "No camera", p_sign_as_second: false,
        })
        expect(signed.error).toBeNull()
        expect(await readLines("warehouse", slip.id)).toHaveLength(2)
    })
})

describe("editing a slip that was counted", () => {
    const edit = (slip, ids_, quantities) =>
        rpc(PREPARER, "transmittal_update_draft", {
            p_transmittal_id: slip.id, p_fields: slip.header, p_product_ids: [], p_reference_ids: [],
            p_lines: slip.lines.map((line, i) => ({ ...line, id: ids_[i], quantity: quantities[i] })),
        })

    it("keeps the counts of an unchanged line and starts over where the number changed", async () => {
        const slip = await slipToCount()
        await count("warehouse", slip, { cutter: 5, cable: 4 })
        await count("warehouse", slip, { cutter: 5 })

        expect((await edit(slip, [slip.cutter, slip.cable], [6, 8])).error).toBeNull()

        const { lines, counts } = await view("warehouse", slip.id)
        expect(lines.map((l) => l.id)).toEqual([slip.cable])
        expect(counts.map((c) => c.line_id)).toEqual([slip.cutter, slip.cutter])
        expect(Number((await linesOf(slip.id))[0].quantity_received)).toBe(5)
        expect((await count("warehouse", slip, { cable: 8 })).data.results[0].result).toBe("matched")
    })

    it("keeps the note of the edit, which spells out quantities, from whoever is still counting", async () => {
        const slip = await slipToCount()
        // The counter has posted, so chat notices reach them.
        await (await clientFor("warehouse")).from("transmittal_messages").insert({ transmittal_id: slip.id, author_id: ids.warehouse, content: "Here" })

        expect((await edit(slip, [slip.cutter, slip.cable], [6, 13])).error).toBeNull()

        expect((await messagesOf("warehouse", slip.id)).map((m) => m.content)).toEqual(["Here"])
        expect((await eventsOf("warehouse", slip.id)).map((e) => e.kind)).not.toContain("edited")
        const [notice] = await noticesFor("warehouse", slip.id, "TRANSMITTAL_MESSAGE")
        expect(notice.message).toMatch(/The slip was edited/)
        expect(notice.message).not.toContain("13")
        expect((await messagesOf(PREPARER, slip.id)).at(-1).content).toContain("13")
    })
})

describe("the switch", () => {
    it("is a Super Admin's, leaves a log line, and off is as before", async () => {
        const refused = await rpc(PREPARER, "transmittal_set_blind_count", { p_on: false })
        expect(refused.error).toBeTruthy()
        const direct = await (await clientFor("warehouse")).from("transmittal_settings").update({ blind_count: false }).eq("id", true).select()
        expect(direct.data ?? []).toEqual([])

        const slip = await slipToCount()
        await setBlind(false)
        try {
            expect((await readLines("warehouse", slip.id)).map((l) => Number(l.quantity))).toEqual([6, 4])
            expect((await view("warehouse", slip.id)).lines).toEqual([])
            expect((await count("warehouse", slip, { cutter: 6 })).error).toBeTruthy()
            expect((await rate("warehouse", slip, "cutter", { quantity_received: 5 })).error).toBeNull()
            expect(Number((await linesOf(slip.id))[0].quantity_received)).toBe(5)
            const log = await svc().from("system_audit_logs").select("content, author_id")
                .eq("entity_type", "TRANSMITTAL_SETTINGS").order("created_at", { ascending: false }).limit(1).single()
            expect(log.data).toEqual({ content: "Blind count turned off (was on)", author_id: ids.superAdmin })
        } finally {
            await setBlind(true)
        }
        expect(await readLines("warehouse", slip.id)).toHaveLength(0)
    })
})
