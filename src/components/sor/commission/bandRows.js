// The rows of a policy table as its form edits them: the KPI table (#1908) and the sales target's deduction table (#1911).
// Highest first, `[{ from, value }]`, both as typed. A row ends just below the one above it and the last one starts at
// 0, so there is never a gap or an overlap. `table` says how the two differ: `top` (where the first row ends), `field`
// (the percentage's name in the database), `lowestTyped` (whether the last row takes a percentage) and `problems`.

const isWhole = (text, top) => /^\d{1,3}$/.test(text.trim()) && Number(text) <= top;

const EMPTY = { from: "", value: "" };
const LAST = { from: "0", value: "" };

export const rowsFromBands = (bands, { field, lowestTyped }) => {
  if (bands.length === 0) return lowestTyped ? [LAST] : [EMPTY, LAST];
  return bands.map((band) => ({ from: String(band.from), value: band[field] == null ? "" : String(band[field]) }));
};

/** A new row, above the last one. */
export const withNewRow = (rows) => [...rows.slice(0, -1), EMPTY, rows.at(-1)];

/** Where row `i` ends: just below the row above it. "" while that is not known. */
export const rowEnd = (rows, i, { top }) => (i === 0 ? top : isWhole(rows[i - 1].from, top) ? Number(rows[i - 1].from) - 1 : "");

/** The rows as the database takes them (`bands`), or what is wrong (`problem`). */
export function bandsFromRows(rows, table) {
  const { top, field, lowestTyped, problems } = table;
  const last = rows.length - 1;
  const typed = (i) => i < last || lowestTyped;
  let above = top + 1;
  for (const [i, { from, value }] of rows.entries()) {
    if (!isWhole(from, top) || (Number(from) === 0 && i < last)) return { problem: problems.from };
    if (Number(from) >= above) return { problem: `Each row starts below the one above it: ${from} is not below ${above}.` };
    if (typed(i) && (value === "" || !(Number(value) >= 0 && Number(value) <= 100))) return { problem: problems.value };
    above = Number(from);
  }
  return { bands: rows.map((row, i) => ({ from: Number(row.from), to: rowEnd(rows, i, table), [field]: typed(i) ? Number(row.value) : null })) };
}
