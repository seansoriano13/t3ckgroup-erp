import { describe, it, expect } from "vitest";
import { guessKey, guessMarks, hasEvidence, looksRound } from "./guessMark";

describe("looksRound", () => {
  it("is whole pesos with only zeros after the first two digits", () => {
    for (const amount of [100, 500, 4500, 5000, "12000.00", 1_200_000]) expect(looksRound(amount), String(amount)).toBe(true);
  });
  it("is not a figure with a third digit, centavos, two digits or nothing", () => {
    for (const amount of [4873, 4550, 101, 4500.5, "4500.01", 45, 7, 0, -500, "", null, undefined, "abc"]) {
      expect(looksRound(amount), String(amount)).toBe(false);
    }
  });
});

const part = (extra = {}) => ({ id: "p1", acquire_unit: 5000, ...extra });
const matrixWith = (extra = {}, parts = [part()]) => ({ matrixId: "m1", bands: ["purchasing"], tenderLines: [{ components: parts }], costRows: [], ...extra });
const acquireKey = guessKey("costing_component_costs", "p1", "acquire_unit");

describe("guessMarks", () => {
  it("marks a round Acquire with nothing behind it, and says who may answer it", () => {
    const mark = guessMarks(matrixWith()).get(acquireKey);
    expect(mark).toMatchObject({ amount: 5000, step: "costs", canConfirm: true });
    expect(guessMarks(matrixWith({ bands: ["sales"] })).get(acquireKey).canConfirm).toBe(false);
  });

  it("never marks a cost with an Offer, a quotation or a P0 behind it", () => {
    const behind = [
      { acquire_from_offer_id: "q1" },
      { canvass: { winner: { id: "o1" } } },
      { documents: [{ offer_id: "o1", url: "x" }] },
      { p0_unit_price: 4873 },
      { p0_quoted_unit_price: 80 },
    ];
    for (const extra of behind) {
      expect(hasEvidence(part(extra))).toBe(true);
      expect(guessMarks(matrixWith({}, [part({ ...extra, final_acquire_unit: 6000, final_acquire_typed: true })])).size).toBe(0);
    }
  });

  it("leaves an Acquire Odoo filled and a Final Acquire the rule made", () => {
    expect(guessMarks(matrixWith({}, [part({ acquire_source: "odoo", final_acquire_unit: 6000 })])).size).toBe(0);
    expect(guessMarks(matrixWith({}, [part({ acquire_unit: 4873, final_acquire_unit: 6000, final_acquire_typed: true })])).size).toBe(1);
  });

  it("drops a figure somebody said is right", () => {
    const ok = { table_name: "costing_component_costs", row_id: "p1", column_name: "acquire_unit" };
    expect(guessMarks(matrixWith({ guessOks: [ok] })).size).toBe(0);
  });

  it("judges an Other costs row by its amount, and Marketing", () => {
    const rows = [
      { id: "r1", quantity: 4, acquire_unit: 250 },
      { id: "r2", quantity: 1, acquire_unit: 4873 },
      { id: "r3", quantity: 3, acquire_unit: 1666.666667, abcAmount: 5000, abc_pct: 5 },
    ];
    const marks = guessMarks(matrixWith({ costRows: rows, money: { marketing: 2000 }, bands: ["sales"] }, []));
    expect([...marks.values()].map((m) => [m.rowId, m.amount, m.canConfirm])).toEqual([
      ["r1", 1000, false],
      ["r3", 5000, true],
      ["m1", 2000, true],
    ]);
  });

  it("gives nothing for figures the viewer was not sent", () => {
    expect(guessMarks(matrixWith({}, [{ id: "p1" }])).size).toBe(0);
    expect(guessMarks(null).size).toBe(0);
  });
});
