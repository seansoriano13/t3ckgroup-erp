import { describe, expect, it } from "vitest";
import { computationNumber, computeCommission, sameProject, splitCentavos } from "./commissionComputation";

const RATES = { vatPercent: 12, withholdingPercent: 8, poolPercent: 1 };
const DEPARTMENTS = [
  {
    key: "sales",
    name: "Sales",
    percent: 50,
    parts: [
      { key: "deal_owner", label: "Deal Owner", percent: 60, names: ["Agent One"] },
      { key: "supporting_salesperson", label: "Supporting Sales", percent: 20, names: ["Agent Two", "Agent Three", "Agent Four"] },
      { key: "sales_director", label: "Sales Director", percent: 20, names: [] },
    ],
  },
  { key: "operations", name: "Operations", percent: 25, parts: [] },
  { key: "administration", name: "Administration", percent: 15, parts: [{ label: "Fund", percent: 10, fund: true }, { label: "Manager", percent: 90, names: [" "] }] },
  { key: "human_resources", name: "Human Resources", percent: 5, parts: [{ label: "Fund", percent: 10, fund: true }] },
  { key: "finance_accounting", name: "Finance", percent: 5, parts: [{ label: "A", percent: 33.333 }, { label: "B", percent: 33.333 }, { label: "C", percent: 33.334 }] },
];
const cents = (x) => Math.round(x * 100);
const sum = (list, of) => list.reduce((total, x) => total + cents(of(x)), 0);
const compute = (contractValue, over = {}) => computeCommission({ contractValue, ...RATES, departments: DEPARTMENTS, ...over });

describe("computeCommission", () => {
  it("walks a contract value down to the pool", () => {
    expect(compute(1000000)).toMatchObject({
      contract: 1000000,
      withoutVat: 892857.14,
      vat: 107142.86,
      withholding: 71428.57,
      commissionable: 821428.57,
      pool: 8214.29,
    });
  });

  it.each([1000000, 80000, 1234567.89, 99.99, 0.01, 333333.33, 220000000])("adds up to the centavo for %d", (value) => {
    const r = compute(value);
    expect(cents(r.vat) + cents(r.withholding) + cents(r.commissionable)).toBe(cents(r.contract));
    expect(sum(r.departments, (d) => d.amount) + cents(r.unassigned)).toBe(cents(r.pool));
    expect(cents(r.unassigned)).toBe(0);
    for (const d of r.departments) {
      expect(sum(d.parts, (p) => p.amount) + cents(d.unassigned)).toBe(cents(d.amount));
      for (const p of d.parts.filter((x) => x.people.length)) expect(sum(p.people, (x) => x.amount)).toBe(cents(p.amount));
    }
  });

  it("leaves what no position covers as unassigned", () => {
    const [, operations, administration, hr] = compute(1000000).departments;
    expect(operations.unassigned).toBe(operations.amount);
    expect(administration.unassigned).toBe(0);
    expect(cents(hr.unassigned)).toBe(cents(hr.amount) - cents(hr.parts[0].amount));
  });

  it("shares a part evenly between its names, and skips a blank one", () => {
    const r = compute(1000000);
    const support = r.departments[0].parts[1];
    expect(support.amount).toBe(821.43);
    expect(support.people.map((p) => p.amount)).toEqual([273.81, 273.81, 273.81]);
    expect(r.departments[2].parts[1].people).toEqual([]);
  });

  it("does not break on half-typed input", () => {
    const r = computeCommission({ contractValue: "", vatPercent: "", withholdingPercent: undefined, poolPercent: "abc", departments: DEPARTMENTS });
    expect(r.pool).toBe(0);
    expect(r.departments[0].parts[0].amount).toBe(0);
    expect(computeCommission({}).departments).toEqual([]);
  });
});

describe("splitCentavos", () => {
  it("gives the centavos left over to the parts that lost the most", () => {
    expect(splitCentavos(100, [33.333, 33.333, 33.334])).toEqual([33, 33, 34]);
    expect(splitCentavos(1, [50, 25, 15, 5, 5])).toEqual([1, 0, 0, 0, 0]);
    expect(splitCentavos(10, [])).toEqual([]);
  });
});

it("numbers a computation", () => {
  expect(computationNumber(7)).toBe("CC-0007");
  expect(computationNumber(12345)).toBe("CC-12345");
});

it("finds another computation of the same client and project", () => {
  const saved = [
    { id: "a", clientName: "Sample  Company", projectTitle: "Pump" },
    { id: "b", clientName: "sample company", projectTitle: "pump " },
    { id: "c", clientName: "Sample Company", projectTitle: "" },
  ];
  expect(sameProject(saved, { id: "a", clientName: "Sample Company", projectTitle: "PUMP" }).map((c) => c.id)).toEqual(["b"]);
  expect(sameProject(saved, { clientName: "Sample Company", projectTitle: " " })).toEqual([]);
});
