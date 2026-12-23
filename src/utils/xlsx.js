import { buildXlsx, XLSX_MIME } from "../../supabase/functions/_shared/xlsx.js";

/**
 * The .xlsx writer lives in supabase/functions/_shared/xlsx.js, so the yearly
 * record (#1847) writes its files with the same code. See it for what a cell is.
 */
export { buildXlsx, XLSX_MIME };

/** Hands a link to the browser as a download. */
export function downloadLink(name, url) {
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/** Hands bytes to the browser as a download. */
export function downloadBytes(filename, bytes, type) {
  const blob = new Blob([bytes], { type });
  const url = URL.createObjectURL(blob);
  downloadLink(filename, url);
  URL.revokeObjectURL(url);
}

/** Builds the workbook and hands it to the browser as a download. */
export function downloadXlsx(filename, sheet) {
  downloadBytes(filename, buildXlsx(sheet), XLSX_MIME);
}
