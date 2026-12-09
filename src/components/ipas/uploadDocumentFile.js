import toast from "react-hot-toast";

import { storageService } from "../../services/storageService";
import { isAllowedAttachment, isOverLimit, sizeLimitMessage } from "../../utils/attachments";

/**
 * Uploads a document's file to Cloudinary, as a payment's proof of payment is,
 * and returns its link. Says why with a toast and returns null when the file
 * isn't allowed, is too big or the upload fails.
 */
export async function uploadDocumentFile(file) {
  if (!file) return null;
  if (!isAllowedAttachment(file)) {
    toast.error(`${file.name} is not a supported file type.`);
    return null;
  }
  if (isOverLimit(file)) {
    toast.error(`${file.name}: ${sizeLimitMessage(file)}.`);
    return null;
  }
  try {
    const uploaded = await storageService.uploadFileToCloudinary(file);
    return uploaded?.url ?? null;
  } catch (error) {
    toast.error(error?.message || "The file couldn't be uploaded.");
    return null;
  }
}
