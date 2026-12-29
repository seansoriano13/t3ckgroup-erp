import { supabase } from "../lib/supabase";
import { resizePhoto } from "../utils/resizePhoto";
import { ACCREDITATION_BUCKET, checkAccreditationFile, checkAccreditationSize } from "../constants/accreditation";

/**
 * The staff side of Supplier Accreditation (#1548). Reads are plain selects (RLS decides who sees
 * what, group by group); every write is a database function.
 */
const INVITE = `invite:accreditation_invites!accreditations_invite_id_fkey(
  id, company_name, email, odoo_supplier_id, created_at, first_opened_at, cancelled_at,
  creator:employees!accreditation_invites_created_by_fkey(name)
)`;

const read = async (query) => {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data;
};

export const accreditationService = {
  list: () =>
    read(
      supabase
        .from("accreditations")
        .select(`id, kind, status, submitted_at, returned_at, created_at, ${INVITE}`)
        .order("created_at", { ascending: false }),
    ),

  /** One application with everything this person may see, or null. */
  async get(id) {
    const application = await read(
      supabase
        .from("accreditations")
        .select(`id, kind, status, details, submitted_at, returned_at, created_at, certificate_number, approved_on, valid_until, ${INVITE}`)
        .eq("id", id)
        .maybeSingle(),
    );
    if (!application) return null;
    const [papers, bank, events] = await Promise.all([
      read(supabase.from("accreditation_papers").select("*").eq("accreditation_id", id).order("group_no").order("sort")),
      read(supabase.from("accreditation_bank_details").select("details").eq("accreditation_id", id).maybeSingle()),
      read(
        supabase
          .from("accreditation_events")
          .select("*, actor:employees!accreditation_events_actor_id_fkey(name)")
          .eq("accreditation_id", id)
          .order("created_at", { ascending: false }),
      ),
    ]);
    // Only the files of groups this person may open come back.
    const files = papers.length
      ? await read(
          supabase
            .from("accreditation_paper_files")
            .select("*, reviewer:employees!accreditation_paper_files_verdict_by_fkey(name)")
            .in("paper_id", papers.map((p) => p.id)),
        )
      : [];
    // A file the cleanup job removed (#1556) still shows, as removed: its row and answer stay.
    const current = new Map(files.filter((f) => !f.replaced_at).map((f) => [f.paper_id, f]));
    return {
      ...application,
      details: { ...application.details, ...(bank?.details ?? {}) },
      papers: papers.map((p) => ({ ...p, file: current.get(p.id) ?? null })),
      events,
    };
  },

  /** `{ invite, open: [group], review: [group] }` for the signed-in person. */
  myAccess: () => read(supabase.rpc("accreditation_my_access")),

  createInvite: ({ kind, companyName, email, odooSupplierId }) =>
    read(
      supabase.rpc("accreditation_invite_create", {
        p_kind: kind,
        p_company_name: companyName,
        p_email: email,
        p_odoo_supplier_id: odooSupplierId ?? null,
      }),
    ),

  /** `{ state, valid_until, accreditation_id }` for the IPAS's Odoo supplier, or null for no badge (#1552). */
  ipasBadge: (ipasId) => read(supabase.rpc("accreditation_ipas_badge", { p_ipas_id: ipasId })),

  /** `[{ supplier_id, accreditation: { state, renewing, renewing_since, valid_until } }]` for a Canvass's linked suppliers (#2001). */
  canvassSuppliers: (canvassId) => read(supabase.rpc("canvass_supplier_accreditation", { p_canvass_id: canvassId })),

  /** Whether anyone is on the Accreditation approver list. */
  hasApprover: () => read(supabase.rpc("accreditation_has_approver")),

  /** `[{ paper_id, has_file, verdict }]`, also for groups whose files this person cannot open. */
  reviewSummary: (id) => read(supabase.rpc("accreditation_review_summary", { p_id: id })),

  setVerdict: (fileId, verdict, note) =>
    read(supabase.rpc("accreditation_set_verdict", { p_file_id: fileId, p_verdict: verdict, p_note: note ?? null })),

  sendBack: (id) => read(supabase.rpc("accreditation_send_back", { p_id: id })),

  reject: (id, reason) => read(supabase.rpc("accreditation_reject", { p_id: id, p_reason: reason })),

  setExpiry: (fileId, date) => read(supabase.rpc("accreditation_set_expiry", { p_file_id: fileId, p_expiry_date: date || null })),

  setResult: (paperId, result) => read(supabase.rpc("accreditation_set_result", { p_paper_id: paperId, p_result: result })),

  /** A staff-only paper's file (CRIF): stored under the storage rule, then recorded. */
  async uploadStaffFile(applicationId, paperId, file) {
    checkAccreditationFile(file);
    const toSend = await resizePhoto(file);
    checkAccreditationSize(file.name, toSend.size);
    const extension = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" }[file.type];
    const path = `${applicationId}/${crypto.randomUUID()}.${extension}`;
    const { error } = await supabase.storage.from(ACCREDITATION_BUCKET).upload(path, toSend, { contentType: file.type });
    if (error) throw new Error(error.message);
    await read(supabase.rpc("accreditation_staff_add_file", { p_paper_id: paperId, p_path: path, p_file_name: file.name }));
  },

  /** `{ ok, reason }`: picks or changes the invite's Odoo supplier. */
  setOdooSupplier: (inviteId, supplier) =>
    read(
      supabase.rpc("accreditation_set_odoo_supplier", {
        p_invite_id: inviteId,
        p_odoo_supplier_id: supplier.id,
        p_supplier_name: supplier.name,
      }),
    ),

  inviteToken: (inviteId) => read(supabase.rpc("accreditation_invite_token", { p_invite_id: inviteId })),

  /** `{ ok, reason }`: the link stops working at once. */
  cancelInvite: (inviteId) => read(supabase.rpc("accreditation_invite_cancel", { p_invite_id: inviteId })),

  /** `{ ok, reason }`: the invite email again, with the same link. */
  resendInvite: (inviteId) => read(supabase.rpc("accreditation_invite_resend", { p_invite_id: inviteId })),

  /** Suppliers on IPAS records with no live invite: `[{ odoo_supplier_id, name }]`. */
  batchCandidates: () => read(supabase.rpc("accreditation_invite_batch_candidates")),

  /** `invites` is `[{ odoo_supplier_id, email, kind }]`; answers `{ invited, skipped: [name] }`. */
  inviteBatch: (invites) => read(supabase.rpc("accreditation_invite_batch", { p_invites: invites })),

  /** A short-lived link to a stored paper; the storage rule checks the group. */
  async openUrl(path) {
    const { data, error } = await supabase.storage.from(ACCREDITATION_BUCKET).createSignedUrl(path, 600);
    if (error) throw new Error(error.message);
    return data.signedUrl;
  },
};
