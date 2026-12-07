import { supabase } from "../lib/supabase";
import { packingMimeOf } from "../utils/packingFiles";

/**
 * The files in the "Packing List" document of each given IPAS (`[{ id, number }]`), for Use this file
 * (#1537, spec #1534). The tables' own policies decide what the caller may read, so a person without IPAS
 * access gets an empty list. Returns `[{ id, ipasId, ipasNumber, fileName, url }]`, oldest first; `id` is the
 * ipas_document_files row.
 */
export async function ipasPackingFiles(ipas) {
  const numbers = new Map(ipas.map((i) => [i.id, i.number]));
  const ids = [...numbers.keys()];
  if (ids.length === 0) return [];
  const kinds = await supabase.from("ipas_options").select("id").eq("list", "document_kind").eq("label", "Packing List");
  if (kinds.error) throw kinds.error;
  if (!kinds.data?.length) return [];
  const docs = await supabase
    .from("ipas_documents")
    .select("id, ipas_id")
    .in("ipas_id", ids)
    .in("kind_id", kinds.data.map((k) => k.id));
  if (docs.error) throw docs.error;
  if (!docs.data?.length) return [];
  const ipasOf = new Map(docs.data.map((d) => [d.id, d.ipas_id]));
  const files = await supabase
    .from("ipas_document_files")
    .select("id, document_id, url, file_name, created_at")
    .in("document_id", [...ipasOf.keys()])
    .order("created_at", { ascending: true });
  if (files.error) throw files.error;
  return (files.data ?? []).map((f) => ({
    id: f.id,
    ipasId: ipasOf.get(f.document_id),
    ipasNumber: numbers.get(ipasOf.get(f.document_id)),
    fileName: f.file_name,
    url: f.url,
  }));
}

/**
 * Downloads an IPAS file (stored as a link) as a File, ready to be copied into a slip's own storage. The File
 * carries `sourceIpasFileId` so the slip can record which IPAS file it came from.
 */
export async function fetchIpasFile(file) {
  const response = await fetch(file.url);
  if (!response.ok) throw new Error("The IPAS file could not be downloaded.");
  const blob = await response.blob();
  const copy = new File([blob], file.fileName, { type: packingMimeOf({ name: file.fileName, type: blob.type }) ?? blob.type });
  copy.sourceIpasFileId = file.id;
  return copy;
}
