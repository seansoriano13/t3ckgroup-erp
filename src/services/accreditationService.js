import { supabase } from "../lib/supabase";
import { ACCREDITATION_BUCKET } from "../constants/accreditation";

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
        .select(`id, kind, status, submitted_at, created_at, ${INVITE}`)
        .order("created_at", { ascending: false }),
    ),

  /** One application with everything this person may see, or null. */
  async get(id) {
    const application = await read(
      supabase.from("accreditations").select(`id, kind, status, details, submitted_at, created_at, ${INVITE}`).eq("id", id).maybeSingle(),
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
      ? await read(supabase.from("accreditation_paper_files").select("*").in("paper_id", papers.map((p) => p.id)))
      : [];
    const current = new Map(files.filter((f) => !f.replaced_at && !f.removed_at).map((f) => [f.paper_id, f]));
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
