import { supabase } from "../lib/supabase";
import { privateFileService, SIGNED_URL_TTL } from "./privateFileService";

/** The private bucket the blank forms live in (#1841). */
export const COMPANY_FORMS_BUCKET = "company-forms";

/** Uploads a picked file, or nothing: the two file arguments the database functions take. */
async function uploadArgs(file, employeeId) {
  if (!file) return { p_file_path: null, p_file_name: null };
  const { path, name } = await privateFileService.upload(COMPANY_FORMS_BUCKET, employeeId, file);
  return { p_file_path: path, p_file_name: name };
}

const rpc = async (fn, args) => {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message || "The forms list could not be changed.");
  return data;
};

const text = (value) => String(value ?? "").trim() || null;

/**
 * The company forms list (#1841, spec #1838). Everyone reads it; HR and Super Admin change it, only through the
 * database functions, which also write the history line.
 */
export const companyFormsService = {
  /**
   * The forms on the list, by name. `retired: true` adds the retired ones, which only HR and Super Admin get back. `print_key` is the key of the printed form (TG_FORMS) that a row stands for,
   * or null; its `code` and `revision` are what that printout should carry (#1843).
   */
  async list({ retired = false } = {}) {
    let query = supabase.from("company_forms").select("*");
    if (!retired) query = query.is("retired_at", null);
    const { data, error } = await query.order("name");
    if (error) throw new Error(error.message);
    return data ?? [];
  },

  /** A form's earlier revisions and history lines, newest first. HR and Super Admin only. */
  async history(formId) {
    const [revisions, events] = await Promise.all([
      supabase.from("company_form_revisions").select("*").eq("form_id", formId).order("used_until", { ascending: false }),
      supabase
        .from("company_form_events")
        .select("*, actor:employees!company_form_events_actor_id_fkey(name)")
        .eq("form_id", formId)
        .order("created_at", { ascending: false }),
    ]);
    const error = revisions.error || events.error;
    if (error) throw new Error(error.message);
    return { revisions: revisions.data ?? [], events: events.data ?? [] };
  },

  async add({ name, code, revision, department, file, employeeId }) {
    return rpc("add_company_form", {
      p_name: String(name ?? "").trim(),
      p_code: text(code),
      p_revision: text(revision),
      p_department: text(department),
      ...(await uploadArgs(file, employeeId)),
    });
  },

  async edit(formId, { name, code, revision, department }) {
    return rpc("edit_company_form", {
      p_form_id: formId,
      p_name: String(name ?? "").trim(),
      p_code: text(code),
      p_revision: text(revision),
      p_department: text(department),
    });
  },

  async newRevision(formId, { revision, file, employeeId }) {
    return rpc("new_company_form_revision", {
      p_form_id: formId,
      p_revision: text(revision),
      ...(await uploadArgs(file, employeeId)),
    });
  },

  retire: (formId) => rpc("retire_company_form", { p_form_id: formId }),

  /** A short-lived link that downloads the file under its own name. */
  async downloadUrl({ file_path: path, file_name: name }) {
    const { data, error } = await supabase.storage
      .from(COMPANY_FORMS_BUCKET)
      .createSignedUrl(path, SIGNED_URL_TTL, { download: name || true });
    if (error) throw new Error(error.message);
    return data.signedUrl;
  },
};
