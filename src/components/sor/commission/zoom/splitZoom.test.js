import { describe, expect, it } from "vitest";
import { pesosIn } from "@/test/stubs/sorCommissionView";
import { computeCommission } from "../../../../utils/commissionComputation";
import { computationSplit, poolSplit } from "../poolSplit";
import { computationZoom, poolZoom, splitStart } from "./splitZoom";
import { levelSentence, levelsInWords, personSentence, zoomLevels } from "./zoomModel";

const names = (level) => level.pieces.map((p) => p.names[0]);
const piece = (model, name) => model.departments.flatMap((d) => d.pieces).find((p) => p.name === name);
const words = (model) => JSON.stringify(model.departments.flatMap((d) => d.pieces).map((p) => [levelsInWords(zoomLevels(model, p.id)), personSentence(model, p.id), [0, 1, 2].map((step) => levelSentence(model, p.id, step))]));

describe("a Commission Computation", () => {
  const values = { contractValue: 1000000, vatPercent: 12, withholdingPercent: 8, poolPercent: 1, departments: [
    { key: "sales", name: "Sales", percent: 50, parts: [{ key: "deal_owner", label: "Deal Owner", percent: 80, names: ["Agent One"] }, { key: "supporting_salesperson", label: "Supporting Sales", percent: 20, names: ["Agent Two", "Agent Three"] }] },
    { key: "operations", name: "Operations", percent: 50, parts: [{ key: "p1", label: "Operations Manager", percent: 30, names: [] }, { key: "p2", label: "Department Reserve Fund", percent: 30, fund: true, names: [] }] },
  ] };
  const open = (over = {}) => {
    const typed = { ...values, ...over };
    const result = computeCommission(typed);
    const model = computationZoom(computationSplit(result), result, typed);
    return { model, result, start: splitStart(model) };
  };

  it("runs from the contract to each name, with the amounts of the steps under it", () => {
    const { model, result, start } = open();
    expect(start).toEqual({ id: piece(model, "Agent One").id, step: 1 });
    const levels = zoomLevels(model, piece(model, "Agent Two").id);
    expect(levels.map((l) => [l.title, l.amount])).toEqual([["The contract", "₱1,000,000.00"], ["The pool", "₱8,214.29"], ["Sales", "₱4,107.15"], ["Agent Two", "₱410.72"]]);
    expect(names(levels[0])).toEqual(["VAT 12%", "Withholding 8%", "The pool", "The company keeps the rest"]);
    expect(levels[0].pieces.slice(0, 2).map((p) => p.figures[0])).toEqual(["₱107,142.86", "₱71,428.57"]);
    expect([result.vat, result.withholding]).toEqual([107142.86, 71428.57]);
    expect(levels[2].pieces.map((p) => [p.names[0], p.figures[0], p.figures[1]])).toEqual([["Agent One", "₱3,285.72", "80%"], ["Agent Two", "₱410.72", "10%"], ["Agent Three", "₱410.71", "10%"]]);
    expect(names(levels[3])).toEqual(["To be paid"]);
    expect(names(zoomLevels(open({ released: true }).model, start.id)[3])).toEqual(["Paid"]);
  });

  it("says who gets what, and what has no name or position", () => {
    const { model } = open();
    const say = (name) => personSentence(model, piece(model, name).id).join(" ");
    expect(say("Agent One")).toBe("Agent One gets ₱3,285.72. Deal Owner, 40% of the pool.");
    expect(say("Agent Two")).toBe("Agent Two gets ₱410.72. Supporting Sales. 2 people share its 10% of the pool evenly.");
    expect(say("Operations Manager")).toBe("₱1,232.14 is for the Operations Manager. No name yet. It is 15% of the pool.");
    expect(say("Department Reserve Fund")).toBe("The fund keeps ₱1,232.14. A department's reserve fund is never paid to a person.");
    expect(say("No position set yet")).toBe("₱1,642.86 has no position yet. 20% of the pool is left in Operations.");
    expect(names(zoomLevels(model, piece(model, "Operations Manager").id)[2])).toEqual(["Operations Manager: no name yet", "Department Reserve Fund", "No position set yet"]);
  });

  it("keeps the same place in the figure while a name is typed", () => {
    const typed = structuredClone(values.departments);
    typed[1].parts[0].names = ["Agent Four"];
    expect(piece(open({ departments: typed }).model, "Agent Four").id).toBe(piece(open().model, "Operations Manager").id);
  });

  it("asks for the contract value and shows percentages until there is one", () => {
    const { model, start } = open({ contractValue: 0 });
    expect(pesosIn(words(model))).toEqual([]);
    expect(personSentence(model, start.id)).toEqual(["Agent One gets 80% of Sales.", "Type a contract value to see who gets what."]);
    expect(zoomLevels(model, start.id).map((l) => l.amount)).toEqual(Array(4).fill("No value yet"));
  });
});

