import { describe, expect, it } from "vitest";

import { daysWaiting, describeRepairEvent, forLabel } from "./repairs";

describe("days waiting", () => {
  it("counts Manila days to today while open, and to the closing day after", () => {
    // 17:00 UTC on Mar 1 is already Mar 2 in Manila.
    const since = "2027-03-01T17:00:00Z";
    expect(daysWaiting({ state: "open", since }, "2027-03-05")).toBe(3);
    expect(daysWaiting({ state: "fixed", since, closedAt: "2027-03-03T02:00:00Z" }, "2027-03-09")).toBe(1);
    expect(daysWaiting({}, "2027-03-05")).toBe(0);
  });
});

describe("history words", () => {
  it("says who has it and the next step, old to new", () => {
    const words = describeRepairEvent({
      kind: "next_set",
      detail: { holder_from: null, holder_to: "Ana Cruz", next_step_from: "Test it", next_step_to: "Test it", next_date_from: null, next_date_to: "2027-03-01" },
    });
    expect(words).toBe("With: none → Ana Cruz · Day: none → 2027-03-01");
  });

  it("says how it was closed", () => {
    expect(describeRepairEvent({ kind: "closed", detail: { state: "returned", note: "Sent back" } })).toBe("Closed as Returned to supplier: Sent back");
  });

  it("names an item with no SOR as held for stock", () => {
    expect(forLabel({})).toBe("For stock");
  });
});
