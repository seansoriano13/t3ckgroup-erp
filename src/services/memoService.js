import { supabase } from "../lib/supabase";
import { privateFileService } from "./privateFileService";

/** Whole hours a Memo can stay pinned (spec #1580): 1 to 720, 24 to start. */
export const MEMO_MIN_PINNED_HOURS = 1;
export const MEMO_MAX_PINNED_HOURS = 720;
export const MEMO_FALLBACK_PINNED_HOURS = 24;

/** The private bucket a Memo document (Word or PDF) lives in (#1620 pattern). */
export const MEMO_PDF_BUCKET = "memo-pdfs";

/** True for whole hours between the minimum and maximum (what the form and the database both accept). */
export const isWholeHours = (value) =>
  /^\d+$/.test(String(value).trim()) && Number(value) >= MEMO_MIN_PINNED_HOURS && Number(value) <= MEMO_MAX_PINNED_HOURS;

const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** "docx", "pdf" or null, from the file name. */
export const memoFileKind = (name) => String(name ?? "").match(/\.(docx|pdf)$/i)?.[1].toLowerCase() ?? null;

/** The largest file the bucket takes. */
export const MEMO_MAX_FILE_BYTES = 100 * 1024 * 1024;

/** Why a picked file cannot be the Memo, or null when it can. */
export const memoFileProblem = (file) => {
  if (/\.doc$/i.test(file.name)) return "This is an old Word file (.doc). Save it as .docx or PDF, then upload it again.";
  if (/\.(gdoc|odt|pages)$/i.test(file.name)) return "Download it as Word (.docx) or PDF first, then upload that file.";
  if (!memoFileKind(file.name)) return "The file must be Word (.docx) or PDF.";
  if (file.size > MEMO_MAX_FILE_BYTES) return "The file is larger than 100 MB.";
  return null;
};

/** The most pictures one Memo takes (the database refuses more). */
export const MEMO_MAX_PICTURES = 20;

const PICTURE_TYPES = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
const PICTURE_TYPE_LIST = [...new Set(Object.values(PICTURE_TYPES))];

/** What the picture chooser offers. */
export const MEMO_PICTURE_ACCEPT = [...PICTURE_TYPE_LIST, ...Object.keys(PICTURE_TYPES).map((ext) => `.${ext}`)].join(",");

/** The picture's type, from the file itself or else its name; null when a Memo cannot take it. */
const pictureType = (file) =>
  PICTURE_TYPE_LIST.includes(file.type) ? file.type : (PICTURE_TYPES[String(file.name ?? "").match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase()] ?? null);

/** True for a file that is meant as a picture, whether a Memo can take it or not. */
export const isPictureFile = (file) => /^image\//.test(file.type) || /\.(jpe?g|png|webp|gif|bmp|heic|heif|avif|svg|tiff?)$/i.test(file.name);

