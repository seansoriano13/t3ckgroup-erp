/**
 * #1849 (spec #1830): View only on Purchasing and Finance. It opens the
 * modules' records and refuses every write in the database; supplier bank
 * details and prices stay closed.
 *
 * `ordinary` holds Purchasing at View only and `technical` Finance at View
 * only, through a group of their own. `outsider` holds Purchasing at Full and
 * raises the records; `dealOwner` opens the Purchase Request.
 *
 * The write sweeps read the catalogue: a new write function or table of these
 * modules fails here until it is added, or shown to refuse.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { randomUUID } from "node:crypto"
import { ids, clientFor, ensureCastLoaded, castEmail } from "./support/cast.js"
import { serviceClient, sql } from "./support/stack.js"
import { raiseAsPurchaser, readyToSign, purgeIpas } from "./support/ipas.js"
import { makeSor } from "./support/rows.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const ok = async (promise, label) => {
    const { data, error } = await promise
    if (error) throw new Error(`${label}: ${error.message}`)
    return data
}
const one = async (text, values) => (await sql().query(text, values)).rows[0]

const VIEWERS = { ordinary: "purchasing", technical: "finance" }
const groups = {}
const fx = {}

const odooCopy = (po) => ({
    po: { id: 884900, name: po, state: "purchase", company: "T3ck Trading", company_id: 1, currency: "PHP", origin: null, partner_ref: null },
    supplier: { id: 553, name: "Policy Supplier", contact: null },
    lines: [{ line_id: 9849001, product_id: 5350, name: "Cutter", quantity: 6, unit: "Unit", price_unit: 1250, price_subtotal: 7500, taxes: [], analytic: [], brand: "X" }],
    receipts: { status: "pending", done: 0, total: 1 },
    bills: { count: 0, draft: 0 },
})

const oldPackingList = (sorId) =>
    seed(async (row) => (await row("insert into public.packing_lists (number, opportunity_id, created_by) values ('PL-1849', $1, $2) returning id", [sorId, ids.outsider])).id)

/** Writes rows the guards would refuse, as fixtures. */
async function seed(work) {
    const client = await sql().connect()
    try {
        await client.query("begin")
        await client.query("set local session_replication_role = replica")
        const result = await work(async (text, values) => (await client.query(text, values)).rows[0])
        await client.query("commit")
        return result
    } catch (error) {
        await client.query("rollback").catch(() => {})
        throw error
    } finally {
        client.release()
    }
}

const signedStageWithFiles = () =>
    seed(async (row) => {
        const stage = await row(
            `insert into public.transmittal_stages (transmittal_id, stage, completed_by, completed_at, first_signer_id, first_signed_at)
             values ($1, 'warehouse_checking', $2, now(), $2, now())
             on conflict (transmittal_id, stage) do update set completed_by = excluded.completed_by, completed_at = excluded.completed_at,
                 first_signer_id = excluded.first_signer_id, first_signed_at = excluded.first_signed_at
             returning id`,
            [fx.slip, ids.outsider],
        )
        const evidence = await row(
            `insert into public.pms_evidence (record_type, record_id, transmittal_id, kind, storage_path, file_name, size_bytes, uploaded_by)
             values ('transmittal_stage', $4, $1, 'picture', $2, 'a.jpg', 1, $3) returning id`,
            [fx.slip, `${fx.slip}/${stage.id}/a.jpg`, ids.outsider, stage.id],
        )
        const file = await row(
            `insert into public.transmittal_packing_files (transmittal_id, storage_path, file_name, mime_type, size_bytes, added_by)
             values ($1, $2, 'a.pdf', 'application/pdf', 1, $3) returning id`,
            [fx.slip, `${fx.slip}/a.pdf`, ids.outsider],
        )
        return { stage: stage.id, evidence: evidence.id, packingFile: file.id }
    })

async function makeViewGroup(who, right) {
    await sql().query("delete from public.access_groups where name = $1", [`1849 ${right} view`])
    const { id } = await one("insert into public.access_groups (name) values ($1) returning id", [`1849 ${right} view`])
    await sql().query("insert into public.access_group_rights (group_id, right_key, level) values ($1, $2, 'view')", [id, right])
    await sql().query("insert into public.access_group_members (group_id, employee_id) values ($1, $2)", [id, ids[who]])
    groups[who] = id
}

