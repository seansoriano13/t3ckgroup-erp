import { describe, expect, it } from "vitest";
import { companyDaysOff } from "./holidays";

describe("companyDaysOff", () => {
  it("keeps regular and special non-working holidays for the whole company", () => {
    const off = companyDaysOff([
      { holiday_date: "2027-01-01", name: "New Year's Day", kind: "REGULAR", region: null },
      { holiday_date: "2027-11-01", name: "All Saints Day", kind: "SPECIAL_NON_WORKING", region: null },
    ]);
    expect([...off.entries()]).toEqual([
      ["2027-01-01", "New Year's Day"],
      ["2027-11-01", "All Saints Day"],
    ]);
  });

  it("leaves out a special working day and a regional holiday", () => {
    const off = companyDaysOff([
      { holiday_date: "2027-02-25", name: "EDSA", kind: "SPECIAL_WORKING", region: null },
      { holiday_date: "2027-06-23", name: "Palawan Day", kind: "SPECIAL_NON_WORKING", region: "Palawan" },
    ]);
    expect(off.size).toBe(0);
  });

  it("copes with no list yet", () => {
    expect(companyDaysOff(undefined).size).toBe(0);
  });
});
