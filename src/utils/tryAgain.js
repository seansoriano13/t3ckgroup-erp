import { addMonths } from "date-fns";
import { formatManilaDate, manilaDate, manilaToday, parseManilaDate } from "@/lib/manilaDate";

/** When to try a lost SOR again (#1985): the quick picks, in the order they are shown. */
export const TRY_AGAIN_CHOICES = [
  { key: "3m", label: "3 months", months: 3 },
  { key: "6m", label: "6 months", months: 6 },
  { key: "year", label: "Next year", months: 12 },
  { key: "day", label: "A day" },
  { key: "none", label: "Don't ask" },
];

export const tomorrow = (today = manilaToday()) => {
  const next = parseManilaDate(today);
  next.setDate(next.getDate() + 1);
  return manilaDate(next);
};

/** The picked day as `YYYY-MM-DD`, or null (nothing picked, or a day that is not after today). */
export function tryAgainDay(choice, customDay, today = manilaToday()) {
  const months = TRY_AGAIN_CHOICES.find((c) => c.key === choice)?.months;
  if (months) return manilaDate(addMonths(parseManilaDate(today), months));
  if (choice !== "day" || !/^\d{4}-\d{2}-\d{2}$/.test(customDay || "")) return null;
  return customDay > today ? customDay : null;
}

/** A stored day as "Mar 5, 2027". */
export const formatTryAgain = (day) => (day ? formatManilaDate(parseManilaDate(day)) : "");

/** The register's "Try again" filter: `?tryAgain=due` or `?tryAgain=month`. */
export const TRY_AGAIN_PARAM = "tryAgain";
export const TRY_AGAIN_FILTERS = [
  { value: "ALL", label: "Try again: any" },
  { value: "month", label: "Try again this month" },
  { value: "due", label: "Try again: due for me" },
];
