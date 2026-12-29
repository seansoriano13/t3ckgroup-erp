import { describe, expect, it } from "vitest";

import { ABC_MODE, BID_VERDICT, COSTING_BAND, COSTING_TIER } from "../constants/costing";
import { costRowFigure, figureAmount, isDecided, isSent, mayChange, movedSince, suggestionsByStep, suggestionsFor, totalPreview } from "./suggestNumber";

const PART = "costing_component_costs";
const ROW = "costing_cost_rows";
const PRICE = "costing_tender_line_prices";
const MONEY = "costing_matrix_money";
const MATRIX = "costing_matrices";

const part = (id, quantity, acquire, final = null) => ({ id, tender_line_id: "l1", quantity, acquire_unit: acquire, final_acquire_unit: final });
const matrixOf = (over = {}) => ({
  matrixId: "m1",
  tier: COSTING_TIER.CLOSED_BOOK,
  bands: [COSTING_BAND.PURCHASING],
  abc: { mode: ABC_MODE.BY_LINE, total: null },
  offer: { mode: ABC_MODE.BY_LINE, total: null },
  tenderLines: [{ id: "l1", quantity: 2, abc_unit: 900, final_offer_unit: 800, components: [part("p1", 2, 100, 150), part("p2", 1, 50, 60)] }],
  costRows: [{ id: "r1", quantity: 3, acquire_unit: 10, final_acquire_unit: null }],
  money: { marketing: 5 },
  suggestions: [],
  ...over,
});
const suggestion = (id, table, row, column, amount, over = {}) => ({ id, table_name: table, row_id: row, column_name: column, amount, was: null, suggested_at: `2026-12-29T0${id}:00:00Z`, ...over });
const acquire = { table: PART, rowId: "p1", column: "acquire_unit" };

describe("who may suggest and who may answer", () => {
  it("only offers a figure the viewer is sent", () => {
    expect(isSent(matrixOf(), acquire)).toBe(true);
    expect(isSent(matrixOf({ tier: COSTING_TIER.PRICE }), acquire)).toBe(false);
    expect(isSent(matrixOf({ tier: COSTING_TIER.PRICE }), { table: PRICE, rowId: "l1", column: "abc_unit" })).toBe(true);
    expect(isSent(matrixOf({ tier: COSTING_TIER.PARTICIPANT }), { table: MATRIX, rowId: "m1", column: "offer_total" })).toBe(false);
  });

  it("knows the owner, also while a Go locks the sheet", () => {
    expect(mayChange(matrixOf(), acquire)).toBe(true);
    expect(mayChange(matrixOf(), { table: PART, rowId: "p1", column: "final_acquire_unit" })).toBe(false);
    expect(mayChange(matrixOf(), { table: PRICE, rowId: "l1", column: "abc_unit" })).toBe(false);
    expect(mayChange(matrixOf({ bands: [], allBands: [COSTING_BAND.PURCHASING] }), acquire)).toBe(true);
  });

  it("is over on a Go and a No-go, not on a Revise", () => {
    expect([BID_VERDICT.GO, BID_VERDICT.NO_GO, BID_VERDICT.REVISE].map((verdict) => isDecided(matrixOf({ bidDecision: { verdict } })))).toEqual([true, true, false]);
    expect(isDecided(matrixOf())).toBe(false);
  });
});

describe("the figure as it stands", () => {
  it("reads each kind of box", () => {
    const matrix = matrixOf({ abc: { mode: ABC_MODE.TOTAL_ONLY, total: 1700 } });
    expect(figureAmount(matrix, acquire)).toBe(100);
    expect(figureAmount(matrix, { table: ROW, rowId: "r1", column: "acquire_unit" })).toBe(30);
    expect(figureAmount(matrix, { table: PRICE, rowId: "l1", column: "final_offer_unit" })).toBe(800);
    expect(figureAmount(matrix, { table: MONEY, rowId: "m1", column: "marketing" })).toBe(5);
    expect(figureAmount(matrix, { table: MATRIX, rowId: "m1", column: "abc_total" })).toBe(1700);
    expect(figureAmount(matrix, { table: MATRIX, rowId: "m1", column: "offer_total" })).toBeNull();
    expect(figureAmount(matrix, { table: PART, rowId: "gone", column: "acquire_unit" })).toBeNull();
  });

  it("an Other costs row typed as a percent reads the worked amount, and its Final cost comes first", () => {
    expect(figureAmount(matrixOf({ costRows: [{ id: "r1", quantity: 3, acquire_unit: 33.333333, abc_pct: 5, abcAmount: 100 }] }), { table: ROW, rowId: "r1", column: "acquire_unit" })).toBe(100);
    expect(costRowFigure({ id: "r1", acquire_unit: 10, final_acquire_unit: 12 }).column).toBe("final_acquire_unit");
    expect(costRowFigure({ id: "r1", acquire_unit: 10 }).column).toBe("acquire_unit");
  });

  it("says when it moved since the suggestion, but not for a centavo of rounding on a row", () => {
    expect(movedSince(matrixOf(), suggestion(1, PART, "p1", "acquire_unit", 90, { was: 100 }))).toBe(false);
    expect(movedSince(matrixOf(), suggestion(1, PART, "p1", "acquire_unit", 90, { was: 110 }))).toBe(true);
    expect(movedSince(matrixOf(), suggestion(1, PART, "p1", "acquire_unit", 90, { was: null }))).toBe(true);
    expect(movedSince(matrixOf(), suggestion(1, ROW, "r1", "acquire_unit", 25, { was: 29.98 }))).toBe(false);
  });
});

