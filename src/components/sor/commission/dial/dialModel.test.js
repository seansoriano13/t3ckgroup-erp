import { describe, expect, it } from "vitest";
import { computeCommission } from "../../../../utils/commissionComputation";
import { allParts, computationDial, dialSentence, figureOf, poolDial, shortNames } from "./dialModel";

const say = (...args) => dialSentence(...args).join("");
const rates = { contractValue: 1000000, vatPercent: 12, withholdingPercent: 8, poolPercent: 1 };
const DEPARTMENTS = [
  { key: "sales", name: "Sales", percent: 50, parts: [{ key: "deal_owner", label: "Deal Owner", percent: 80, names: ["Agent One"] }, { key: "supporting_salesperson", label: "Supporting Sales", percent: 20, names: ["Agent Two", "Agent Three"] }] },
  { key: "operations", name: "Operations", percent: 50, parts: [{ key: "p1", label: "Operations Manager", percent: 40, names: [] }] },
];

describe("a Commission Computation as a dial", () => {
  const dial = computationDial(computeCommission({ ...rates, departments: DEPARTMENTS }));

  it("adds up to the pool, with what no position covers as a part of its own", () => {
    const cents = allParts(dial).reduce((sum, p) => sum + Math.round(p.amount * 100), 0);
    expect(cents).toBe(821429);
    expect(allParts(dial).at(-1)).toMatchObject({ label: "No position set yet", percent: 60, rest: true });
  });

  it("says in one sentence who gets what", () => {
    expect(say(dial, null, null)).toBe("Sales gets half: ₱4,107.15 of ₱8,214.29.");
    expect(say(dial, null, "operations")).toBe("Operations gets ₱4,107.14, which is 50% of the pool.");
    expect(say(dial, { type: "part", id: "sales/deal_owner" }, null)).toBe("Agent One gets ₱3,285.72 as Deal Owner, which is 40% of the pool.");
    expect(say(dial, { type: "part", id: "sales/supporting_salesperson" }, null)).toBe("Supporting Sales gets ₱821.43, which is 10% of the pool. 2 people share it.");
    expect(say(dial, { type: "part", id: "operations/rest" }, null)).toContain("Operations: no position set yet for ");
  });
});

describe("the Commission Pool as a dial", () => {
  const totals = [{ name: "Sales", isSales: true, allocationPercent: 50, amount: 500 }, { name: "Operations", allocationPercent: 50, amount: 500 }];
  const setUp = [{ key: "operations", name: "Operations", positions: [{ id: "p1", name: "Warehouse Personnel", percent: 60 }, { id: "p2", name: "Department Reserve Fund", percent: 40 }] }];
  const ledger = [{ salesRoleShares: [{ role: "deal_owner", amount: 300 }, { role: "sales_director", amount: 50 }] }, { salesRoleShares: [{ role: "deal_owner", amount: 100 }] }];

  it("adds Sales up role by role, and gives each Position its percentage", () => {
    const dial = poolDial({ totals, total: 1000, ledger, setUp, fullView: true });
    expect(allParts(dial).map((p) => [p.label, Math.round(p.amount * 100) / 100, p.fund ?? false])).toEqual([
      ["Deal Owner", 400, false],
      ["Sales Director", 50, false],
      ["Not named yet", 50, false],
      ["Warehouse Personnel", 300, false],
      ["Department Reserve Fund", 200, true],
    ]);
  });

  it("holds no amount at all for a viewer who sees percentages only", () => {
    const dial = poolDial({ totals: totals.map((t) => ({ ...t, amount: undefined })), total: undefined, ledger, setUp, fullView: false });
    expect(dial.amount).toBeNull();
    expect([...dial.departments, ...allParts(dial)].every((x) => x.amount === null)).toBe(true);
    expect(allParts(dial).map(figureOf)).toEqual(["50%", "30%", "20%"]);
    expect(say(dial, null, null)).toBe("Sales gets half of the pool.");
    expect(say(dial, { type: "part", id: "operations/p1" }, null)).toBe("Warehouse Personnel gets 30% of the pool.");
  });
});

it("keeps a viewer's own department total, and none of its parts, without the full view", () => {
  const totals = [{ name: "Sales", isSales: true, allocationPercent: 50 }, { name: "Operations", allocationPercent: 50, amount: 500 }];
  const setUp = [{ key: "operations", name: "Operations", positions: [{ id: "p1", name: "Warehouse Personnel", percent: 60 }] }];
  const dial = poolDial({ totals, ledger: [], setUp, fullView: false });
  expect(dial.departments.map((d) => d.amount)).toEqual([null, 500]);
  expect(allParts(dial).every((p) => p.amount === null)).toBe(true);
  expect(say(dial, null, "operations")).toBe("Operations gets ₱500.00 of the pool.");
});

it("shortens a name for the ring, longest first", () => {
  expect(shortNames("Supporting Sales")).toEqual(["Supporting Sales", "Supporting", "SS"]);
  expect(shortNames("Finance & Accounting")).toEqual(["Finance & Accounting", "Finance", "F&A"]);
  expect(shortNames("Sales")).toEqual(["Sales"]);
});
