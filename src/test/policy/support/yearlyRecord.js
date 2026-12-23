/**
 * One made-up signed record of every form the yearly record prints (#1848), written past the triggers
 * on the superuser connection: the subject under test is what is read back, not how the app writes it.
 * Every name and amount is invented.
 */
import { randomUUID } from "node:crypto"
import { sql } from "./stack.js"

/** The made-up signature file every signer points at. The storage service serves it, or a stand-in does. */
export const SIGNATURE_PATH = "yearly-fixture/signature.png"
/** A made-up Packing List file on the seeded slip, served the same way. */
export const PACKING_PATH = "yearly-fixture/packing-list.pdf"

async function write(work) {
    const client = await sql().connect()
    try {
        await client.query("begin")
        await client.query("set local session_replication_role = replica")
        const result = await work(client)
        await client.query("commit")
        return result
    } catch (error) {
        await client.query("rollback").catch(() => {})
        throw error
    } finally {
        client.release()
    }
}

/** Inserts one row from an object and returns it. */
async function insert(client, table, row) {
    const columns = Object.keys(row)
    const { rows } = await client.query(
        `insert into public.${table} (${columns.join(",")}) values (${columns.map((_, i) => `$${i + 1}`).join(",")}) returning *`,
        Object.values(row),
    )
    return rows[0]
}

/** Changes a seeded record past the triggers, which refuse to unsign a filed or closed one. */
export const changePastTriggers = (text, values) => write((client) => client.query(text, values))

/** `people` is `{ signer, maker, employee }`: three employee ids that already exist. */
export async function seedYearlyForms(year, people) {
    const { signer, maker, employee } = people
    const at = `${year}-03-02T02:00:00Z`
    const signedAt = `${year}-03-03T02:00:00Z`
    const tag = `${year}`
    return write(async (client) => {
        const before = await client.query("select id, signature_path from public.employees where id = any($1::uuid[])", [[signer, maker, employee]])
        await client.query("update public.employees set signature_path = $2 where id = any($1::uuid[])", [[signer, maker, employee], SIGNATURE_PATH])

        const sor = await insert(client, "sales_opportunities", {
            created_at: at,
            registration_date: `${year}-03-02`,
            registered_by: maker,
            deal_owner_id: maker,
            lead_source: "OTHER",
            client_name: "Sample Harbour Cooperative",
            project_title: "Sample pump replacement",
            project_type: "SSP",
            expected_value: 125000,
            status: "LEAD",
            sales_reference: `S0${tag}1`,
        })
        const item = await insert(client, "sales_opportunity_items", {
            opportunity_id: sor.id, product_name: "Sample pump", quantity: 2, unit_price: 62500,
        })

        const matrix = await insert(client, "costing_matrices", {
            opportunity_id: sor.id, created_at: at, created_by: maker, sales_incharge_id: maker,
            purchasing_incharge_id: employee, technical_incharge_id: employee, compliance: "complies",
        })
        const tender = await insert(client, "costing_tender_lines", {
            matrix_id: matrix.id, position: 1, tender_specification: "Sample centrifugal pump, 5 HP", quantity: 2, unit: "unit",
            sor_item_id: item.id, source: "sor_line",
        })
        await insert(client, "costing_tender_line_prices", { tender_line_id: tender.id, abc_unit: 70000, final_offer_unit: 62500 })
        const component = await insert(client, "costing_components", {
            tender_line_id: tender.id, position: 1, name: "Sample pump set", quantity: 2, unit: "unit", brand: "Samplex", po_rfq_no: `P0${tag}1`,
        })
        await insert(client, "costing_component_costs", { component_id: component.id, acquire_unit: 41000, final_acquire_unit: 40000 })
        await insert(client, "costing_signoffs", { matrix_id: matrix.id, role: "final_approved", signed_by: signer, signed_at: signedAt, signature_version: SIGNATURE_PATH })

        const ipas = await insert(client, "ipas", {
            po_number: `P0${tag}1`, priority: "medium", source: "local", purpose: "project", state: "filed", filed_at: signedAt,
            created_at: at, created_by: maker, odoo_fetched_at: at,
            odoo_copy: JSON.stringify({
                po: { name: `P0${tag}1`, state: "purchase", currency: "PHP", amount_untaxed: 80000, amount_tax: 9600, amount_total: 89600, company: "Sample Trading", origin: `S0${tag}1` },
                supplier: { id: 7, name: "Sample Supplier Inc.", contact: "A. Sample" },
                lines: [{ line_id: 1, product_id: 1, name: "Sample pump set", quantity: 2, uom: "unit", price_unit: 40000, subtotal: 80000, price_subtotal: 80000 }],
            }),
        })
        await insert(client, "ipas_sors", { ipas_id: ipas.id, opportunity_id: sor.id })
        await insert(client, "ipas_bank_details", { ipas_id: ipas.id, bank_name: "Sample Bank", account_name: "Sample Supplier Inc.", account_number: "000123456789" })
        await insert(client, "ipas_signoffs", { ipas_id: ipas.id, section: 1, role: "prepared", signed_by: maker, signed_at: signedAt, signature_version: SIGNATURE_PATH })
        await insert(client, "ipas_signoffs", { ipas_id: ipas.id, section: 1, role: "approved", signed_by: signer, signed_at: signedAt, signature_version: SIGNATURE_PATH })

        const slip = await insert(client, "transmittals", {
            number: `TG03-${tag}`, origin: "purchasing", priority: "medium", entity: "Sample Trading", prepared_by: maker, prepared_on: `${year}-03-02`,
            state: "closed", check_warehouse: true, check_technical: true, created_at: at, submitted_at: at, closed_at: signedAt,
            check_by_first_id: employee, check_by_first_at: signedAt, check_by_second_id: signer, check_by_second_at: signedAt,
        })
        await insert(client, "transmittal_lines", {
            transmittal_id: slip.id, position: 1, kind: "typed", description: "Sample pump set", quantity: 2, unit: "unit", opportunity_id: sor.id,
            wh_rating: "gc", tech_rating: "gc", quantity_received: 2,
        })
        await insert(client, "transmittal_packing_files", {
            transmittal_id: slip.id, storage_path: PACKING_PATH, file_name: "sample-packing-list.pdf", mime_type: "application/pdf", size_bytes: 1000,
        })
        for (const stage of ["warehouse_checking", "warehouse_releasing", "technical_inspection"]) {
            await insert(client, "transmittal_stages", {
                transmittal_id: slip.id, stage, remarks: "Sample remarks", completed_by: employee, completed_at: signedAt,
                first_signer_id: employee, first_signed_at: signedAt, first_confirmed: true,
                second_signer_id: signer, second_signed_at: signedAt, second_confirmed: true,
            })
        }

        const approved = {
            employee_id: employee, created_at: at, status: "APPROVED", hr_processed_by: signer, hr_processed_at: signedAt,
            head_id: maker, head_status: "APPROVED", head_decided_at: signedAt, reason: "Sample reason for the form",
            employee_signature_version: SIGNATURE_PATH, employee_signature_timestamp: at,
            head_signature_version: SIGNATURE_PATH, hr_signature_version: SIGNATURE_PATH, hr_signature_timestamp: signedAt,
        }
        const group = randomUUID()
        const leave = []
        for (const date of [`${year}-03-10`, `${year}-03-11`]) {
            leave.push(await insert(client, "sil_leaves", { ...approved, date, hours: 8, leave_group_id: group }))
        }
        const overtime = await insert(client, "overtime_requests", {
            ...approved, status: "APPROVED_PAID", date: `${year}-03-12`, hours: 3, approved_hours: 3, start_time: "18:00", end_time: "21:00",
        })
        const undertime = await insert(client, "undertime_requests", {
            ...approved, date: `${year}-03-13`, hours: 2, original_start_time: "08:00", original_end_time: "17:00", actual_start_time: "08:00", actual_end_time: "15:00",
        })

        return {
            sorId: sor.id, matrixId: matrix.id, ipasId: ipas.id, ipasNumber: ipas.number, slipId: slip.id, slipNumber: slip.number,
            leaveGroup: group, leaveIds: leave.map((r) => r.id), overtimeId: overtime.id, undertimeId: undertime.id,
            signatures: before.rows,
        }
    })
}

