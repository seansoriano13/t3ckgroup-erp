/**
 * Two suppliers of a Canvass side by side (#1999, spec #1994): which of their answers differ. Pure:
 * no network, no React. It reads the grid `buildCanvassGrid` drew, so names, masked money and the
 * Canvass's own rates are whatever the grid has.
 *
 * Brand and description are the same when only case or spacing differ. A blank beside a value is a
 * difference; two blanks are not. Prices compare in PHP at the Canvass's rates. With no money to
 * read there is no price field and no total.
 */

import { extendedCentavos, pesosFromCentavos } from "./costingMath";
import { leadTimeText } from "./leadTime";

const blank = (value) => value === null || value === undefined || value === "";

const words = (value) => String(value ?? "").trim().replace(/\s+/g, " ") || null;

const sameText = (a, b) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();

/** 0 or 1 for the lower of two numbers, null when they are equal or either is blank. */
const lower = (a, b) => (blank(a) || blank(b) || Number(a) === Number(b) ? null : Number(a) < Number(b) ? 0 : 1);

function field(key, label, values, extra = {}) {
  return { key, label, values, differs: !sameText(values[0], values[1]), better: null, ...extra };
}

/** What a supplier says once for the whole quote. */
function terms(pair) {
  const day = (value) => (blank(value) ? null : String(value).slice(0, 10));
  return [
    field("leadTime", "Lead time", pair.map((s) => words(leadTimeText(s.leadTimeDays, s.leadTime))), {
      better: lower(pair[0].leadTimeDays, pair[1].leadTimeDays),
    }),
    field("qualityNote", "Quality note", pair.map((s) => words(s.qualityNote))),
    field("validUntil", "Quote holds until", pair.map((s) => day(s.validUntil))),
  ];
}

/**
 * The price of one line. Both in PHP when the rates allow it. Without a rate on either side, two
 * prices in one currency still compare as typed; anything else that is not blank on both is shown
 * as a difference with neither marked better.
 */
function priceField(cells, pair) {
  const values = cells.map((cell, i) =>
    cell && !blank(cell.unitPrice)
      ? { unitPrice: cell.unitPrice, total: cell.total, php: cell.phpFigure ?? null, currency: pair[i].currency }
      : null,
  );
  const [a, b] = values;
  let figures = null;
  if (a && b) {
    if (!blank(a.php) && !blank(b.php)) figures = [a.php, b.php];
    else if (blank(a.php) && blank(b.php) && a.currency === b.currency) figures = [a.unitPrice, b.unitPrice];
  }
  const differs = figures ? Number(figures[0]) !== Number(figures[1]) : Boolean(a || b);
  return { key: "price", label: "Price", values, differs, better: figures ? lower(...figures) : null };
}

/**
 * The difference in PHP over the lines both quoted with a PHP figure. `only` counts the lines just
 * one of them quoted; `leftOut` the lines both quoted that have no PHP figure on a side.
 */
function totalDifference(lines, canReadMoney) {
  const only = [0, 1].map((i) => lines.filter((l) => l.quoted[i] && !l.quoted[1 - i]).length);
  const sums = [0n, 0n];
  let lineCount = 0;
  let leftOut = 0;
  for (const line of lines) {
    if (!canReadMoney || !line.quoted[0] || !line.quoted[1]) continue;
    const price = line.fields.find((f) => f.key === "price");
    const amounts = price.values.map((v) => extendedCentavos(v?.php ?? null, line.item.quantity));
    if (amounts.some((a) => a === null)) leftOut += 1;
    else {
      lineCount += 1;
      sums[0] += amounts[0];
      sums[1] += amounts[1];
    }
  }
  const gap = sums[0] > sums[1] ? sums[0] - sums[1] : sums[1] - sums[0];
  return {
    only,
    leftOut,
    lineCount,
    sums: lineCount ? sums.map(pesosFromCentavos) : null,
    difference: lineCount ? pesosFromCentavos(gap) : null,
    cheaper: lineCount && gap !== 0n ? (sums[0] < sums[1] ? 0 : 1) : null,
  };
}

/**
 * `{ suppliers, terms, lines, total }` for two suppliers of `grid`, or null when either is not
 * there. Every `values` and `quoted` pair is in the order asked. Cancelled lines are left out.
 */
export function compareSuppliers(grid, firstId, secondId) {
  const at = [firstId, secondId].map((id) => grid.suppliers.findIndex((s) => s.id === id));
  if (at.includes(-1) || at[0] === at[1]) return null;
  const pair = at.map((i) => grid.suppliers[i]);

  const lines = grid.lines
    .filter((line) => !line.cancelled)
    .map((line) => {
      const cells = at.map((i) => (line.cells[i].quoted ? line.cells[i] : null));
      const quoted = cells.map(Boolean);
      const fields = [
        ...(grid.canReadMoney ? [priceField(cells, pair)] : []),
        field("brand", "Brand", cells.map((c) => words(c?.quote.brand))),
        field("description", "Description", cells.map((c) => words(c?.quote.description))),
      ];
      return { id: line.id, item: line.item, quoted, fields, differs: quoted[0] !== quoted[1] || fields.some((f) => f.differs) };
    });

  return { suppliers: pair, terms: terms(pair), lines, total: totalDifference(lines, grid.canReadMoney) };
}
