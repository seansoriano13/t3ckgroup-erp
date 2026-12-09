/**
 * Use this file (#1537, spec #1534): the suggestions read the IPAS's own tables as the caller, so Purchasing
 * sees the Packing List files and the Warehouse (no IPAS access) sees none.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { purgeFixtureIpas, raiseAsPurchaser } from "./support/ipas.js"

const svc = () => serviceClient()
let ipas

beforeAll(async () => {
    await ensureCastLoaded()
    const flag = await svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider)
    if (flag.error) throw flag.error
    const po = "P9153700001"
    const { data, error } = await raiseAsPurchaser({
        p_po_number: po, p_priority: "high", p_source: "import", p_purpose: "inventory", p_sor_ids: [], p_remarks: null,
        p_odoo_copy: {
            po: { id: 1537000, name: po, state: "purchase", company: "T3ck Trading", company_id: 1, currency: "Php", origin: null, partner_ref: null },
            supplier: { id: 9_153_700, name: "Packing Suggest Supplier", contact: null },
            lines: [{ line_id: 1537100, product_id: 7700, name: "Item 1", quantity: 2, unit: "Unit", price_unit: 100, price_subtotal: 200, taxes: [], analytic: [], brand: null }],
            receipts: { status: "pending", done: 0, total: 1 }, bills: { count: 0, draft: 0 },
        },
    })
    if (error) throw new Error(error.message)
    ipas = typeof data === "string" ? data : (data?.id ?? data)
    const doc = (await sql().query(
        `select d.id from public.ipas_documents d join public.ipas_options o on o.id = d.kind_id where d.ipas_id = $1 and o.label = 'Packing List'`, [ipas])).rows[0]
    if (!doc) throw new Error("no Packing List document on an Import IPAS")
    const added = await (await clientFor("outsider")).rpc("ipas_add_document_file", {
        p_document_id: doc.id, p_url: "https://res.cloudinary.com/demo/raw/upload/list.pdf", p_file_name: "list.pdf",
    })
    if (added.error) throw added.error
})

afterAll(async () => { await purgeFixtureIpas?.() })

describe("IPAS Packing List files as suggestions", () => {
    it("shows Purchasing the file and the Warehouse nothing", async () => {
        // Same queries the service runs, with each caller's own session.
        const read = async (who) => {
            const client = await clientFor(who)
            const kinds = await client.from("ipas_options").select("id").eq("list", "document_kind").eq("label", "Packing List")
            const docs = await client.from("ipas_documents").select("id").eq("ipas_id", ipas).in("kind_id", (kinds.data ?? []).map((k) => k.id))
            const files = await client.from("ipas_document_files").select("file_name").in("document_id", (docs.data ?? []).map((d) => d.id))
            return files.data ?? []
        }
        expect((await read("outsider")).map((f) => f.file_name)).toEqual(["list.pdf"])
        expect(await read("warehouse")).toEqual([])
    })
})
