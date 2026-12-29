import { describe, expect, it } from "vitest";
import { blankDraft, draftOf, duplicateOf, fillFromSor, isSameDraft, parseAmount, saveProblems, valuesOf, withProjectType } from "./computationDraft";

const splits = {
  SSP: [{ shareRole: "deal_owner", percent: 80 }, { shareRole: "sales_director", percent: 20 }],
  CP: [{ shareRole: "deal_owner", percent: 60 }, { shareRole: "supporting_salesperson", percent: 20 }, { shareRole: "sales_director", percent: 20 }],
};
const base = {
  projectType: "CP",
  rates: { vat: 12, withholding: 8, pool: 1 },
  splits,
  departments: [
    { key: "sales", name: "Sales", percent: 50, positions: [] },
    {
      key: "human_resources",
      name: "Human Resources",
      percent: 50,
      positions: [
        { id: "p1", name: "HR Manager", percent: 60 },
        { id: "p2", name: "Recruiter", percent: 30 },
        { id: "p3", name: "Department Reserve Fund", percent: 10 },
      ],
    },
  ],
  holders: [
    { positionId: "p1", name: "Demo HR", percent: null },
    { positionId: "p1", name: "Demo Former", percent: null, removed: true },
    { positionId: "p1", name: "Demo Past", percent: null, endsOn: "2020-01-01" },
    { positionId: "p1", name: "Demo Upcoming", percent: null, startsOn: "2999-01-01" },
    { positionId: "p2", name: "Uneven One", percent: 70 },
    { positionId: "p2", name: "Uneven Two", percent: 30 },
  ],
};
const names = (draft, department, part) => draft.departments[department].parts[part].names;

describe("a new computation", () => {
  it("starts from the company's rates, shares and today's Position Holders", () => {
    const draft = blankDraft(base);
    expect(draft).toMatchObject({ contractValue: "", vatPercent: "12", withholdingPercent: "8", poolPercent: "1", projectType: "CP" });
    expect(draft.departments[0].parts.map((p) => [p.key, p.percent])).toEqual([["deal_owner", 60], ["supporting_salesperson", 20], ["sales_director", 20]]);
    expect(names(draft, 1, 0)).toEqual(["Demo HR"]);
    // Holders with their own percentages can't be shared evenly, so they are left to type.
    expect(names(draft, 1, 1)).toEqual([]);
    expect(draft.departments[1].parts[2].fund).toBe(true);
  });

  it("keeps the names of the roles that stay when the Project Type changes", () => {
    const draft = blankDraft(base);
    draft.departments[0].parts[0].names = ["Agent One"];
    const single = withProjectType(draft, "SSP", splits);
    expect(single.departments[0].parts.map((p) => [p.key, p.percent, p.names])).toEqual([["deal_owner", 80, ["Agent One"]], ["sales_director", 20, []]]);
    expect(single.departments[1]).toBe(draft.departments[1]);
  });

  it("fills from an SOR, with that SOR's own rates and people", () => {
    const draft = fillFromSor(
      blankDraft(base),
      {
        clientName: "Sample Company",
        projectTitle: "Pump",
        projectType: "SSP",
        contractValue: 1250000.5,
        rates: { vatPercent: 12, withholdingPercent: 5, poolPercent: 2 },
        salesRoleShares: [{ role: "deal_owner", employee: { name: "Agent One" } }, { role: "sales_director", employee: null }],
      },
      splits,
    );
    expect(draft).toMatchObject({ clientName: "Sample Company", projectType: "SSP", contractValue: "1,250,000.5", withholdingPercent: "5", poolPercent: "2" });
    expect(names(draft, 0, 0)).toEqual(["Agent One"]);
    expect(names(draft, 0, 1)).toEqual([]);
  });
});

it("reads an amount however it is typed", () => {
  expect(["1,000,000.50", "₱1 000", "", "abc", "1.2.3"].map(parseAmount)).toEqual([1000000.5, 1000, 0, 0, 0]);
});

it("knows what changed, and not what only looks different", () => {
  const draft = blankDraft(base);
  expect(isSameDraft(draft, { ...draft, vatPercent: "12.0" })).toBe(true);
  expect(isSameDraft(draft, { ...draft, note: "x" })).toBe(false);
  expect(isSameDraft(draftOf({ ...valuesOf(draft), contractValue: 5 }), { ...draft, contractValue: "5" })).toBe(true);
});

it("copies one without its dates", () => {
  expect(duplicateOf({ clientName: "A", collectedOn: "2026-01-01", releasedOn: "2026-02-01", opportunityId: "d1" }, "c1")).toEqual({ clientName: "A", collectedOn: "", releasedOn: "", opportunityId: "d1", copyOf: "c1" });
});

it("says what is missing before it can be saved", () => {
  const values = valuesOf({ ...blankDraft(base), contractValue: "5", clientName: "A" });
  expect(saveProblems(values)).toEqual({});
  expect(saveProblems({ ...values, contractValue: 0 }).contractValue).toMatch(/contract value/);
  expect(saveProblems({ ...values, clientName: " " }).clientName).toMatch(/client/);
  expect(saveProblems({ ...values, poolPercent: 101 }).rates).toMatch(/0 to 100/);
});
