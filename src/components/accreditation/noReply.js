import { manilaToday } from "@/lib/manilaDate";
import { daysBetweenManila } from "@/utils/orderStanding";

export const NO_REPLY_DAYS = 60;

/** A Returned application the supplier has not re-sent for this long (#1553). */
export function hasNoReply({ status, returned_at: since, invite }) {
  if (status !== "returned" || !since || invite?.cancelled_at) return false;
  return daysBetweenManila(since, manilaToday()) >= NO_REPLY_DAYS;
}
