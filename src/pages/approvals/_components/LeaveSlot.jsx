import { TimeOffDetail } from "./TimeOffDetail";

/**
 * The part of the review panel that is particular to Time off (#1523): what was asked for, with its days and times,
 * reason, files and balance. The steps, who answered and why come from the shared panel, so a head's no and its
 * reason show there beside HR's step.
 */
export function LeaveSlot({ item }) {
  return <TimeOffDetail item={item} />;
}
