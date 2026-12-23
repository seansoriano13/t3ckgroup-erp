// The Sales Target Deduction (#1911) as its screens say it. Pure: the database works out every figure.

const isWholePercent = (value) => /^\d{1,2}$/.test(String(value));

/** The deduction table as its form edits it: the first percent of each row, highest first. The last row always starts at 0. */
export const rowsFromBands = (bands) => (bands.length ? bands.map((b) => ({ from: String(b.from), take: String(b.take) })) : [{ from: "0", take: "" }]);

/** Where row `i` ends: just below the row above it, and at 99 for the first. "" while that is not known. */
export const rowEnd = (rows, i) => (i === 0 ? 99 : isWholePercent(rows[i - 1].from) ? Number(rows[i - 1].from) - 1 : "");

/** The rows as the database takes them, or what is wrong. A row ends where the one above it starts, so there is no gap. */
export function bandsFromRows(rows) {
  let above = 100;
  for (const [i, { from, take }] of rows.entries()) {
    if (!isWholePercent(from) || (Number(from) === 0 && i < rows.length - 1)) return { problem: "Each row starts at a whole percent from 1 to 99." };
    if (Number(from) >= above) return { problem: `Each row starts below the one above it: ${from} is not below ${above}.` };
    if (take === "" || !(Number(take) >= 0 && Number(take) <= 100)) return { problem: "Type what each row takes off, from 0 to 100 percent." };
    above = Number(from);
  }
  return { bands: rows.map((row, i) => ({ from: Number(row.from), to: rowEnd(rows, i), take: Number(row.take) })) };
}

/** What the result of a target year does to Sales shares, and when. */
export function deductionLine({ result, take, isOver, releaseYear }) {
  const release = `the May ${releaseYear} release`;
  if (result == null) return `No target is typed yet. ${release[0].toUpperCase()}${release.slice(1)} needs it.`;
  if (take == null) return `Below 100%, Sales shares on ${release} are lowered. By how much is not typed yet.`;
  if (take === 0) return result >= 100 ? `The target is reached, so nothing is taken off ${release}.` : `At this result nothing is taken off ${release}.`;
  return `${isOver ? "This" : "If it stays here, this"} takes ${take}% off every Sales share on ${release}.`;
}