beforeAll(async () => {
    await ensureCastLoaded()
    await ok(svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider), "purchaser")
    for (const [who, right] of Object.entries(VIEWERS)) await makeViewGroup(who, right)

    fx.request = await ok(
        rpc("dealOwner", "purchase_request_open", { p_title: "[policy-tier] 1849", p_items: [{ name: "Cutter", quantity: 2 }] }),
        "open request",
    )
    await ok(rpc("outsider", "purchase_request_take", { p_request_id: fx.request }), "take")
    fx.item = (await one("select id from public.purchase_request_items where request_id = $1", [fx.request])).id

    const added = await ok(
        rpc("outsider", "canvass_add_supplier", { p_request_id: fx.request, p_supplier: { supplier_name: "Policy Supplier" }, p_price: {} }),
        "add supplier",
    )
    fx.canvass = added.canvass_id
    fx.supplier = added.supplier.id
    await ok(
        rpc("outsider", "canvass_save_quote", { p_supplier_id: fx.supplier, p_item_id: fx.item, p_quote: { brand: "X" }, p_price: { unit_price: 10 } }),
        "save quote",
    )

    const po = "P84900001"
    const raised = await ok(
        raiseAsPurchaser({ p_po_number: po, p_priority: "high", p_source: "local", p_purpose: "inventory", p_sor_ids: [], p_remarks: null, p_odoo_copy: odooCopy(po) }),
        "raise",
    )
    fx.ipas = raised.id
    await ok(
        rpc("outsider", "ipas_set_bank_details", { p_ipas_id: fx.ipas, p_bank_name: "Policy Bank", p_account_name: "Policy", p_account_number: "1849-1849" }),
        "bank details",
    )
    await sql().query("insert into public.ipas_charges (ipas_id, kind_id, amount_php) select $1, id, 5 from public.ipas_options where list = 'charge_kind' limit 1", [fx.ipas])

    fx.slip = (
        await ok(
            rpc("outsider", "transmittal_create", {
                p_fields: { origin: "purchasing", check_warehouse: true, check_technical: false, priority: "high", entity: "T3ck Trading" },
                p_product_ids: [],
                p_reference_ids: [],
                p_lines: [{ kind: "po_line", ipas_id: fx.ipas, odoo_po_line_id: 9849001, quantity: 6 }],
            }),
            "slip",
        )
    ).id

    // What only the person who did it can take back: a status the purchaser set, and a signed
    // stage and files of theirs on the slip.
    await ok(rpc("outsider", "purchase_request_add_new_item", { p_request_id: fx.request, p_name: "Rope", p_quantity: 1 }), "second item")
    fx.other = (await one("select id from public.purchase_request_items where request_id = $1 and id <> $2", [fx.request, fx.item])).id
    await ok(rpc("outsider", "purchase_request_set_item_status", { p_item_id: fx.other, p_status: "to_purchase" }), "status")
    fx.changedAt = (await one("select status_changed_at::text as at from public.purchase_request_items where id = $1", [fx.other])).at
    Object.assign(fx, await signedStageWithFiles())

    fx.sor = await makeSor({ registeredBy: ids.dealOwner })
    // Packing Lists are retired (nobody makes one); the old records are still read.
    fx.packingList = await oldPackingList(fx.sor)

    fx.opex = (await one("insert into public.opex_reports (s0_number) values ('S01849') returning id", [])).id
})

afterAll(async () => {
    await sql().query("delete from public.opex_reports where id = $1", [fx.opex])
    await sql().query("delete from public.ipas_signer_lists where employee_id = $1", [ids.ordinary])
    await purgeTransmittalRows()
    await purgeIpas([fx.ipas].filter(Boolean))
    await sql().query("delete from public.purchase_requests where id = $1", [fx.request])
    for (const id of Object.values(groups)) await sql().query("delete from public.access_groups where id = $1", [id])
    await ok(svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider), "purchaser off")
})

