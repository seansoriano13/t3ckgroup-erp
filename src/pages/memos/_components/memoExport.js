/** Memo signing list: counts and the CSV export (spec #1580, #1588). Pure apart from `downloadSigningCsv`. */

export function signingCounts(rows) {
  const signed = rows.filter((r) => r.signedAt).length;
  return { total: rows.length, signed, notSigned: rows.length - signed };
}

/** Manila time, "2026-12-10 09:30". */
export function manilaStamp(iso) {
  if (!iso) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const get = (t) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

// A cell that starts with = + - @ would run as a formula in a spreadsheet; a leading apostrophe stops that.
const cell = (v) => {
  let text = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};

export const SIGNING_CSV_HEADER = ["Memo number", "Subject", "Version", "Name", "Department", "Status", "Signed at (Manila)"];

export function signingCsv(memo, rows) {
  const lines = rows.map((r) =>
    [memo.number, memo.version?.subject, memo.current_version, r.name, r.department, r.signedAt ? "Signed" : "Not signed", manilaStamp(r.signedAt)]
      .map(cell)
      .join(","),
  );
  return "\ufeff" + [SIGNING_CSV_HEADER.map(cell).join(","), ...lines].join("\r\n");
}

export function downloadSigningCsv(memo, rows) {
  const blob = new Blob([signingCsv(memo, rows)], { type: "text/csv;charset=utf-8;" });
  saveBlob(blob, `${memo.number}-v${memo.current_version}-signing-list.csv`);
}

/** Saves a file to the person's computer. */
export function saveBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", fileName);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
