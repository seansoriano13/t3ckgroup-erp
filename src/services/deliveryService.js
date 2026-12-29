import { supabase } from "../lib/supabase";
import { callRpc } from "./callRpc";
import { DELIVERY_PHOTOS_BUCKET } from "../constants/deliveries";

/** A resent upload finds its file already there: that is done, not an error. */
const alreadyThere = (error) => String(error?.statusCode) === "409" || /already exists|duplicate/i.test(error?.message ?? "");

/**
 * The delivery checklist (#2012). The database decides who reads and writes, sends no price, and makes
 * every write safe to send twice, because the phone resends what it could not confirm.
 */
export const deliveryService = {
  /** Everything the SOR's button and the phone screen show; null for someone who may not read. */
  get(opportunityId) {
    return callRpc("delivery_check_get", { p_opportunity_id: opportunityId });
  },

  start(opportunityId) {
    return callRpc("delivery_check_start", { p_opportunity_id: opportunityId });
  },

  putLine({ checkId, lineId, at, state, description = null, unit = null }) {
    return callRpc("delivery_check_put_line", {
      p_check_id: checkId,
      p_line_id: lineId,
      p_at: at,
      p_ticked: state.ticked,
      p_counted: state.counted,
      p_going: state.going,
      p_note: state.note,
      p_description: description,
      p_unit: unit,
    });
  },

  save({ checkId, outcome, note = null, missingLineIds = [], at }) {
    return callRpc("delivery_check_save", {
      p_check_id: checkId,
      p_outcome: outcome,
      p_note: note,
      p_missing_line_ids: missingLineIds,
      p_at: at,
    });
  },

  async addPhoto({ checkId, lineId, photoId, name, mime, size }, blob) {
    const path = `${checkId}/${lineId}/${photoId}-${name.replace(/[^\w.\- ]+/g, "_")}`;
    const { error } = await supabase.storage.from(DELIVERY_PHOTOS_BUCKET).upload(path, blob, { contentType: mime, upsert: false });
    if (error && !alreadyThere(error)) throw error;
    await callRpc("delivery_check_add_photo", { p_photo_id: photoId, p_line_id: lineId, p_path: path, p_file_name: name, p_mime: mime, p_size: size });
  },

  async photoUrl(storagePath, expiresIn = 3600) {
    const { data, error } = await supabase.storage.from(DELIVERY_PHOTOS_BUCKET).createSignedUrl(storagePath, expiresIn);
    if (error) throw error;
    return data.signedUrl;
  },
};
