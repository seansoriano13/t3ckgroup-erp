import { describe, expect, it } from "vitest";
import { deliverySummary, inLastTwelveMonths, paperLine, problemsSummary, promisedTook } from "./supplierPage";

describe("promisedTook", () => {
  it("says both, and names a missing side", () => {
    expect(promisedTook({ promised_days: 20, took_days: 30 })).toBe("Promised 20 days, took 30");
    expect(promisedTook({ promised_days: 1, took_days: null, done: false })).toBe("Promised 1 day, not delivered yet");
    expect(promisedTook({ promised_days: null, took_days: 5 })).toBe("No promise, took 5 days");
    expect(promisedTook({ promised_days: null, took_days: null, done: true })).toBe("Delivery days not known");
  });
});

describe("deliverySummary", () => {
  it("compares only orders that have both numbers", () => {
    expect(deliverySummary({ timed: 3, compared: 2, avg_took: 18, avg_promised: 20, avg_took_compared: 30 })).toBe("Promised 20 days, took 30 on average");
    expect(deliverySummary({ timed: 1, compared: 0, avg_took: 1 })).toBe("Took 1 day on average");
    expect(deliverySummary({ timed: 0 })).toBe("Days not known yet");
    expect(deliverySummary(null)).toBeNull();
  });
});

describe("problemsSummary and paperLine", () => {
  it("reads as plain words", () => {
    expect(problemsSummary({ late: 2, needs_attention: 1, short: 0 })).toBe("2 late, 1 needs attention");
    expect(problemsSummary({ late: 0, needs_attention: 0, short: 0 })).toBe("None");
    expect(paperLine({ required: true, on_file: false })).toBe("Missing");
    expect(paperLine({ on_file: true, expires_on: "2027-03-01", result: "pass" })).toBe("On file · expires Mar 1, 2027 · Pass");
  });
});

describe("inLastTwelveMonths", () => {
  it("counts from the same Manila day a year before", () => {
    // Already Mar 1 in Manila.
    const now = new Date("2027-02-28T17:00:00Z");
    expect(inLastTwelveMonths("2026-03-01", now)).toBe(true);
    expect(inLastTwelveMonths("2026-02-28", now)).toBe(false);
    expect(inLastTwelveMonths("2027-02-28", new Date("2028-02-29T04:00:00Z"))).toBe(true);
    expect(inLastTwelveMonths(null, now)).toBe(false);
  });
});
