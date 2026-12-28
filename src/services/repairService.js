import { supabase } from "../lib/supabase";
import { callRpc } from "./callRpc";
import { REPAIR_PHOTO_MAX_BYTES, REPAIR_PHOTOS_BUCKET } from "../constants/repairs";

const shape = (row) => ({
  id: row.id,
  transmittalId: row.transmittal_id,
  transmittalNumber: row.transmittal_number,
  ipasId: row.ipas_id,
  ipasNumber: row.ipas_number,
  poNumber: row.po_number,
  opportunityId: row.opportunity_id,
  sorReference: row.sor_reference,
  sorProject: row.sor_project,
  product: row.product,
  quantity: Number(row.quantity),
  unit: row.unit,
  fault: row.fault,
  holderId: row.holder_id,
  holderName: row.holder_name,
  nextStep: row.next_step,
  nextDate: row.next_date,
  state: row.state,
  closingNote: row.closing_note,
  closedByName: row.closed_by_name,
  closedAt: row.closed_at,
  ratedGoodAt: row.rated_good_at,
  since: row.since,
  addedByName: row.added_by_name,
});

async function read(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data ?? [];
}

/** The Repair list (#2011). The database decides who reads and who writes; every write leaves a history line. */
export const repairService = {
  /** Every item the caller may read, longest wait first. */
  async list() {
    return ((await callRpc("repair_list")) ?? []).map(shape);
  },

  events(repairId) {
    return read(
      supabase
        .from("repair_events")
        .select("id, kind, detail, created_at, actor:employees!repair_events_actor_id_fkey(id, name)")
        .eq("repair_id", repairId)
        .order("created_at", { ascending: false }),
    );
  },

  photos(repairId) {
    return read(supabase.from("repair_photos").select("id, storage_path, file_name, uploaded_by").eq("repair_id", repairId).order("created_at"));
  },

  /** The pictures and videos taken at the checking of the item's Transmittal. */
  slipPhotos(transmittalId) {
    return read(supabase.from("pms_evidence").select("id, kind, storage_path, file_name").eq("transmittal_id", transmittalId).order("created_at"));
  },

  async photoUrl(storagePath, expiresIn = 3600) {
    const { data, error } = await supabase.storage.from(REPAIR_PHOTOS_BUCKET).createSignedUrl(storagePath, expiresIn);
    if (error) throw error;
    return data.signedUrl;
  },

  async people() {
    return (await callRpc("repair_people")) ?? [];
  },

  async searchSors(term) {
    return (await callRpc("repair_sor_search", { p_term: term })) ?? [];
  },

  /** An SOR's open items, for someone with full access to it. */
  async forSor(opportunityId, products = null) {
    return (await callRpc("repairs_for_sor", { p_opportunity_id: opportunityId, p_products: products })) ?? [];
  },

  add({ product, fault, quantity = 1, unit = null, opportunityId = null, holderId = null, nextStep = null, nextDate = null }) {
    return callRpc("repair_add", {
      p_product: product,
      p_fault: fault,
      p_quantity: quantity,
      p_unit: unit,
      p_opportunity_id: opportunityId,
      p_holder_id: holderId,
      p_next_step: nextStep,
      p_next_date: nextDate || null,
    });
  },

  setNext(id, { holderId = null, nextStep = null, nextDate = null }) {
    return callRpc("repair_set_next", { p_id: id, p_holder_id: holderId, p_next_step: nextStep, p_next_date: nextDate || null });
  },

  close(id, state, note) {
    return callRpc("repair_close", { p_id: id, p_state: state, p_note: note });
  },

  reopen(id) {
    return callRpc("repair_reopen", { p_id: id });
  },

  /** Uploads a photo and records it; a file the database then refuses is removed again. */
  async addPhoto(id, file) {
    if (!file?.type?.startsWith("image/")) throw new Error("Photos only.");
    if (file.size > REPAIR_PHOTO_MAX_BYTES) throw new Error("A photo must be 20 MB or less.");
    const path = `${id}/${crypto.randomUUID()}-${file.name.replace(/[^\w.\- ]+/g, "_")}`;
    const { error } = await supabase.storage.from(REPAIR_PHOTOS_BUCKET).upload(path, file, { contentType: file.type, upsert: false });
    if (error) throw error;
    try {
      return await callRpc("repair_add_photo", { p_id: id, p_path: path, p_file_name: file.name, p_mime: file.type, p_size: file.size });
    } catch (refused) {
      await supabase.storage.from(REPAIR_PHOTOS_BUCKET).remove([path]);
      throw refused;
    }
  },

  async removePhoto(photo) {
    const { error } = await supabase.storage.from(REPAIR_PHOTOS_BUCKET).remove([photo.storage_path]);
    if (error) throw error;
    await callRpc("repair_remove_photo", { p_photo_id: photo.id });
  },
};
