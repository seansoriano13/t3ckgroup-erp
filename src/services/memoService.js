import { supabase } from "../lib/supabase";
import { privateFileService } from "./privateFileService";

/** Whole hours a Memo can stay pinned (spec #1580): 1 to 720, 24 to start. */
export const MEMO_MIN_PINNED_HOURS = 1;
export const MEMO_MAX_PINNED_HOURS = 720;
export const MEMO_FALLBACK_PINNED_HOURS = 24;

/** The private bucket a Memo PDF lives in (#1620 pattern). */
export const MEMO_PDF_BUCKET = "memo-pdfs";

/** True for whole hours between the minimum and maximum (what the form and the database both accept). */
export const isWholeHours = (value) =>
  /^\d+$/.test(String(value).trim()) && Number(value) >= MEMO_MIN_PINNED_HOURS && Number(value) <= MEMO_MAX_PINNED_HOURS;

/** Why a picked file cannot be the Memo PDF, or null when it can. */
export const memoPdfProblem = (file) =>
  file.type === "application/pdf" || /\.pdf$/i.test(file.name) ? null : "The file must be a PDF.";

/** The key a department is matched by: spaces trimmed, capitals ignored. */
export const departmentKey = (name) => String(name ?? "").trim().toLowerCase();

/** True when the audience covers this department (what the database's memo_audience_covers does). */
export function audienceCovers(memo, department) {
  if (memo.audience_all) return true;
  const key = departmentKey(department);
  return key !== "" && (memo.audience_departments ?? []).some((d) => departmentKey(d) === key);
}

/** "Everyone" or the department names, as one short phrase. */
export function audienceLabel(memo) {
  return memo.audience_all ? "Everyone" : (memo.audience_departments ?? []).join(", ");
}

/**
 * Memos (CONTEXT.md, spec #1580). Posting goes through `post_memo`; the tables are read-only to the app and the
 * database decides who may read what, so every list here is already what the caller may see.
 */