async function purgeTransmittalRows() {
    const client = await sql().connect()
    try {
        await client.query("begin")
        await client.query("set local session_replication_role = replica")
        for (const table of ["pms_evidence", "transmittal_packing_files", "transmittal_lines", "transmittal_stages", "transmittal_ipas", "transmittal_messages"]) {
            await client.query(`delete from public.${table} where transmittal_id = $1`, [fx.slip])
        }
        await client.query("delete from public.transmittals where id = $1", [fx.slip])
        await client.query("delete from public.packing_lists where opportunity_id = $1", [fx.sor])
        await client.query("delete from public.sales_opportunities where id = $1", [fx.sor])
        await client.query("commit")
    } finally {
        client.release()
    }
}

/** Runs `work(client)` as a signed-in person and rolls everything back. */
async function asPerson(who, work) {
    const client = await sql().connect()
    try {
        await client.query("begin")
        await client.query("select set_config('request.jwt.claims', $1, true)", [
            JSON.stringify({ email: castEmail(who), sub: ids[who], role: "authenticated" }),
        ])
        await client.query("set local role authenticated")
        return await work(client)
    } finally {
        await client.query("rollback").catch(() => {})
        client.release()
    }
}

/** What a statement did: `{ code }` when refused, else `{ rows }` changed. */
const attempt = (who, text, values = []) =>
    asPerson(who, async (client) => {
        try {
            return { rows: (await client.query(text, values)).rowCount }
        } catch (error) {
            return { code: error.code, message: error.message }
        }
    })

const count = async (who, table, column, value) => {
    const { data, error } = await (await clientFor(who)).from(table).select("*").eq(column, value)
    if (error) throw new Error(`Reading ${table}: ${error.message}`)
    return data.length
}

describe("what View only opens", () => {
    it.each([
        ["purchase_requests", "id", "request"],
        ["purchase_request_items", "request_id", "request"],
        ["purchase_request_members", "request_id", "request"],
        ["purchase_request_messages", "request_id", "request"],
        ["request_canvasses", "request_id", "request"],
        ["request_canvass_suppliers", "canvass_id", "canvass"],
        ["request_canvass_quotes", "canvass_id", "canvass"],
        ["ipas", "id", "ipas"],
        ["ipas_charges", "ipas_id", "ipas"],
        ["ipas_events", "ipas_id", "ipas"],
        ["transmittals", "id", "slip"],
        ["transmittal_lines", "transmittal_id", "slip"],
        ["packing_lists", "id", "packingList"],
    ])("Purchasing: %s", async (table, column, key) => {
        expect(await count("ordinary", table, column, fx[key])).toBeGreaterThan(0)
    })

    it.each([
        ["ipas", "id", "ipas"],
        ["ipas_charges", "ipas_id", "ipas"],
        ["opex_reports", "id", "opex"],
    ])("Finance: %s", async (table, column, key) => {
        expect(await count("technical", table, column, fx[key])).toBeGreaterThan(0)
    })

    it("Finance alone opens no Purchase Request, and Purchasing alone no OPEX Report", async () => {
        expect(await count("technical", "purchase_requests", "id", fx.request)).toBe(0)
        expect(await count("ordinary", "opex_reports", "id", fx.opex)).toBe(0)
    })

    it("fills the Purchase Requests list, the Canvass list and the Purchasing Dashboard", async () => {
        const queue = await ok(rpc("ordinary", "purchase_request_queue", {}), "queue")
        expect(queue.map((r) => r.id)).toContain(fx.request)
        const canvasses = await ok(rpc("ordinary", "canvass_list", {}), "canvasses")
        expect(canvasses.map((c) => c.id)).toContain(fx.canvass)
        for (const who of Object.keys(VIEWERS)) {
            const rows = await ok(rpc(who, "purchasing_dashboard_rows", {}), "dashboard")
            expect(rows.map((r) => r.request_id)).toContain(fx.request)
        }
    })
})

