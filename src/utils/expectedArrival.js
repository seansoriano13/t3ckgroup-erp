// The expected arrival day of an IPAS (#2004): when to ask for it, and when it has passed.
// Plain days are Manila days, `YYYY-MM-DD`.
import { differenceInCalendarDays } from "date-fns";
import { manilaDayOf, manilaToday, parseManilaDate } from "../lib/manilaDate.js";

/** The steps from Shipped on: with no day, the IPAS asks for one and reads "No date". */
const ON_THE_WAY = ["shipped", "in_transit", "customs", "local_hub", "out_for_delivery"];
const ARRIVED = ["delivered", "done"];

/** On For Payment the goods step under it says where the order is. */
const goodsStep = (ipas) => (ipas?.status === "for_payment" ? ipas.status_before_payment : ipas?.status);

export const hasArrived = (ipas) => Boolean(ipas?.delivered_on) || ARRIVED.includes(goodsStep(ipas));
export const isOnTheWay = (ipas) => ON_THE_WAY.includes(goodsStep(ipas));

/** Whole days the expected day is behind `today`: 0 on the day itself, before it, or with no day. */
export function daysPastDate(expectedOn, today = manilaToday()) {
  if (!expectedOn || !manilaDayOf(expectedOn)) return 0;
  return Math.max(0, differenceInCalendarDays(parseManilaDate(today), parseManilaDate(expectedOn)));
}

/** "1 day past its date", "3 days past its date"; "" when not past it. */
export const daysPastLabel = (days) => (days > 0 ? `${days} ${days === 1 ? "day" : "days"} past its date` : "");

/** The days past the date of an open order that hasn't arrived; 0 for every other. */
export function lateDays(ipas, today = manilaToday()) {
  if (!ipas || ipas.state !== "open" || hasArrived(ipas)) return 0;
  return daysPastDate(ipas.expected_on, today);
}

export const isArrivalLate = (ipas, today = manilaToday()) => lateDays(ipas, today) > 0;

/** Whether an open IPAS should ask now: on the way with no day, or the day passed, and not skipped today. */
export function needsArrivalAsk(ipas, today = manilaToday()) {
  if (!ipas || ipas.state !== "open" || hasArrived(ipas) || ipas.expected_skipped_on === today) return false;
  return isArrivalLate(ipas, today) || (!ipas.expected_on && isOnTheWay(ipas));
}

/** Odoo's planned receipt day from the stored copy, when it is still to come. */
export function odooArrivalDay(ipas, today = manilaToday()) {
  const day = ipas?.odoo_copy?.po?.date_planned;
  return day && day >= today ? day : null;
}