/** Why a picked file cannot be one of the Memo's pictures, or null when it can. */
export const memoPictureProblem = (file) => {
  if (!pictureType(file)) return `${file.name} cannot be used. Pictures must be JPG, PNG or WebP.`;
  if (file.size > MEMO_MAX_FILE_BYTES) return `${file.name} is larger than 100 MB.`;
  return null;
};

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
        "*, poster:employees!memos_posted_by_fkey(name), reminder:employees!memos_last_reminded_by_fkey(name), versions:memo_versions(id, version, subject, body, pdf_path, pdf_name, pictures, created_at)",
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

  /** Stores a picked document in the private bucket, under the poster's id, and returns { path, name }. */
  async uploadDocument(file, employeeId) {
    // Computers without Word leave the type blank; the bucket only takes the two it knows.
    const type = memoFileKind(file.name) === "docx" ? DOCX_TYPE : "application/pdf";
    const typed = file.type === type ? file : new File([file], file.name, { type });
    const stored = await privateFileService.upload(MEMO_PDF_BUCKET, employeeId, typed);
    return { path: stored.path, name: stored.name };
  },

  /**
   * Stores the newly picked pictures and returns the whole list, in order, as the Version keeps it. An entry is
   * either already stored ({path, name}) or picked ({file}). One that was cropped, turned or flipped also has its
   * `edit` and the untouched original: `source` when that is stored already, else `original`, kept at full size.
   */
  async uploadPictures(pictures, employeeId) {
    const store = async (file, options) => {
      const type = pictureType(file);
      const typed = file.type === type ? file : new File([file], file.name, { type });
      return privateFileService.upload(MEMO_PDF_BUCKET, employeeId, typed, options);
    };
    return Promise.all(
      (pictures ?? []).map(async ({ file, path, name, edit, source, original }) => {
        const shown = file ? await store(file) : { path };
        if (!edit) return { path: shown.path, name };
        return { path: shown.path, name, edit, source: source ?? (await store(original, { keepSize: true })).path };
      }),
    );
  },

  /** The pictures with a short-lived `url` on each; null when the caller may not open it. */
  async pictureLinks(pictures) {
    return privateFileService.withUrls((pictures ?? []).map((p) => ({ ...p, bucket: MEMO_PDF_BUCKET })));
  },

  /** A short-lived link to a Memo's document, or null when the caller may not read it. */
  async documentLink(path) {
    const [file] = await privateFileService.withUrls([{ path, bucket: MEMO_PDF_BUCKET }]);
    return file?.url ?? null;
  },

  /** The document itself, to draw its pages. */
  async documentBlob(path) {
    const url = await this.documentLink(path);
    if (!url) throw new Error("The document could not be found.");
    const res = await fetch(url);
    if (!res.ok) throw new Error("The document could not be downloaded.");
    return res.blob();
  },

  /** Posts a Memo and returns its id. The document and the pictures are uploaded first. */
  async post({ subject, body, audienceAll, departments, pinnedHours, file, pictures, employeeId }) {
    const stored = file ? await this.uploadDocument(file, employeeId) : null;
    const kept = await this.uploadPictures(pictures, employeeId);
    const { data, error } = await supabase.rpc("post_memo", {
      p_subject: (subject || "").trim(),
      p_body: (body || "").trim(),
      p_audience_all: !!audienceAll,
      p_departments: audienceAll ? [] : departments || [],
      p_pinned_hours: pinnedHours ?? null,
      p_pdf_path: stored?.path ?? null,
      p_pdf_name: stored?.name ?? null,
      p_pictures: kept,
    });
    if (error) throw new Error(error.message);
    return data;
  },

  /**
   * Saves an edit. `kind` is "small" (the current Version, in place; every acknowledgement stays) or "new"
   * (the next Version, everyone in the audience signs again). `document` is the one to keep ({path,name})
   * or null; a picked `file` replaces it. `pictures` is the whole list to keep, in order.
   */
  async edit(memoId, { kind, subject, body, pinnedHours, document, file, pictures, employeeId }) {
    const stored = file ? await this.uploadDocument(file, employeeId) : document ?? null;
    const kept = await this.uploadPictures(pictures, employeeId);
    const args = {
      p_memo_id: memoId,
      p_subject: (subject || "").trim(),
      p_body: (body || "").trim(),
      p_pdf_path: stored?.path ?? null,
      p_pdf_name: stored?.name ?? null,
      p_pinned_hours: pinnedHours ?? null,
      p_pictures: kept,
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
   * Everyone asked to sign the Memo's current Version, not-yet first. Anyone who may read the Memo gets the
   * names; only HR and Super Admin get `signaturePath`.
   */
  async signingList(memoId) {
    const { data, error } = await supabase.rpc("memo_signing_list", { p_memo_id: memoId });
    if (error) throw new Error(error.message);
    return (data || [])
      .map((a) => ({
        id: a.id,
        employeeId: a.employee_id,
        name: a.name ?? "—",
        department: a.department ?? "",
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
