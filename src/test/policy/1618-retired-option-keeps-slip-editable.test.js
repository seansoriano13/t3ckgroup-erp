/**
 * I2: a slip that ticks a Reference Checklist item or Product a Super Admin later retires
 * could not be saved again, because every save re-sent the ticked item. An item already on
 * the slip stays allowed; a newly ticked retired item is still refused.
 * 20270115120500_retired_option_keeps_slip_editable.sql
 */
import { readFileSync } from "node:fs"
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"

const svc = () => serviceClient()
const tag = `I2-${Date.now()}`
const FIELDS = { origin: "purchasing", check_warehouse: true, check_technical: false, priority: "high", entity: "T3ck Trading" }
const LINES = [{ kind: "typed", description: "Cutter", unit: "Unit", quantity: 1 }]
let reference, product, other, slipId

async function option(list, label) {
    const { data, error } = await svc().from("ipas_options").insert({ list, label: `${label} ${tag}`, active: true }).select().single()
    if (error) throw error
    return data
}

beforeAll(async () => {
    await sql().query(readFileSync("supabase/migrations/20270115120500_retired_option_keeps_slip_editable.sql", "utf8"))
    await ensureCastLoaded()
    const listed = await svc().from("ipas_signer_lists").upsert({ list_key: "transmittal_warehouse", employee_id: ids.warehouse }, { onConflict: "list_key,employee_id" })
    if (listed.error) throw listed.error
    reference = await option("transmittal_reference", "Delivery receipt")
    product = await option("transmittal_product", "Cutter")
    other = await option("transmittal_reference", "Packing list")
    const made = await (await clientFor("warehouse")).rpc("transmittal_create", {
        p_fields: FIELDS,
        p_product_ids: [product.id],
        p_reference_ids: [reference.id],
        p_lines: LINES,
    })
    if (made.error) throw made.error
    slipId = made.data.id
    const retired = await svc().from("ipas_options").update({ active: false }).in("id", [reference.id, product.id, other.id])
    if (retired.error) throw retired.error
})

afterAll(async () => {
    if (slipId) {
        await svc().from("transmittal_references").delete().eq("transmittal_id", slipId)
        await svc().from("transmittal_products").delete().eq("transmittal_id", slipId)
    }
    await svc().from("ipas_options").delete().like("label", `%${tag}`)
})

describe("a retired list item already on a slip (I2)", () => {
    it("lets the slip be saved with the retired items it already ticks", async () => {
        const { error } = await (await clientFor("warehouse")).rpc("transmittal_update_draft", {
            p_transmittal_id: slipId,
            p_fields: { ...FIELDS, priority: "low" },
            p_product_ids: [product.id],
            p_reference_ids: [reference.id],
            p_lines: LINES,
        })
        expect(error).toBeNull()
        const { data } = await svc().from("transmittal_references").select("option_id").eq("transmittal_id", slipId)
        expect(data.map((r) => r.option_id)).toEqual([reference.id])
    })

    it("still refuses a retired item the slip didn't tick before", async () => {
        const { error } = await (await clientFor("warehouse")).rpc("transmittal_update_draft", {
            p_transmittal_id: slipId,
            p_fields: FIELDS,
            p_product_ids: [product.id],
            p_reference_ids: [reference.id, other.id],
            p_lines: LINES,
        })
        expect(error?.message).toMatch(/Reference Checklist item isn't on the list/)
    })
})
