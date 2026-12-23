/**
 * Fixtures for the Supplier Accreditation policy tests (#1548). Invites are made through the real
 * functions; the service client is used only for seeding, teardown, and for the internal move function
 * that no signed-in client may call.
 */
import { ids, clientFor, anonymousClient } from "./cast.js"
import { serviceClient } from "./stack.js"

export const BUCKET = "accreditation-papers"
export const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31])
const svc = () => serviceClient()
const made = []
const stored = []
const odooIds = []

/** The purchaser of these tests: a cast member given Purchasing access for the run. */
export const PURCHASER = "stageParticipant"

export async function setPurchaser(value) {
    const { error } = await svc().from("employees").update({ has_purchasing_flow: value }).eq("id", ids[PURCHASER])
    if (error) throw new Error(error.message)
}

export async function resetAccreditationLimiter() {
    await svc().from("accreditation_rate_limits").delete().neq("ip_address", "")
}

export async function invite({ kind = "supplier", company = "[policy-tier] Harbor Trading", odooId = null } = {}) {
    const { data, error } = await (await clientFor(PURCHASER)).rpc("accreditation_invite_create", {
        p_kind: kind,
        p_company_name: company,
        p_email: "hello@harbor.policy.fixture",
        p_odoo_supplier_id: odooId,
    })
    if (error) throw new Error(`Inviting: ${error.message}`)
    made.push(data.invite_id)
    return data
}

/** For invites a test makes in a batch, so teardown finds them by supplier. */
export const trackInvitesForOdoo = (odooId) => odooIds.push(odooId)

export async function openAsSupplier(token) {
    const { data, error } = await anonymousClient().rpc("accreditation_supplier_open", { p_token: token })
    if (error) throw new Error(`Opening: ${error.message}`)
    return data
}

export async function ticket(token, action, paperId, extra = {}) {
    const { data, error } = await svc().rpc("accreditation_supplier_file_ticket", {
        p_token: token,
        p_action: action,
        p_paper_id: paperId,
        p_client_ip: "203.0.113.7",
        p_mime_type: action === "upload" ? "application/pdf" : null,
        p_size_bytes: action === "upload" ? PDF.length : null,
        ...extra,
    })
    if (error) throw new Error(`File ticket: ${error.message}`)
    return data
}

/** What the edge function does: sign an upload for the ticket's path, then the visitor uploads to it. */
export async function putObject(path) {
    const signed = await svc().storage.from(BUCKET).createSignedUploadUrl(path)
    if (signed.error) throw signed.error
    const up = await anonymousClient().storage.from(BUCKET).uploadToSignedUrl(path, signed.data.token, PDF, { contentType: "application/pdf" })
    if (up.error) throw up.error
    stored.push(path)
}

/** The whole supplier upload: ticket, upload, record. Returns the stored path. */
export async function sendPaper(token, paperId, { name = "paper.pdf", expiry = null } = {}) {
    const slot = await ticket(token, "upload", paperId)
    if (!slot.ok) throw new Error(`No upload slot: ${slot.reason}`)
    await putObject(slot.path)
    const { data, error } = await anonymousClient().rpc("accreditation_supplier_add_file", {
        p_token: token,
        p_paper_id: paperId,
        p_path: slot.path,
        p_file_name: name,
        p_expiry_date: expiry,
    })
    if (error) throw new Error(error.message)
    if (!data.ok) throw new Error(`Recording the paper: ${data.reason}`)
    return slot.path
}

export async function purgeAccreditations() {
    if (stored.length) await svc().storage.from(BUCKET).remove(stored.splice(0))
    if (made.length) await svc().from("accreditation_invites").delete().in("id", made.splice(0))
    if (odooIds.length) await svc().from("accreditation_invites").delete().in("odoo_supplier_id", odooIds.splice(0))
    await resetAccreditationLimiter()
}