describe("what stays closed to View only", () => {
    it.each(["ordinary", "technical"])("sends %s no supplier bank details", async (who) => {
        expect(await count(who, "ipas_bank_details", "ipas_id", fx.ipas)).toBe(0)
        expect(await ok(rpc(who, "ipas_can_read_bank_details"), "bank")).toBe(false)
    })

    it("sends no Canvass prices and no costed offers", async () => {
        const seen = await (await clientFor("outsider")).from("request_canvass_quote_prices").select("quote_id")
        expect(seen.data.length).toBeGreaterThan(0)
        for (const table of ["request_canvass_quote_prices", "request_canvass_supplier_prices", "purchase_request_item_prices"]) {
            const { data } = await (await clientFor("ordinary")).from(table).select("*")
            expect(data, table).toEqual([])
        }
        expect(await ok(rpc("ordinary", "canvass_offer_projection", { p_canvass_id: fx.canvass }), "offers")).toBeNull()
    })

    it("answers no to everything a screen asks before offering a write", async () => {
        expect(await ok(rpc("ordinary", "transmittal_can_prepare"), "prepare")).toBe(false)
        expect(await ok(rpc("ordinary", "packing_list_can_create"), "pack")).toBe(false)
        expect(await ok(rpc("ordinary", "canvass_can_write"), "canvass")).toBe(false)
        expect(await ok(rpc("ordinary", "purchase_request_actor_side", { p_request_id: fx.request }), "side")).toBeNull()
    })
})

// Volatile functions that change nothing of these modules for the caller.
const NOT_WRITES = [
    "ipas_next_number", // reads the sequence
    "transmittal_flush_notices", // sends the caller's own held notices
    "sor_open_purchase_request", // SOR Stage Action; refused by SOR rules, not by these rights
]

const WRITE_PREFIX = "^(ipas|purchase_request|canvass|transmittal|packing_list|opex|pms|sor_open_purchase)"