/** Takes the seeded records away again, and gives the three people their own signature paths back. */
export async function purgeYearlyForms(seed) {
    if (!seed) return
    await write(async (client) => {
        await client.query("delete from public.sil_leaves where id = any($1::uuid[])", [seed.leaveIds])
        await client.query("delete from public.overtime_requests where id = $1", [seed.overtimeId])
        await client.query("delete from public.undertime_requests where id = $1", [seed.undertimeId])
        for (const table of ["transmittal_stages", "transmittal_lines", "transmittal_packing_files"]) {
            await client.query(`delete from public.${table} where transmittal_id = $1`, [seed.slipId])
        }
        await client.query("delete from public.transmittals where id = $1", [seed.slipId])
        for (const table of ["ipas_signoffs", "ipas_bank_details", "ipas_sors", "ipas_events"]) {
            await client.query(`delete from public.${table} where ipas_id = $1`, [seed.ipasId])
        }
        await client.query("delete from public.ipas where id = $1", [seed.ipasId])
        await client.query("delete from public.costing_signoffs where matrix_id = $1", [seed.matrixId])
        const lines = "select id from public.costing_tender_lines where matrix_id = $1"
        await client.query(`delete from public.costing_component_costs where component_id in (select id from public.costing_components where tender_line_id in (${lines}))`, [seed.matrixId])
        await client.query(`delete from public.costing_components where tender_line_id in (${lines})`, [seed.matrixId])
        await client.query(`delete from public.costing_tender_line_prices where tender_line_id in (${lines})`, [seed.matrixId])
        await client.query("delete from public.costing_tender_lines where matrix_id = $1", [seed.matrixId])
        await client.query("delete from public.costing_matrices where id = $1", [seed.matrixId])
        await client.query("delete from public.sales_opportunity_items where opportunity_id = $1", [seed.sorId])
        await client.query("delete from public.sales_opportunities where id = $1", [seed.sorId])
        for (const person of seed.signatures) {
            await client.query("update public.employees set signature_path = $2 where id = $1", [person.id, person.signature_path])
        }
    })
}
