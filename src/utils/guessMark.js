/**
 * The "~" on a cost that looks like a round guess (#1992). One place holds the rule for "looks round" and
 * which figures are asked about. It only reads the figures the viewer was sent, so someone who is not sent
 * an amount gets no mark for it (ADR 0065). It changes no figure and blocks nothing.
 */
import { COMPONENT_COST_BANDS, COST_ROW_BANDS, MATRIX_MONEY_BANDS, inAnyBand } from "../constants/costing";
import { costUnit } from "./costingMath";

const has = (value) => value !== null && value !== undefined && value !== "";

/**
 * Does this amount look like a guess: whole pesos, three digits or more, and only zeros after the first two
 * (500, 4,500, 120,000). A blank, a zero, a short number or one with centavos does not.
 */
export function looksRound(amount) {
  if (!has(amount)) return false;
  const centavos = Math.round(Number(amount) * 100);
  if (!(centavos > 0) || centavos % 100 !== 0) return false;
  const digits = String(centavos / 100);
  return digits.length >= 3 && /^0+$/.test(digits.slice(2));
}

/** Is there an Offer, a quotation or a P0 behind this Component's costs, so it is never marked. */
export function hasEvidence(component) {
  return Boolean(
    has(component.p0_unit_price) ||
      has(component.p0_quoted_unit_price) ||
      component.acquire_from_offer_id ||
      component.canvass?.winner ||
      (Array.isArray(component.documents) && component.documents.length > 0),
  );
}

export const guessKey = (table, rowId, column) => `${table}:${rowId}:${column}`;

/**
 * The marks of a shaped matrix (`costingMatrixService.get`): a Map of `guessKey` -> `{ table, rowId,
 * column, amount, step, canConfirm }`. A figure somebody already said is right (`matrix.guessOks`, which
 * the database drops when the figure changes) is not in it.
 *
 *   A part       its Acquire (not one Odoo filled), and a Final Acquire somebody typed over the rule.
 *   Other costs  the row's amount, and Marketing.
 */
export function guessMarks(matrix) {
  const marks = new Map();
  if (!matrix) return marks;
  const answered = new Set((matrix.guessOks ?? []).map((ok) => guessKey(ok.table_name, ok.row_id, ok.column_name)));
  const add = (table, rowId, column, amount, step, bands) => {
    const key = guessKey(table, rowId, column);
    if (!looksRound(amount) || answered.has(key)) return;
    marks.set(key, { table, rowId, column, amount: Number(amount), step, canConfirm: inAnyBand(matrix.bands, bands) });
  };

  for (const line of matrix.tenderLines ?? []) {
    for (const part of line.components ?? []) {
      if (hasEvidence(part)) continue;
      const table = "costing_component_costs";
      if (part.acquire_source !== "odoo") add(table, part.id, "acquire_unit", part.acquire_unit, "costs", COMPONENT_COST_BANDS.acquire_unit);
      if (part.final_acquire_typed) add(table, part.id, "final_acquire_unit", part.final_acquire_unit, "finalAcquire", COMPONENT_COST_BANDS.final_acquire_unit);
    }
  }
  for (const row of matrix.costRows ?? []) {
    const column = has(row.final_acquire_unit) ? "final_acquire_unit" : "acquire_unit";
    const unit = costUnit(row);
    const amount = has(row.abcAmount) ? row.abcAmount : has(unit) ? Math.round(Number(unit) * Number(row.quantity ?? 1) * 100) / 100 : null;
    // A row typed as a percent of the ABC is changed through the percent too (#963).
    const bands = has(row.abc_pct) && column === "acquire_unit" ? [...COST_ROW_BANDS.acquire_unit, ...COST_ROW_BANDS.abc_pct] : COST_ROW_BANDS[column];
    add("costing_cost_rows", row.id, column, amount, "otherCosts", bands);
  }
  add("costing_matrix_money", matrix.matrixId, "marketing", matrix.money?.marketing, "otherCosts", MATRIX_MONEY_BANDS.marketing);
  return marks;
}