describe("the Commission Pool", () => {
  const rates = { vat: 12, withholding: 8, pool: 1 };
  const deal = (contractValue, vatPercent, shares) => {
    const revenue = (contractValue / (1 + vatPercent / 100)) * 0.92;
    return { contractValue, commissionableRevenue: revenue, rates: { vatPercent, withholdingPercent: 8, poolPercent: 1 }, salesRoleShares: shares.map(([name, amount]) => ({ role: "deal_owner", employee: { id: name, name }, amount })) };
  };
  const setUp = [{ key: "operations", name: "Operations", positions: [{ id: "p1", name: "Warehouse Personnel", percent: 100 }] }];
  const open = ({ ledger, fullView = true, amounts = [40, 40] }) => {
    const totals = [{ name: "Sales", isSales: true, allocationPercent: 50, amount: amounts[0] }, { name: "Operations", allocationPercent: 50, amount: amounts[1] }];
    const split = poolSplit({ totals, total: fullView ? 80 : undefined, ledger, setUp, fullView });
    const model = poolZoom(split, { ledger, rates });
    return { model, start: splitStart(model) };
  };

  it("adds up every SOR, and opens a Sales role into who has it", () => {
    const { model, start } = open({ ledger: [deal(5600, 12, [["Agent One", 25]]), deal(5600, 12, [["Agent Two", 15]])] });
    const levels = zoomLevels(model, start.id);
    expect(levels.map((l) => [l.title, l.amount])).toEqual([["The contracts", "₱11,200.00"], ["The pool", "₱80.00"], ["Sales", "₱40.00"], ["Deal Owner", "₱40.00"]]);
    expect(levels[0].rule).toBe("What the clients pay on 2 SORs");
    expect(levels[0].pieces.map((p) => [p.names[0], p.figures[0]])).toEqual([["VAT 12%", "₱1,200.00"], ["Withholding 8%", "₱800.00"], ["The pool", "₱80.00"], ["The company keeps the rest", "₱9,120.00"]]);
    expect(levels[3].pieces.map((p) => [p.names[0], p.figures[0]])).toEqual([["Agent One", "₱25.00"], ["Agent Two", "₱15.00"]]);
    expect(personSentence(model, start.id)).toEqual(["Deal Owner gets ₱40.00.", "50% of the pool. An estimate. 2 people share it over 2 SORs."]);
    expect(names(zoomLevels(model, piece(model, "Warehouse Personnel").id)[3])).toEqual(["To whoever holds it"]);
  });

  it("names no percentage for a tax whose rate changed between SORs, and still adds up", () => {
    const { model, start } = open({ ledger: [deal(5600, 12, []), deal(5500, 10, [["Agent One", 40]])] });
    const [contract] = zoomLevels(model, start.id);
    expect(names(contract).slice(0, 2)).toEqual(["VAT", "Withholding 8%"]);
    expect(contract.pieces.at(-1).to).toBeCloseTo(1);
  });

  it("puts the people beyond the first seven together", () => {
    const { model, start } = open({ ledger: [deal(11200, 12, Array.from({ length: 10 }, (_, i) => [`Agent ${i}`, 4]))] });
    expect(names(zoomLevels(model, start.id)[3]).at(-1)).toBe("3 others");
  });

  it("shows a viewer without the full view percentages, their own department's total, and no person", () => {
    const ledger = [{ rates: { vatPercent: 12, withholdingPercent: 8, poolPercent: 1 }, salesRoleShares: [{ role: "deal_owner", employee: { id: "a", name: "Agent One" }, amount: 7 }] }];
    const { model, start } = open({ ledger, fullView: false, amounts: [undefined, 40] });
    expect(start.id).toBe(piece(model, "Warehouse Personnel").id);
    expect([...new Set(pesosIn(words(model)))]).toEqual(["₱40.00"]);
    expect(words(model)).not.toContain("Agent One");
    expect(zoomLevels(model, start.id).map((l) => l.amount)).toEqual(["Amount hidden", "Amount hidden", "₱40.00", "Amount hidden"]);
    expect(names(zoomLevels(model, start.id)[3])).toEqual(["Amount hidden"]);
    expect(zoomLevels(model, start.id)[0].rule).toBe("What the clients pay");
  });

  it("has only percentages before any SOR counts", () => {
    const split = poolSplit({ totals: [{ name: "Sales", isSales: true, allocationPercent: 100, amount: 0 }], total: 0, ledger: [], setUp: [], fullView: true });
    const model = poolZoom(split, { ledger: [], rates });
    expect(pesosIn(words(model))).toEqual([]);
    expect(zoomLevels(model, splitStart(model).id)[0].amount).toBe("No value yet");
  });
});
