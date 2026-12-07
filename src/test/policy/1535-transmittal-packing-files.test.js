/**
 * Transmittal Packing List files (#1535, spec #1534), against the real database.
 *
 * Editors: the preparer (`logistics` raises its own slip), Purchasing access (`outsider`, flagged here) and the
 * Warehouse list (`warehouse`). Readers who may not edit: `technical`. Nobody: `ordinary`.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { ids, clientFor, ensureCastLoaded } from "./support/cast.js"
import { serviceClient } from "./support/stack.js"
import { raiseAsPurchaser } from "./support/ipas.js"
import { canRead } from "./support/access.js"

const svc = () => serviceClient()
const rpc = async (who, name, args) => (await clientFor(who)).rpc(name, args)
const BUCKET = "transmittal-packing-lists"
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31])

let poSeq = 0
const nextPo = () => `P8${String(30000 + (poSeq += 1)).padStart(6, "0")}`

async function raiseIpas() {
    const po = nextPo()
    const { data, error } = await raiseAsPurchaser({
        p_po_number: po,
        p_priority: "high",
        p_source: "local",
        p_purpose: "inventory",
        p_sor_ids: [],
        p_remarks: null,
        p_odoo_copy: {
            po: { id: 992000 + poSeq, name: po, state: "purchase", company: "T3ck Trading", company_id: 1, currency: "Php", origin: null, partner_ref: null },
            supplier: { id: 553, name: "Scorpe Technologies", contact: null },
            lines: [{ line_id: 942000 + poSeq * 10, product_id: 5350, name: "Cutter", quantity: 6, unit: "Unit", price_unit: 1250, price_subtotal: 7500, taxes: [], analytic: [], brand: "SCORPE" }],
            receipts: { status: "pending", done: 0, total: 1 },
            bills: { count: 0, draft: 0 },
        },
    })
    if (error) throw new Error(`ipas_create: ${error.message}`)
    return data
}

/** A draft slip raised by `who`. */
async function draftSlip(who = "logistics") {
    const ipas = await raiseIpas()
    const { data, error } = await rpc(who, "transmittal_create", {
        p_fields: { origin: "purchasing", check_warehouse: true, check_technical: false, priority: "high", entity: "T3ck Trading" },
        p_product_ids: [],
        p_reference_ids: [],
        p_lines: [{ kind: "po_line", ipas_id: ipas.id, odoo_po_line_id: ipas.odoo_copy.lines[0].line_id, quantity: 6 }],
    })
    if (error) throw new Error(`transmittal_create: ${error.message}`)
    return data.id
}

let seq = 0
/** Uploads then records a file as `who`; returns { path, upload, attach }. */
async function addFile(who, slipId, { mime = "application/pdf", size = 6 } = {}) {
    const path = `${slipId}/${crypto.randomUUID()}-list${(seq += 1)}.pdf`
    const upload = await (await clientFor(who)).storage.from(BUCKET).upload(path, PDF, { contentType: mime })
    const attach = await rpc(who, "transmittal_attach_packing_file", {
        p_transmittal_id: slipId, p_path: path, p_file_name: `list${seq}.pdf`, p_mime: mime, p_size: size,
    })
    return { path, upload, attach }
}

const filesOf = async (slipId) =>
    (await svc().from("transmittal_packing_files").select("*").eq("transmittal_id", slipId)).data

beforeAll(async () => {
    await ensureCastLoaded()
    const flag = await svc().from("employees").update({ has_purchasing_flow: true }).eq("id", ids.outsider)
    if (flag.error) throw flag.error
    for (const [who, listKey] of [
        ["warehouse", "transmittal_warehouse"],
        ["technical", "transmittal_technical"],
        ["logistics", "transmittal_logistics"],
    ]) {
        const { error } = await svc().from("ipas_signer_lists").upsert({ list_key: listKey, employee_id: ids[who] }, { onConflict: "list_key,employee_id" })
        if (error) throw error
    }
})

afterAll(async () => {
    await svc().from("employees").update({ has_purchasing_flow: false }).eq("id", ids.outsider)
})

