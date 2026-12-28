import { describe, expect, it } from "vitest";
import { computeCommission } from "../../../utils/commissionComputation";
import { computationSplit, figureOf, poolSplit } from "./poolSplit";

const allParts = (split) => split.departments.flatMap((d) => d.parts);
const totals = [{ name: "Sales", isSales: true, allocationPercent: 50, amount: 500 }, { name: "Operations", allocationPercent: 50, amount: 500 }];
const setUp = [{ key: "operations", name: "Operations", positions: [{ id: "p1", name: "Warehouse Personnel", percent: 60 }, { id: "p2", name: "Department Reserve Fund", percent: 40 }] }];
const one = { id: "a", name: "Agent One" };
const ledger = [
  { salesRoleShares: [{ role: "deal_owner", employee: one, amount: 100 }, { role: "sales_director", employee: { id: "b", name: "Agent Two" }, amount: 50 }] },
  { salesRoleShares: [{ role: "deal_owner", employee: { id: "c", name: "Agent Three" }, amount: 180 }] },
  { salesRoleShares: [{ role: "deal_owner", employee: one, amount: 120 }] },
];

it("splits a Commission Computation to the centavo, with what no position covers as a part of its own", () => {
  const split = computationSplit(
    computeCommission({
      contractValue: 1000000, vatPercent: 12, withholdingPercent: 8, poolPercent: 1,
      departments: [
        { key: "sales", name: "Sales", percent: 50, parts: [{ key: "deal_owner", label: "Deal Owner", percent: 100, names: ["Agent One"] }] },
        { key: "operations", name: "Operations", percent: 50, parts: [{ key: "p1", label: "Operations Manager", percent: 40, names: [] }] },
      ],
    }),
  );
  expect(allParts(split).reduce((sum, p) => sum + Math.round(p.amount * 100), 0)).toBe(821429);
  expect(allParts(split).at(-1)).toMatchObject({ label: "No position set yet", percent: 60, rest: true });
});

describe("the Commission Pool", () => {
  it("adds Sales up role by role and person by person, and gives each Position its percentage", () => {
    const split = poolSplit({ totals, total: 1000, ledger, setUp, fullView: true });
    expect(allParts(split).map((p) => [p.label, Math.round(p.amount * 100) / 100, p.fund ?? false])).toEqual([
      ["Deal Owner", 400, false], ["Sales Director", 50, false], ["Not named yet", 50, false], ["Warehouse Personnel", 300, false], ["Department Reserve Fund", 200, true],
    ]);
    expect(allParts(split)[0].people).toEqual([{ name: "Agent One", amount: 220 }, { name: "Agent Three", amount: 180 }]);
  });

  it("holds no amount and no person for a viewer who sees percentages only", () => {
    const split = poolSplit({ totals: totals.map((t) => ({ ...t, amount: undefined })), total: undefined, ledger, setUp, fullView: false });
    expect(split.amount).toBeNull();
    expect([...split.departments, ...allParts(split)].every((x) => x.amount === null)).toBe(true);
    expect(allParts(split).every((p) => p.people.length === 0)).toBe(true);
    expect(allParts(split).map(figureOf)).toEqual(["50%", "30%", "20%"]);
  });

  it("keeps a viewer's own department total, and none of its parts, without the full view", () => {
    const split = poolSplit({ totals: [{ ...totals[0], amount: undefined }, totals[1]], ledger: [], setUp, fullView: false });
    expect(split.departments.map((d) => d.amount)).toEqual([null, 500]);
    expect(allParts(split).every((p) => p.amount === null)).toBe(true);
  });
});
