import { differenceInCalendarDays } from "date-fns";

import { manilaDate, manilaToday } from "@/lib/manilaDate";
import { REPAIR_STATE, REPAIR_STATE_LABELS } from "@/constants/repairs";

/** Whole Manila days the item has waited: to today while open, to the day it closed after. */
export function daysWaiting(item, today = manilaToday()) {
  if (!item?.since) return 0;
  const end = item.state !== REPAIR_STATE.OPEN && item.closedAt ? manilaDate(item.closedAt) : today;
  return Math.max(0, differenceInCalendarDays(end, manilaDate(item.since)));
}

export const daysLabel = (days) => (days === 1 ? "1 day" : `${days} days`);

/** The SOR or stock an item is for. */
export const forLabel = (item) =>
  item.opportunityId ? [item.sorReference, item.sorProject].filter(Boolean).join(" · ") || "An SOR" : "For stock";

export const repairStateLabel = (state) => REPAIR_STATE_LABELS[state] ?? state;

export const matchesRepair = (item, term) =>
  [item.product, item.fault, item.holderName, item.nextStep, item.transmittalNumber, item.poNumber, item.sorReference, item.sorProject, item.closingNote]
    .some((value) => value?.toLowerCase().includes(term));

/** One history line in everyday words. */
export function describeRepairEvent({ kind, detail = {} }, day = (value) => value) {
  const or = (value) => value || "none";
  switch (kind) {
    case "added":
      if (detail.already_rated) return `Added from an earlier NA rating: ${detail.fault}`;
      return `${detail.by_hand ? "Added by hand" : "Added from the Transmittal"}: ${detail.fault}`;
    case "reason_changed":
      return `What is wrong changed: ${detail.from} → ${detail.to}`;
    case "rated_good":
      return "The Transmittal now rates it good";
    case "reopened":
      return detail.rated_again
        ? `Reopened because it was rated NA again: ${detail.fault}`
        : `Reopened (was ${repairStateLabel(detail.was)})`;
    case "line_changed":
      return detail.product_from !== detail.product_to
        ? `The Transmittal line changed: ${detail.product_from} → ${detail.product_to}`
        : `The quantity changed: ${detail.quantity_from} → ${detail.quantity_to}`;
    case "next_set": {
      const changes = [
        detail.holder_from !== detail.holder_to && `With: ${or(detail.holder_from)} → ${or(detail.holder_to)}`,
        detail.next_step_from !== detail.next_step_to && `Next step: ${or(detail.next_step_from)} → ${or(detail.next_step_to)}`,
        detail.next_date_from !== detail.next_date_to &&
          `Day: ${or(detail.next_date_from && day(detail.next_date_from))} → ${or(detail.next_date_to && day(detail.next_date_to))}`,
      ].filter(Boolean);
      return changes.join(" · ");
    }
    case "closed":
      return `Closed as ${repairStateLabel(detail.state)}: ${detail.note}`;
    case "photo_added":
      return `Added a photo: ${detail.file}`;
    case "photo_removed":
      return `Removed a photo: ${detail.file}`;
    default:
      return "Changed";
  }
}
