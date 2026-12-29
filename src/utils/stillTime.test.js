import { describe, expect, it } from "vitest";
import { longestStep, stepSource, stillTimeKindNote, stillTimeSentence } from "./stillTime";

const step = (name, more = {}) => ({ step: name, done: false, orders: 8, usual: 10, slow: 14, typed: null, ...more });
const estimate = (more) => ({ verdict: "enough", days_left: 40, usual_total: 20, slow_total: 30, unknown_steps: 0, ...more });

describe("Is there still time? in words (#1990)", () => {
  it("says the days to spare or missing", () => {
    expect(stillTimeSentence(estimate())).toBe("10 days to spare, even if things are slow.");
    expect(stillTimeSentence(estimate({ verdict: "tight", days_left: 25 }))).toBe("5 days to spare at the usual pace, 5 days short if things are slow.");
    expect(stillTimeSentence(estimate({ verdict: "not_enough", days_left: 19 }))).toBe("1 day short at the usual pace.");
    expect(stillTimeSentence(estimate({ verdict: "not_enough", days_left: -2 }))).toBe("The delivery deadline has passed. 22 days short at the usual pace.");
  });

  it("never claims enough while a step has no number", () => {
    expect(stillTimeSentence(estimate({ verdict: "unknown", unknown_steps: 1 }))).toContain("can't say there is enough time");
    expect(stillTimeSentence(estimate({ verdict: "not_enough", days_left: 19, unknown_steps: 2 }))).toBe("At least 1 day short at the usual pace.");
  });

  it("says how many past orders a number comes from, and when there are not enough", () => {
    expect(stepSource(step("production"))).toBe("From 8 past orders.");
    expect(stepSource(step("award", { orders: 6 }))).toBe("From 6 past bids.");
    expect(stepSource(step("shipping", { orders: 4, usual: null, slow: null }))).toBe("Not enough past orders (4 so far, 5 needed).");
    expect(stepSource(step("customs", { orders: 1, usual: null, slow: null, typed: { days: 3 } }))).toBe("Typed for this bid. Only 1 past order.");
  });

  it("names the longest open step and the kind of past orders", () => {
    expect(longestStep([step("order", { usual: 3 }), step("production", { usual: 30 }), step("award", { done: true, usual: 90 })])).toBe("production");
    expect(stillTimeKindNote({ kind: "import", parts_unsaid: 1 })).toBe("Counted from past imported orders. 1 part doesn't say Local or Import yet.");
    expect(stillTimeKindNote({ kind: null, parts_unsaid: 0 })).toContain("No part says Local or Import yet");
  });
});
