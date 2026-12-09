/** What a Transmittal's Packing List accepts (#1535, spec #1534): PDF, JPG or PNG, 50 MB or less each. */
export const PACKING_FILE_MAX_BYTES = 52428800;
export const PACKING_FILE_ACCEPT = ".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png";

const MIME_BY_EXTENSION = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png" };
const CONVERT_TO_PDF_EXTENSIONS = ["xls", "xlsx", "xlsm", "csv", "doc", "docx"];

const extensionOf = (name) => String(name ?? "").split(".").pop().toLowerCase();

/** The stored content type for a picked file: its own, or the one its extension names. */
export function packingMimeOf(file) {
  if (Object.values(MIME_BY_EXTENSION).includes(file.type)) return file.type;
  return MIME_BY_EXTENSION[extensionOf(file.name)] ?? null;
}

/** Why a picked file can't go on a Packing List, in plain words; null when it can. */
export function checkPackingFile(file) {
  if (!packingMimeOf(file)) {
    return CONVERT_TO_PDF_EXTENSIONS.includes(extensionOf(file.name))
      ? `${file.name} can't be added. Save it as PDF first.`
      : `${file.name} can't be added. Use a PDF, JPG or PNG.`;
  }
  if (file.size > PACKING_FILE_MAX_BYTES) return `${file.name} is over 50 MB.`;
  return null;
}