/** Arguments that would be accepted from someone allowed to make the write. */
function writeArgs() {
    const id = randomUUID()
    const { request, item, canvass, supplier, ipas, slip, packingList } = fx
    const day = "2026-01-05"
    const ofIpas = { p_ipas_id: ipas }
    const money = { p_paid_on: day, p_amount: 10, p_method_id: null, p_check_no: null, p_proof_url: null }
    return {
        canvass_add_supplier: { p_request_id: request, p_supplier: { supplier_name: "Another" } },
        canvass_covered_offer_clear: { p_quote_id: id, p_quote: {} },
        canvass_pick_supplier_for_all: { p_canvass_id: canvass, p_supplier_id: supplier, p_reason: "cheapest" },
        canvass_save_quote: { p_supplier_id: supplier, p_item_id: item, p_quote: { brand: "Y" } },
        canvass_set_cover: { p_canvass_id: canvass, p_covered: true },
        canvass_unlock_line: { p_item_id: item, p_reason: "again" },
        canvass_use_same_reason: { p_canvass_id: canvass, p_reason: "cheapest" },
        ipas_add_charge: { ...ofIpas, p_kind_id: id, p_charged_on: day, p_amount_php: 1 },
        ipas_add_compliance_file: { p_requirement_id: id, p_url: "https://x.test/a.pdf" },
        ipas_add_document: { ...ofIpas, p_kind_id: null, p_label: "Other", p_attachment_url: null },
        ipas_add_document_file: { p_document_id: id, p_url: "https://x.test/a.pdf" },
        ipas_add_payment: { ...ofIpas, ...money, p_kind: "down_payment", p_php_debited: 10, p_charge_fee_php: 0 },
        ipas_ask_for_payment: { ...ofIpas, p_amount: 10, p_purpose: "down_payment" },
        ipas_cancel: { ...ofIpas, p_reason: "no" },
        ipas_create: { p_po_number: "P84900002", p_priority: "high", p_source: "local", p_purpose: "inventory", p_sor_ids: [], p_remarks: null, p_odoo_copy: odooCopy("P84900002") },
        ipas_edit_payment_ask: { p_ask_id: id, p_amount: 10, p_priority: "high" },
        ipas_fill_charge: { p_charge_id: id, p_charged_on: day, p_amount_php: 1, p_attachment_url: null },
        ipas_mark_sor_warning_checked: { ...ofIpas, p_references: ["S0-1"], p_reason: "ok" },
        ipas_override_field: { ...ofIpas, p_field: "supplier_contact", p_value: "x" },
        ipas_remove_charge: { p_charge_id: id },
        ipas_remove_compliance_file: { p_file_id: id },
        ipas_remove_document: { p_document_id: id },
        ipas_remove_document_file: { p_file_id: id },
        ipas_remove_payment: { p_payment_id: id },
        ipas_reopen: { ...ofIpas, p_reason: "again" },
        ipas_reset_override: { ...ofIpas, p_field: "supplier_contact" },
        ipas_save_payment: { ...ofIpas, ...money, p_payment_id: null, p_kind: "down_payment", p_forex_rate: null, p_doc_stamp_php: 0, p_misc_fee_php: 0, p_charge_fee_php: 0 },
        ipas_send_back: { ...ofIpas, p_section: 1, p_reason: "fix" },
        ipas_set_bank_details: { ...ofIpas, p_bank_name: "B", p_account_name: "A", p_account_number: "1" },
        ipas_account_record_call: { ...ofIpas, p_spoke_to: "x", p_called_on: "2026-01-05", p_number_source: "x" },
        ipas_account_confirm: { p_check_id: id },
        ipas_account_reject: { ...ofIpas },
        ipas_set_charge_currency: { p_charge_id: id, p_currency: "USD", p_amount: 1, p_rate: 50 },
        ipas_set_compliance: { ...ofIpas, p_needed: false },
        ipas_set_direct_delivery: { ...ofIpas, p_on: true },
        ipas_set_freight: { ...ofIpas, p_amount: 1, p_currency: "PHP", p_billed_by_supplier: false, p_attachment_url: null },
        ipas_set_header: { ...ofIpas, p_fields: { priority: "low" } },
        ipas_set_item_location: { ...ofIpas, p_option_id: id },
        ipas_set_markup: { ...ofIpas, p_multiplier: 1.2, p_discount_pct: 0 },
        ipas_set_next_number: { p_number: 999999 },
        ipas_set_on_hold: { ...ofIpas, p_on_hold: true, p_note: "wait" },
        ipas_set_payment_money: { p_payment_id: id, p_forex_rate: 1, p_doc_stamp_php: 0, p_misc_fee_php: 0 },
        ipas_set_purpose_and_sors: { ...ofIpas, p_purpose: "inventory", p_sor_ids: [] },
        ipas_set_signer_list: { p_list_key: "s1_approved", p_employee_ids: [ids.ordinary] },
        ipas_set_expected_arrival: { ...ofIpas, p_date: day },
        ipas_skip_expected_arrival: ofIpas,
        ipas_set_status: { ...ofIpas, p_step: "ordered" },
        ipas_set_status_date: { ...ofIpas, p_step: "ordered", p_on: day },
        ipas_paper_check_create: { ...ofIpas, p_facts: [{ key: "weight", expected: "1" }] },
        ipas_paper_check_cancel: { p_check_id: id },
        ipas_paper_check_set_correction: { p_answer_id: id, p_correct_by: "us" },
        ipas_set_status_remark: { ...ofIpas, p_remark: "x" },
        ipas_set_withholding: { ...ofIpas, p_withholding: "none" },
        ipas_sign: { ...ofIpas, p_section: 1, p_role: "approved" },
        ipas_sign_check: ofIpas,
        ipas_stamp_actual_checking: ofIpas,
        ipas_suggest_documents: ofIpas,
        ipas_tick_compliance: { p_requirement_id: id },
        ipas_tick_document: { p_document_id: id, p_side: "finance", p_value: true },
        ipas_undo_approval: { ...ofIpas, p_section: 1, p_reason: "x" },
        ipas_untick_compliance: { p_requirement_id: id },
        ipas_update_charge: { p_charge_id: id, p_kind_id: id, p_charged_on: day, p_amount_php: 1 },
        ipas_update_payment: { ...money, p_payment_id: id, p_kind: "down_payment", p_php_debited: 10, p_charge_fee_php: 0 },
        ipas_withdraw_payment_ask: { p_ask_id: id },
        packing_list_add_box: { p_packing_list_id: packingList },
        packing_list_cancel: { p_packing_list_id: packingList, p_reason: "no" },
        packing_list_create: { p_opportunity_id: fx.sor },
        packing_list_pack: { p_packing_list_id: packingList },
        packing_list_remove_box: { p_box_id: id },
        packing_list_set_contents: { p_box_id: id, p_contents: [] },
        packing_list_update_box: { p_box_id: id },
        packing_list_update_header: { p_packing_list_id: packingList, p_odoo_delivery_ref: "OUT/1" },
        purchase_request_add_items: { p_request_id: request, p_items: [{ name: "More", quantity: 1 }] },
        purchase_request_add_member: { p_request_id: request, p_employee_id: ids.hr },
        purchase_request_add_new_item: { p_request_id: request, p_name: "More", p_quantity: 1 },
        purchase_request_answer_yours: { p_item_id: item, p_same: false },
        purchase_request_bulk_set_item_status: { p_item_ids: [item], p_status: "to_purchase" },
        purchase_request_bulk_undo_item_status: { p_changes: [{ item_id: fx.other, changed_at: fx.changedAt }] },
        purchase_request_delete: { p_request_id: request, p_reason: "no" },
        purchase_request_edit_item: { p_item_id: item, p_item: { name: "Other", quantity: 1 } },
        purchase_request_item_detach_component: { p_item_id: item },
        purchase_request_open: null, // anyone may raise a request: the next test
        purchase_request_pick_po_lines: { p_item_id: item, p_line_ids: [1] },
        purchase_request_remove_item: { p_item_id: item },
        purchase_request_remove_member: { p_request_id: request, p_employee_id: ids.dealOwner },
        purchase_request_replace_item: { p_item_id: item, p_name: "Other", p_reason: "gone" },
        purchase_request_restore: { p_request_id: request },
        purchase_request_set_buyer: { p_request_id: request, p_employee_id: ids.outsider },
        purchase_request_set_item_status: { p_item_id: item, p_status: "not_checked" },
        purchase_request_set_type: { p_request_id: request, p_type_id: id },
        purchase_request_take: { p_request_id: request },
        purchase_request_undo_item_status: { p_item_id: fx.other, p_changed_at: fx.changedAt },
        transmittal_attach_evidence: { p_stage_id: fx.stage, p_kind: "photo", p_path: "a/b/c.jpg", p_file_name: "c.jpg", p_mime: "image/jpeg", p_size: 1 },
        transmittal_attach_packing_file: { p_transmittal_id: slip, p_path: `${slip}/a.pdf`, p_file_name: "a.pdf", p_mime: "application/pdf", p_size: 1 },
        transmittal_cancel: { p_transmittal_id: slip, p_reason: "no" },
        transmittal_check: { p_transmittal_id: slip, p_slot: 1 },
        transmittal_check_signature: { p_transmittal_id: slip, p_slot: 1, p_decline: false },
        transmittal_complete_stage: { p_transmittal_id: slip, p_stage: "warehouse_checking", p_other_signer_id: null, p_other_signer_name: null, p_remarks: null, p_no_pictures_reason: "none" },
        transmittal_confirm_signature: { p_stage_id: fx.stage, p_confirm: true },
        transmittal_create: { p_fields: { origin: "purchasing" }, p_product_ids: [], p_reference_ids: [], p_lines: [] },
        transmittal_hold_notices: { p_transmittal_id: slip, p_stage: "warehouse_checking" },
        transmittal_quick_undo: { p_transmittal_id: slip, p_stage: "warehouse_checking" },
        transmittal_rate: { p_transmittal_id: slip, p_line_ratings: [] },
        transmittal_received_in_odoo: { p_transmittal_id: slip, p_ref: "WH/IN/1" },
        transmittal_remove_evidence: { p_evidence_id: fx.evidence },
        transmittal_save_counts: { p_transmittal_id: slip, p_counts: [{ line_id: slip, count: 1 }] },
        transmittal_set_blind_count: { p_on: false },
        transmittal_remove_packing_file: { p_file_id: fx.packingFile },
        transmittal_set_first_number: { p_number: 999999 },
        transmittal_submit: { p_transmittal_id: slip },
        transmittal_undo_signature: { p_transmittal_id: slip, p_kind: "stage", p_reason: "x", p_stage: "warehouse_checking" },
        transmittal_update_draft: { p_transmittal_id: slip, p_fields: { priority: "low" }, p_product_ids: [], p_reference_ids: [], p_lines: [] },
    }
}

