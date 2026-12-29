/**
 * The words of "Is there still time?" on the Bid Decision (#1990). The database works out every count, day
 * total and the verdict (`costing_still_time`); this only says them.
 */

export const STILL_TIME_STEP_LABEL = {
  award: "Award",
  order: "Order",
  production: "Production",
  shipping: "Shipping",
  customs: "Customs",
  delivery: "Delivery",
};

export const STILL_TIME_VERDICT = {
  enough: { label: "Enough time", theme: "green" },
  tight: { label: "Tight", theme: "amber" },
  not_enough: { label: "Not enough time", theme: "red" },
  unknown: { label: "Can't say yet", theme: "mauve" },
};

/** Fewer past orders than this and a step has no number (the database's rule). */
export const STILL_TIME_MIN_ORDERS = 5;

export const daysText = (n) => `${n} ${n === 1 ? "day" : "days"}`;

/** The days a step is counted as, or null when nothing says: nothing left when done, typed before past orders. */
export function stepDays(step) {
  if (step.done) return { usual: 0, slow: 0 };
  if (step.typed) return { usual: step.typed.days, slow: step.typed.days };
  return step.usual === null || step.usual === undefined ? null : { usual: step.usual, slow: step.slow };
}

/** Where a step's number comes from. The award step counts bids, not orders. */
export function stepSource(step) {
  if (step.done) return "Done: the client has given the award.";
  const many = step.step === "award" ? "past bids" : "past orders";
  const count = `${step.orders} ${step.orders === 1 ? many.slice(0, -1) : many}`;
  if (step.typed) return `Typed for this bid. ${step.orders >= STILL_TIME_MIN_ORDERS ? `Instead of ${count}.` : `Only ${count}.`}`;
  if (step.usual === null || step.usual === undefined) {
    return `Not enough ${many} (${step.orders} so far, ${STILL_TIME_MIN_ORDERS} needed).`;
  }
  return `From ${count}.`;
}

/** One sentence answering the question, with the days to spare or missing. */
export function stillTimeSentence(estimate) {
  const { verdict, days_left: left, usual_total: usual, slow_total: slow, unknown_steps: unknown } = estimate;
  if (!verdict) return "No delivery deadline yet. Add the Date of Delivery on the SOR to count back from it.";
  const passed = left < 0 ? "The delivery deadline has passed. " : "";
  const atLeast = unknown > 0 ? "At least " : "";
  if (verdict === "enough") return `${daysText(left - slow)} to spare, even if things are slow.`;
  if (verdict === "not_enough") return `${passed}${atLeast}${daysText(usual - left)} short at the usual pace.`;
  if (verdict === "tight") {
    return unknown > 0
      ? `${atLeast}${daysText(slow - left)} short if things are slow, before counting the steps with no number.`
      : `${daysText(left - usual)} to spare at the usual pace, ${daysText(slow - left)} short if things are slow.`;
  }
  return "Some steps have no number, so this can't say there is enough time. Type their days to finish the count.";
}

/** Which past orders are counted: local and imported products use different ones. */
export function stillTimeKindNote({ kind, parts_unsaid: unsaid }) {
  if (!kind) return "No part says Local or Import yet, so no past orders can be picked. Set it on the parts.";
  const note = kind === "import" ? "Counted from past imported orders." : "Counted from past local orders.";
  return unsaid > 0 ? `${note} ${unsaid} ${unsaid === 1 ? "part doesn't" : "parts don't"} say Local or Import yet.` : note;
}

/** The open step that takes the longest at the usual pace, or null. */
export function longestStep(steps) {
  let longest = null;
  for (const step of steps) {
    const days = step.done ? null : stepDays(step);
    if (days && days.usual > 0 && (!longest || days.usual > longest.days)) longest = { step: step.step, days: days.usual };
  }
  return longest?.step ?? null;
}
