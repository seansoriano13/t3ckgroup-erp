import { supabase } from "../lib/supabase";
import { resizePhoto } from "../utils/resizePhoto";
import { ACCREDITATION_BUCKET, ACCREDITATION_MAX_BYTES, ACCREDITATION_MIME_TYPES } from "../constants/accreditation";

/**
 * The applicant's side of Supplier Accreditation (#1548): no login, every call carries the invite token.
 * The database answers `{ ok: false, reason }` rather than raising, so a wrong token is counted by its
 * rate limit; that answer is passed on as an AccreditationRefusal.
 */
export class AccreditationRefusal extends Error {
  constructor(reason, missing = []) {
    super(MESSAGES[reason] || MESSAGES.failed);
    this.name = "AccreditationRefusal";
    this.reason = reason;
    this.missing = missing;
  }
}

const MESSAGES = {
  not_found: "This link does not work.",
  rate_limited: "Too many tries. Please wait a minute, then try again.",
  not_editable: "This application can no longer be changed here.",
  bad_file: "That file was not accepted. Use a PDF, JPG or PNG up to 10 MB.",
  missing: "Some required papers are still missing.",
  failed: "Something went wrong. Please try again.",
};

const answer = (data) => {
  if (!data?.ok) throw new AccreditationRefusal(data?.reason, data?.missing);
  return data;
};

const call = async (name, args) => {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(error.message);
  return answer(data);
};

const signedLink = async (body) => {
  const { data, error } = await supabase.functions.invoke("accreditation-files", { body });
  if (error) throw new Error(MESSAGES.failed);
  return answer(data);
};

export const accreditationSupplierService = {
  open: (token) => call("accreditation_supplier_open", { p_token: token }),

  save: (token, details) => call("accreditation_supplier_save", { p_token: token, p_details: details }),

  setExpiry: (token, paperId, date) =>
    call("accreditation_supplier_set_expiry", { p_token: token, p_paper_id: paperId, p_expiry_date: date || null }),

  submit: (token) => call("accreditation_supplier_submit", { p_token: token }),

  /** Checks the type, shrinks a photo, checks the size, uploads through a signed link, then records it. */
  async upload(token, paperId, file) {
    if (!ACCREDITATION_MIME_TYPES.includes(file.type)) {
      throw new Error(`${file.name} is not a PDF, JPG or PNG. Save or scan it as one of those, then try again.`);
    }
    const toSend = await resizePhoto(file);
    if (toSend.size > ACCREDITATION_MAX_BYTES) {
      throw new Error(`${file.name} is over 10 MB. Send a smaller scan or photo.`);
    }
    const slot = await signedLink({ token, action: "upload", paperId, mimeType: file.type, sizeBytes: toSend.size });
    const { error } = await supabase.storage
      .from(ACCREDITATION_BUCKET)
      .uploadToSignedUrl(slot.path, slot.uploadToken, toSend, { contentType: file.type });
    if (error) throw new Error(MESSAGES.failed);
    await call("accreditation_supplier_add_file", {
      p_token: token,
      p_paper_id: paperId,
      p_path: slot.path,
      p_file_name: file.name,
    });
  },

  /** A short-lived link to the applicant's own current file. */
  async openUrl(token, paperId) {
    return (await signedLink({ token, action: "open", paperId })).url;
  },
};