const call = (name, args) => {
    const keys = Object.keys(args)
    const values = keys.map((k) => {
        const value = args[k]
        const json = value && typeof value === "object" && !(Array.isArray(value) && value.every((v) => typeof v !== "object"))
        return json ? JSON.stringify(value) : value
    })
    return [`select public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")})`, values]
}

// A refusal: not allowed, or "there is no such record for you".
const REFUSED = ["42501", "P0002"]

describe("every write is refused to View only, called directly", () => {
    it("knows every write function of these modules", async () => {
        const { rows } = await sql().query(
            `select distinct proname from pg_proc
              where pronamespace = 'public'::regnamespace and provolatile = 'v'
                and prorettype <> 'trigger'::regtype and proname ~ $1
                and has_function_privilege('authenticated', oid, 'execute')`,
            [WRITE_PREFIX],
        )
        const known = [...Object.keys(writeArgs()), ...NOT_WRITES]
        expect(rows.map((r) => r.proname).filter((n) => !known.includes(n))).toEqual([])
    })

    it.each(Object.keys(VIEWERS))("refuses every write function to %s", async (who) => {
        const allowed = []
        for (const [name, args] of Object.entries(writeArgs())) {
            if (!args) continue
            const result = await attempt(who, ...call(name, args))
            if (!REFUSED.includes(result.code)) allowed.push(`${name}: ${result.code ?? "succeeded"} ${result.message ?? ""}`)
        }
        expect(allowed).toEqual([])
    })

    it("still lets anyone raise a Purchase Request, View only included", async () => {
        const result = await attempt("ordinary", "select public.purchase_request_open('mine', '[{\"name\":\"Tape\",\"quantity\":1}]'::jsonb)")
        expect(result.code).toBeUndefined()
    })

    it.each(Object.keys(VIEWERS))("changes no row of any table of these modules for %s", async (who) => {
        const { rows: tables } = await sql().query(
            `select c.relname as name,
                    has_table_privilege('authenticated', c.oid, 'INSERT') as ins,
                    has_table_privilege('authenticated', c.oid, 'UPDATE') as upd,
                    has_table_privilege('authenticated', c.oid, 'DELETE') as del,
                    array_agg(a.attname::text order by a.attnum) as columns
               from pg_class c
               join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
              where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
                and c.relname ~ '^(purchase_request|request_|ipas|transmittal|packing_list|pms|opex|order_ageing|order_deadline|costing_settings|costing_landed)'
              group by c.oid, c.relname`,
        )
        expect(tables.length).toBeGreaterThan(30)
        const allowed = []
        const note = (what, result) => {
            if (result.rows) allowed.push(`${what}: ${result.rows} row(s)`)
            else if (result.code && result.code !== "42501") allowed.push(`${what}: ${result.code} ${result.message}`)
        }
        for (const { name, ins, upd, del, columns } of tables) {
            const column = `"${columns[0]}"`
            if (upd) note(`update ${name}`, await attempt(who, `update public.${name} set ${column} = ${column}`))
            if (del) note(`delete ${name}`, await attempt(who, `delete from public.${name}`))
            if (!ins) continue
            const row = await one(`select to_jsonb(t) as row from public.${name} t limit 1`)
            const list = columns.map((c) => `"${c}"`).join(", ")
            const result = await attempt(
                who,
                `insert into public.${name} (${list}) select ${list} from jsonb_populate_record(null::public.${name}, $1::jsonb)`,
                // A PO of its own, so the one-live-IPAS-per-PO trigger does not answer first.
                [JSON.stringify({ ...row?.row, po_number: "P84999999" })],
            )
            note(`insert ${name}`, result)
        }
        expect(allowed).toEqual([])
    })

    it.each([
        ["ipas_messages", "ipas_id", "ipas"],
        ["transmittal_messages", "transmittal_id", "slip"],
        ["purchase_request_messages", "request_id", "request"],
    ])("takes no %s line from View only, even under their own name", async (table, column, key) => {
        for (const who of Object.keys(VIEWERS)) {
            const result = await attempt(who, `insert into public.${table} (${column}, author_id, content) values ($1, $2, 'hi')`, [fx[key], ids[who]])
            expect(result.code, who).toBe("42501")
        }
    })

    it("takes no Odoo copy from View only", async () => {
        const { error } = await svc().rpc("ipas_refresh_from_odoo", {
            p_actor_email: castEmail("ordinary"),
            p_ipas_id: fx.ipas,
            p_odoo_copy: odooCopy("P84900001"),
        })
        expect(error?.code).toBe("42501")
    })

    it.each(["transmittal-packing-lists", "pms-evidence"])("takes no file in %s", async (bucket) => {
        for (const who of Object.keys(VIEWERS)) {
            const result = await attempt(who, "insert into storage.objects (bucket_id, name) values ($1, $2)", [bucket, `${fx.slip}/a.pdf`])
            expect(result.code, who).toBe("42501")
        }
    })
})

