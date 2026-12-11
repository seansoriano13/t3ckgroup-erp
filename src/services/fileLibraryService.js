import { supabase } from "../lib/supabase";

/** The modules the Files list draws from, in the words people use for them. */
export const FILE_MODULES = [
  { value: "SOR", label: "SOR" },
  { value: "PURCHASE_REQUEST", label: "Purchase Request" },
  { value: "IPAS", label: "IPAS" },
  { value: "TRANSMITTAL", label: "Transmittal" },
  { value: "GROUP_TASK", label: "Group Task" },
];

export const FILE_PAGE_SIZE = 25;

export const moduleLabel = (module) => FILE_MODULES.find((m) => m.value === module)?.label ?? module;

const shape = (row) => ({
  url: row.url ?? null,
  name: row.name,
  mimeType: row.mime_type ?? "",
  bytes: row.bytes ?? 0,
  module: row.module,
  recordId: row.record_id,
  recordLabel: row.record_label ?? "",
  uploadedBy: row.uploaded_by ?? null,
  uploadedAt: row.uploaded_at,
  // A Packing List file sits in private storage: it has a path, and no link until one is asked for.
  storagePath: row.storage_path ?? null,
});

/** What a picked file looks like once attached: a linked file, never a second upload. */
export function fileToAttachment(file) {
  return {
    url: file.url,
    name: file.name,
    type: file.mimeType || "application/octet-stream",
    bytes: file.bytes || 0,
    linked: true,
  };
}

export const fileLibraryService = {
  /**
   * One page of the files people attached across the app, newest first. The database lists only files from
   * records the caller can open. Returns `{ files, total }`.
   */
  async list({ query = "", module = null, limit = FILE_PAGE_SIZE, offset = 0 } = {}) {
    const { data, error } = await supabase.rpc("file_library", {
      p_query: String(query ?? "").trim() || null,
      p_module: module || null,
      p_limit: limit,
      p_offset: offset,
    });
    if (error) throw new Error(error.message || "Files could not be loaded.");
    const rows = data ?? [];
    return { files: rows.map(shape), total: Number(rows[0]?.total_count ?? 0) };
  },
};
