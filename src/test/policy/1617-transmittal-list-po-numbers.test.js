/**
 * I5: the Transmittals list searched by P0 number through each line's IPAS, which reads empty for
 * someone who can't read that IPAS (the Warehouse). transmittal_list_po_numbers names the P0s of
 * the slips the caller may read, and nothing of the others.
 * 20270115120400_transmittal_list_po_numbers.sql
 */
import { readFileSync } from "node:fs"
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { raiseAsPurchaser } from "./support/ipas.js"

const svc = () => serviceClient()
const po = `P8${String(Date.now()).slice(-6)}`
let ipas, slipId

beforeAll(async () => {
    await sql().query(readFileSync("supabase/migrations/20270115120400_transmittal_list_po_numbers.sql", "utf8"))
    await ensureCastLoaded()
    const flag = await svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider)
    if (flag.error) throw flag.error
    const listed = await svc().from("ipas_signer_lists").upsert({ list_key: "transmittal_warehouse", employee_id: ids.warehouse }, { onConflict: "list_key,employee_id" })
    if (listed.error) throw listed.error
    const raised = await raiseAsPurchaser({
        p_po_number: po,
        p_priority: "high",
        p_source: "local",
        p_purpose: "inventory",
        p_sor_ids: [],
        p_remarks: null,
        p_odoo_copy: {
            po: { id: 993001, name: po, state: "purchase", company: "T3ck Trading", company_id: 1, currency: "Php", origin: null, partner_ref: null },
            supplier: { id: 553, name: "Supplier", contact: null },
            lines: [{ line_id: 9930011, product_id: 5350, name: "Cutter", quantity: 6, unit: "Unit", price_unit: 10, price_subtotal: 60, taxes: [], analytic: [] }],
            receipts: { status: "pending", done: 0, total: 1 },
            bills: { count: 0, draft: 0 },
        },
    })
    if (raised.error) throw raised.error
    ipas = raised.data
    const made = await (await clientFor("warehouse")).rpc("transmittal_create", {
        p_fields: { origin: "purchasing", check_warehouse: true, check_technical: false, priority: "high", entity: "T3ck Trading" },
        p_product_ids: [],
        p_reference_ids: [],
        p_lines: [{ kind: "po_line", ipas_id: ipas.id, odoo_po_line_id: 9930011, quantity: 2 }],
    })
    if (made.error) throw made.error
    slipId = made.data.id
})

afterAll(async () => {
    if (slipId) await svc().from("transmittals").delete().eq("id", slipId)
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
})

describe("P0 numbers on the Transmittals list (I5)", () => {
    it("reads empty through the IPAS for the Warehouse", async () => {
        const { data, error } = await (await clientFor("warehouse"))
            .from("transmittals")
            .select("id, lines:transmittal_lines(ipas_id, ipas:ipas!transmittal_lines_ipas_id_fkey(po_number))")
            .eq("id", slipId)
            .single()
        expect(error).toBeNull()
        expect(data.lines[0].ipas_id).toBe(ipas.id)
        expect(data.lines[0].ipas).toBeNull()
    })

    it("names the P0 to the Warehouse through transmittal_list_po_numbers", async () => {
        const { data, error } = await (await clientFor("warehouse")).rpc("transmittal_list_po_numbers", { p_ids: [slipId] })
        expect(error).toBeNull()
        expect(data).toEqual({ [slipId]: [po] })
    })

    it("names nothing of a slip the caller can't read", async () => {
        const { data, error } = await (await clientFor("ordinary")).rpc("transmittal_list_po_numbers", { p_ids: [slipId] })
        expect(error).toBeNull()
        expect(data).toEqual({})
    })
})