describe("who adds and removes Packing List files on an open slip", () => {
    it("lets the preparer, Purchasing and the Warehouse add, and any of them remove any file", async () => {
        const slip = await draftSlip("logistics")
        const added = []
        for (const who of ["logistics", "outsider", "warehouse"]) {
            const r = await addFile(who, slip)
            expect(r.upload.error, `${who} upload`).toBeNull()
            expect(r.attach.error, `${who} attach`).toBeNull()
            added.push(r)
        }
        expect(await filesOf(slip)).toHaveLength(3)

        // The Warehouse removes the preparer's file (not just its own).
        const first = (await filesOf(slip)).find((f) => f.storage_path === added[0].path)
        const gone = await (await clientFor("warehouse")).storage.from(BUCKET).remove([first.storage_path])
        expect(gone.error).toBeNull()
        expect(gone.data).toHaveLength(1)
        const removed = await rpc("warehouse", "transmittal_remove_packing_file", { p_file_id: first.id })
        expect(removed.error).toBeNull()
        expect(await filesOf(slip)).toHaveLength(2)
    })

    it("refuses add and remove to a reader who is not an editor, and to a stranger", async () => {
        const slip = await draftSlip("logistics")
        const mine = await addFile("logistics", slip)
        const [file] = await filesOf(slip)

        for (const who of ["technical", "ordinary"]) {
            const r = await addFile(who, slip)
            expect(r.upload.error, `${who} upload`).toBeTruthy()
            expect(r.attach.error, `${who} attach`).toBeTruthy()
            const rm = await rpc(who, "transmittal_remove_packing_file", { p_file_id: file.id })
            expect(rm.error, `${who} remove`).toBeTruthy()
        }
        // Storage delete by a non-editor removes nothing.
        const del = await (await clientFor("technical")).storage.from(BUCKET).remove([mine.path])
        expect(del.data ?? []).toHaveLength(0)
        expect(await filesOf(slip)).toHaveLength(1)
    })

    it("refuses a file that is not PDF/JPG/PNG, over 50 MB, or stored for another slip", async () => {
        const slip = await draftSlip("logistics")
        const other = await draftSlip("logistics")
        const { path } = await addFile("logistics", slip)
        const call = (args) => rpc("logistics", "transmittal_attach_packing_file", { p_transmittal_id: slip, p_file_name: "x", p_path: path + "x", p_mime: "application/pdf", p_size: 6, ...args })
        expect((await call({ p_mime: "application/vnd.ms-excel" })).error).toBeTruthy()
        expect((await call({ p_size: 52428801 })).error).toBeTruthy()
        expect((await call({ p_transmittal_id: other })).error).toBeTruthy()
        const word = await (await clientFor("logistics")).storage.from(BUCKET).upload(`${slip}/${crypto.randomUUID()}.docx`, PDF, { contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" })
        expect(word.error).toBeTruthy()
    })

    it("refuses direct table writes", async () => {
        const slip = await draftSlip("logistics")
        const { error } = await (await clientFor("logistics")).from("transmittal_packing_files").insert({
            transmittal_id: slip, storage_path: `${slip}/direct.pdf`, file_name: "d.pdf", mime_type: "application/pdf", size_bytes: 6,
        })
        expect(error).toBeTruthy()
    })
})

describe("who reads the files", () => {
    it("lets readers of the slip read rows and the stored file, and hides both from everyone else", async () => {
        const slip = await draftSlip("logistics")
        const { path } = await addFile("logistics", slip)
        const [file] = await filesOf(slip)

        for (const who of ["logistics", "technical", "warehouse"]) {
            expect(await canRead(await clientFor(who), "transmittal_packing_files", file.id), `${who} row`).toBe(true)
            const dl = await (await clientFor(who)).storage.from(BUCKET).download(path)
            expect(dl.error, `${who} download`).toBeNull()
        }
        expect(await canRead(await clientFor("ordinary"), "transmittal_packing_files", file.id)).toBe(false)
        expect((await (await clientFor("ordinary")).storage.from(BUCKET).download(path)).error).toBeTruthy()
    })
})

describe("closed and cancelled slips", () => {
    it("refuses add and remove once cancelled, at the function, storage and the table", async () => {
        const slip = await draftSlip("logistics")
        const { path } = await addFile("logistics", slip)
        const [file] = await filesOf(slip)
        const cancel = await rpc("logistics", "transmittal_cancel", { p_transmittal_id: slip, p_reason: "Wrong supplier" })
        expect(cancel.error).toBeNull()

        for (const who of ["logistics", "outsider", "warehouse"]) {
            const r = await addFile(who, slip)
            expect(r.upload.error, `${who} upload`).toBeTruthy()
            expect(r.attach.error, `${who} attach`).toBeTruthy()
            expect((await rpc(who, "transmittal_remove_packing_file", { p_file_id: file.id })).error, `${who} remove`).toBeTruthy()
        }
        const del = await (await clientFor("logistics")).storage.from(BUCKET).remove([path])
        expect(del.data ?? []).toHaveLength(0)

        // Even the service role, which skips row level security, hits the trigger.
        const ins = await svc().from("transmittal_packing_files").insert({
            transmittal_id: slip, storage_path: `${slip}/svc.pdf`, file_name: "s.pdf", mime_type: "application/pdf", size_bytes: 6,
        })
        expect(ins.error).toBeTruthy()
        expect((await svc().from("transmittal_packing_files").delete().eq("id", file.id)).error).toBeTruthy()
        expect(await filesOf(slip)).toHaveLength(1)
    })

    it("still lets readers open the files after the slip ends", async () => {
        const slip = await draftSlip("logistics")
        const { path } = await addFile("logistics", slip)
        await rpc("logistics", "transmittal_cancel", { p_transmittal_id: slip, p_reason: "Wrong supplier" })
        expect((await (await clientFor("technical")).storage.from(BUCKET).download(path)).error).toBeNull()
    })
})

describe("the IPAS file a Packing List file was copied from (#1537)", () => {
    it("records the source when given, and leaves it empty for a hand-uploaded file", async () => {
        const slip = await draftSlip("logistics")
        const source = crypto.randomUUID()
        const path = `${slip}/${crypto.randomUUID()}-copied.pdf`
        const up = await (await clientFor("logistics")).storage.from(BUCKET).upload(path, PDF, { contentType: "application/pdf" })
        expect(up.error).toBeNull()
        const attach = await rpc("logistics", "transmittal_attach_packing_file", {
            p_transmittal_id: slip, p_path: path, p_file_name: "copied.pdf", p_mime: "application/pdf", p_size: 6, p_source_file_id: source,
        })
        expect(attach.error).toBeNull()
        const plain = await addFile("logistics", slip)
        expect(plain.attach.error).toBeNull()

        const rows = await filesOf(slip)
        expect(rows.find((f) => f.storage_path === path).source_ipas_document_file_id).toBe(source)
        expect(rows.find((f) => f.storage_path === plain.path).source_ipas_document_file_id).toBeNull()
    })
})