export const memoService = {
  /**
   * Every Memo the caller may read, newest first. Each carries its current Version (`version`) and
   * `toSign`: the caller was asked to sign the current Version and has not.
   */
  async list(employeeId) {
    const { data, error } = await supabase
      .from("memos")
      .select(
        "*, poster:employees!memos_posted_by_fkey(name), reminder:employees!memos_last_reminded_by_fkey(name), versions:memo_versions(id, version, subject, body, pdf_path, pdf_name, created_at)",
      )
      .order("posted_at", { ascending: false });
    if (error) throw new Error(error.message);

    let mine = [];
    if (employeeId) {
      const acks = await supabase
        .from("memo_acknowledgements")
        .select("memo_id, version_id, signed_at, signature_path")
        .eq("employee_id", employeeId);
      if (acks.error) throw new Error(acks.error.message);
      mine = acks.data || [];
    }

    return (data || []).map((memo) => {
      const version = (memo.versions || []).find((v) => v.version === memo.current_version) || null;
      const ack = version ? mine.find((a) => a.version_id === version.id) : null;
      // The newest Version this person signed (it may be older than the current one).
      const signedVersions = (memo.versions || [])
        .filter((v) => mine.some((a) => a.version_id === v.id && a.signed_at))
        .map((v) => v.version);
      return {
        ...memo,
        version,
        toSign: !!ack && !ack.signed_at,
        signedVersion: signedVersions.length ? Math.max(...signedVersions) : null,
        signedAt: ack?.signed_at ?? null,
        signaturePath: ack?.signature_path ?? null,
      };
    });
  },

  /** Stores a picked PDF in the private bucket, under the poster's id, and returns { path, name }. */
  async uploadPdf(file, employeeId) {
    const stored = await privateFileService.upload(MEMO_PDF_BUCKET, employeeId, file);
    return { path: stored.path, name: stored.name };
  },

  /** A short-lived link to open a Memo PDF, or null when the caller may not read it. */
  async pdfLink(path) {
    const [file] = await privateFileService.withUrls([{ path, bucket: MEMO_PDF_BUCKET }]);
    return file?.path ?? null;
  },

  /** Posts a Memo and returns its id. A PDF is uploaded first, if one was picked. */
  async post({ subject, body, audienceAll, departments, pinnedHours, pdfFile, employeeId }) {
    const pdf = pdfFile ? await this.uploadPdf(pdfFile, employeeId) : null;
    const { data, error } = await supabase.rpc("post_memo", {
      p_subject: (subject || "").trim(),
      p_body: (body || "").trim(),
      p_audience_all: !!audienceAll,
      p_departments: audienceAll ? [] : departments || [],
      p_pinned_hours: pinnedHours ?? null,
      p_pdf_path: pdf?.path ?? null,
      p_pdf_name: pdf?.name ?? null,
    });
    if (error) throw new Error(error.message);
    return data;
  },

  /**
   * Saves an edit. `kind` is "small" (the current Version, in place; every acknowledgement stays) or "new"
   * (the next Version, everyone in the audience signs again). `pdf` is the PDF to keep ({path,name}) or null;
   * a picked `pdfFile` replaces it.
   */
  async edit(memoId, { kind, subject, body, pinnedHours, pdf, pdfFile, employeeId }) {
    const file = pdfFile ? await this.uploadPdf(pdfFile, employeeId) : pdf ?? null;
    const args = {
      p_memo_id: memoId,
      p_subject: (subject || "").trim(),
      p_body: (body || "").trim(),
      p_pdf_path: file?.url ?? null,
      p_pdf_name: file?.name ?? null,
      p_pinned_hours: pinnedHours ?? null,
    };
    const { data, error } = await supabase.rpc(kind === "new" ? "post_memo_version" : "edit_memo_small", args);
    if (error) throw new Error(error.message);
    return data;
  },

  /** Changes who the Memo is for (HR and Super Admin). Added people are asked to sign; removed people lose unsigned rows. */
  async setAudience(memoId, { audienceAll, departments }) {
    const { error } = await supabase.rpc("set_memo_audience", {
      p_memo_id: memoId,
      p_audience_all: !!audienceAll,
      p_departments: audienceAll ? [] : departments || [],
    });
    if (error) throw new Error(error.message);
  },

  /** The edit record of Small fixes on a Memo (HR and Super Admin read it), newest first. */
  async edits(memoId) {
    const { data, error } = await supabase
      .from("memo_version_edits")
      .select("*, editor:employees!memo_version_edits_edited_by_fkey(name)")
      .eq("memo_id", memoId)
      .order("edited_at", { ascending: false });
    if (error) throw new Error(error.message);
    return data || [];
  },

  /** Signs the caller's acknowledgement of the Memo's current Version with their saved signature. */
  async sign(memoId) {
    const { data, error } = await supabase.rpc("sign_memo", { p_memo_id: memoId });
    if (error) throw new Error(error.message);
    return data;
  },

  /**
   * HR and Super Admin: everyone asked to sign the Memo's current Version, with their signature if signed.
   * Deleted employees who have not signed are left out. The database refuses anyone else.
   */
  async signingList(versionId) {
    const { data, error } = await supabase
      .from("memo_acknowledgements")
      .select("id, employee_id, signed_at, signature_path, employee:employees!memo_acknowledgements_employee_id_fkey(name, department, is_deleted)")
      .eq("version_id", versionId);
    if (error) throw new Error(error.message);
    return (data || [])
      .filter((a) => a.signed_at || !a.employee?.is_deleted)
      .map((a) => ({
        id: a.id,
        employeeId: a.employee_id,
        name: a.employee?.name ?? "—",
        department: a.employee?.department ?? "",
        signedAt: a.signed_at,
        signaturePath: a.signature_path,
      }))
      .sort((x, y) => Number(!!x.signedAt) - Number(!!y.signedAt) || x.name.localeCompare(y.name));
  },

  /** "Remind all": notifies everyone who has not signed the current Version. Returns { sent, reminded_at }. */
  async remindUnsigned(memoId) {
    const { data, error } = await supabase.rpc("remind_memo", { p_memo_id: memoId });
    if (error) throw new Error(error.message);
    return data;
  },

  /** The Department values active employees have today, one per spelling, sorted. */
  async departments() {
    const { data, error } = await supabase.from("employees").select("department, is_deleted");
    if (error) throw new Error(error.message);
    const seen = new Map();
    for (const row of data || []) {
      if (row.is_deleted) continue;
      const name = String(row.department ?? "").trim();
      if (name && !seen.has(departmentKey(name))) seen.set(departmentKey(name), name);
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b));
  },

  /** The default pinned hours (the one-row Memo settings record). */
  async getDefaultPinnedHours() {
    const { data, error } = await supabase.from("memo_settings").select("default_pinned_hours").eq("id", 1).maybeSingle();
    if (error) throw new Error(error.message);
    return data?.default_pinned_hours ?? MEMO_FALLBACK_PINNED_HOURS;
  },

  async setDefaultPinnedHours(hours, employeeId) {
    const { error } = await supabase
      .from("memo_settings")
      .update({ default_pinned_hours: hours, updated_at: new Date().toISOString(), updated_by: employeeId ?? null })
      .eq("id", 1);
    if (error) throw new Error(error.message);
  },
};