describe("the suggestions on a box", () => {
  it("lists that figure's, newest first", () => {
    const matrix = matrixOf({
      suggestions: [suggestion(1, PART, "p1", "acquire_unit", 90), suggestion(3, PART, "p1", "acquire_unit", 95), suggestion(2, PART, "p1", "final_acquire_unit", 140), suggestion(4, PART, "p2", "acquire_unit", 45)],
    });
    expect(suggestionsFor(matrix, acquire).map((s) => s.id)).toEqual([3, 1]);
  });

  it("an Other costs row has one box, whichever column was suggested", () => {
    const matrix = matrixOf({ suggestions: [suggestion(1, ROW, "r1", "acquire_unit", 25), suggestion(2, ROW, "r1", "final_acquire_unit", 26)] });
    expect(suggestionsFor(matrix, costRowFigure(matrix.costRows[0])).map((s) => s.id)).toEqual([2, 1]);
  });

  it("counts them on the step that shows the figure, and the ones the viewer may answer", () => {
    const matrix = matrixOf({
      suggestions: [
        suggestion(1, PART, "p1", "acquire_unit", 90),
        suggestion(2, PART, "p2", "acquire_unit", 45),
        suggestion(3, PART, "p1", "final_acquire_unit", 140),
        suggestion(4, ROW, "r1", "acquire_unit", 25),
        suggestion(5, PRICE, "l1", "abc_unit", 850),
        // The ABC is typed by line, so a total's suggestion has no box to show it.
        suggestion(6, MATRIX, "m1", "abc_total", 1700),
      ],
    });
    expect(Object.fromEntries(suggestionsByStep(matrix))).toEqual({
      costs: { count: 2, mine: 2 },
      finalAcquire: { count: 1, mine: 0 },
      otherCosts: { count: 1, mine: 1 },
      offers: { count: 1, mine: 0 },
    });
    expect(suggestionsByStep(matrixOf({ suggestions: undefined })).size).toBe(0);
  });
});

describe("what the total would become", () => {
  it("works each figure's own total", () => {
    const matrix = matrixOf();
    expect(totalPreview(matrix, acquire, 90)).toEqual({ label: "Acquire total", now: 250, then: 230 });
    expect(totalPreview(matrix, { ...acquire, column: "final_acquire_unit" }, 140)).toEqual({ label: "Final Acquire total", now: 360, then: 340 });
    expect(totalPreview(matrix, { table: ROW, rowId: "r1", column: "acquire_unit" }, 28)).toEqual({ label: "Other costs total", now: 35, then: 33 });
    expect(totalPreview(matrix, { table: MONEY, rowId: "m1", column: "marketing" }, 7)).toEqual({ label: "Other costs total", now: 35, then: 37 });
    expect(totalPreview(matrix, { table: PRICE, rowId: "l1", column: "final_offer_unit" }, 790)).toEqual({ label: "Final Offer total", now: 1600, then: 1580 });
  });

  it("works a typed total, and one that is blank now", () => {
    const matrix = matrixOf({ abc: { mode: ABC_MODE.TOTAL_ONLY, total: null } });
    expect(totalPreview(matrix, { table: MATRIX, rowId: "m1", column: "abc_total" }, 1700)).toEqual({ label: "ABC total", now: null, then: 1700 });
  });

  it("is left out while another cost is still blank", () => {
    const matrix = matrixOf({ tenderLines: [{ id: "l1", quantity: 1, components: [part("p1", 2, 100), part("p2", 1, null)] }] });
    expect(totalPreview(matrix, acquire, 90)).toBeNull();
  });

  it("replaces a row's percent, quantity and typed-over cost, the way Use it writes it", () => {
    const matrix = matrixOf({ costRows: [{ id: "r1", quantity: 4, acquire_unit: 25, final_acquire_unit: 30, abc_pct: 5, abcAmount: 100 }] });
    expect(totalPreview(matrix, { table: ROW, rowId: "r1", column: "final_acquire_unit" }, 80)).toEqual({ label: "Other costs total", now: 125, then: 85 });
  });
});