describe("View only is told nothing about work only a purchaser or Finance does", () => {
    const toViewers = async () =>
        (await sql().query("select type from public.notifications where recipient_id = any($1::uuid[])", [[ids.ordinary, ids.technical]])).rows

    it("when a request is raised and talked about", async () => {
        await sql().query("delete from public.notifications where recipient_id = any($1::uuid[])", [[ids.ordinary, ids.technical]])
        const request = await ok(rpc("dealOwner", "purchase_request_open", { p_title: "[policy-tier] quiet", p_items: [{ name: "Tape", quantity: 1 }] }), "open")
        await ok(
            (await clientFor("dealOwner"))
                .from("purchase_request_messages")
                .insert({ request_id: request, author_id: ids.dealOwner, content: "any news?" }),
            "message",
        )
        expect(await toViewers()).toEqual([])
        const members = await sql().query("select 1 from public.purchase_request_members where employee_id = any($1::uuid[])", [[ids.ordinary, ids.technical]])
        expect(members.rows).toEqual([])
        await sql().query("delete from public.purchase_requests where id = $1", [request])
    })

    it("is offered to nobody as someone to mention on a Transmittal", async () => {
        const people = await ok(rpc("outsider", "transmittal_chat_people"), "people")
        expect(people.map((p) => p.id)).not.toContain(ids.ordinary)
    })
})

