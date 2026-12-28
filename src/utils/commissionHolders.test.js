import { describe, it, expect } from "vitest";
import { holderDays, holderState, holdersProblem, holdsOn } from "./commissionHolders";

const holder = (employeeId, startsOn = null, endsOn = null, percent = null) => ({ employeeId, startsOn, endsOn, percent });

describe("the days of a Position Holder", () => {
  it("count both the start and the end day", () => {
    const h = holder("a", "2026-02-10", "2026-02-20");
    expect(["2026-02-09", "2026-02-10", "2026-02-20", "2026-02-21"].map((day) => holdsOn(h, day))).toEqual([false, true, true, false]);
    expect(["2026-02-09", "2026-02-10", "2026-02-20", "2026-02-21"].map((day) => holderState(h, day))).toEqual(["upcoming", "current", "current", "past"]);
    expect(holdsOn(holder("a"), "1999-01-01")).toBe(true);
  });

  it("read in words, and as nothing when there are none", () => {
    expect(holderDays(holder("a"))).toBe("");
    expect(holderDays({ name: "An old history line" })).toBe("");
    expect(holderDays(holder("a", "2026-02-10"))).toBe("from Feb 10, 2026");
    expect(holderDays(holder("a", null, "2026-02-20"))).toBe("until Feb 20, 2026");
    expect(holderDays(holder("a", "2026-02-10", "2026-02-20"))).toBe("Feb 10, 2026 to Feb 20, 2026");
  });
});

describe("what stops holders from being saved", () => {
  it("is nothing for a handover, a gap, an overlap or an even split", () => {
    for (const holders of [
      [],
      [holder("a"), holder("b")],
      [holder("a", null, "2026-02-14"), holder("b", "2026-02-15")],
      [holder("a", null, "2026-02-14", 100), holder("b", "2026-03-01", null, 100)],
      [holder("a", null, "2026-02-14", 100), holder("a", "2026-02-15"), holder("b", "2026-02-15")],
      [holder("a", null, null, 33.333), holder("b", null, null, 33.333), holder("c", null, null, 33.334)],
    ]) {
      expect(holdersProblem(holders), JSON.stringify(holders)).toBeNull();
    }
  });

  it("is an end day before the start day, or the same person twice on one day", () => {
    expect(holdersProblem([holder("a", "2026-02-15", "2026-02-14")])).toBe("The end day can't be before the start day.");
    expect(holdersProblem([holder("a", null, "2026-02-15"), holder("a", "2026-02-15")])).toMatch(/twice on Feb 15, 2026/);
    expect(holdersProblem([holder("a", null, "2026-02-14"), holder("a", "2026-02-15")])).toBeNull();
  });

  it("is any day whose typed percentages do not add up to 100", () => {
    expect(holdersProblem([holder("a", null, null, 60), holder("b", null, null, 30)])).toBe("The percentages add up to 90%. They must add up to 100%.");
    expect(holdersProblem([holder("a", null, null, 60), holder("b", null, "2026-02-14", 40)])).toMatch(/on Feb 15, 2026 add up to 60%/);
    expect(holdersProblem([holder("a", null, "2026-02-15", 100), holder("b", "2026-02-15", null, 100)])).toMatch(/on Feb 15, 2026 add up to 200%/);
    expect(holdersProblem([holder("a", null, null, 100), holder("b")])).toBe("Give every holder a percentage, or none of them.");
    expect(holdersProblem([holder("a", null, null, 120), holder("b", null, null, -20)])).toBe("Each percentage must be from 0 to 100.");
  });
});