describe("moving between View only and Full access, signed in", () => {
    const full = async (on) => {
        const { id } = await one("select id from public.access_groups where key = 'purchasing'")
        await ok(rpc("superAdmin", on ? "access_add_member" : "access_remove_member", { p_employee: ids.ordinary, p_group: id }), "group")
    }
    const stamp = async () => (await one("select changed_at from public.access_stamps where employee_id = $1", [ids.ordinary]))?.changed_at

    it("opens the writes and bank details, then closes them again, and signals each time", async () => {
        const before = await stamp()
        await full(true)
        const after = await stamp()
        expect(after).not.toEqual(before)
        expect(await ok(rpc("ordinary", "ipas_can_read_bank_details"), "bank")).toBe(true)
        expect(await ok(rpc("ordinary", "canvass_can_write"), "canvass")).toBe(true)

        await full(false)
        expect(await stamp()).not.toEqual(after)
        expect(await ok(rpc("ordinary", "ipas_can_read_bank_details"), "bank")).toBe(false)
        expect(await ok(rpc("ordinary", "canvass_can_write"), "canvass")).toBe(false)
        expect(await count("ordinary", "purchase_requests", "id", fx.request)).toBe(1)
    })
})

describe("a sign-off list still counts", () => {
    it("lets View only sign what the list covers", async () => {
        await sql().query("insert into public.ipas_signer_lists (list_key, employee_id) values ('s1_approved', $1) on conflict do nothing", [ids.ordinary])
        await readyToSign(fx.ipas, 1, "approved")
        await ok(rpc("outsider", "ipas_sign", { p_ipas_id: fx.ipas, p_section: 1, p_role: "prepared", p_decline_signature: true }), "prepare")
        await ok(rpc("ordinary", "ipas_sign", { p_ipas_id: fx.ipas, p_section: 1, p_role: "approved", p_decline_signature: true }), "sign")
    })
})
