import { manilaDate, parseManilaDate } from "@/lib/manilaDate";

/**
 * The one place that answers where an area stands on a day (spec #782). The
 * list, the details and the map (#1816) all ask here.
 */

export const WEEKDAYS = [
  { value: 1, label: "Mon" },
  { value: 2, label: "Tue" },
  { value: 3, label: "Wed" },
  { value: 4, label: "Thu" },
  { value: 5, label: "Fri" },
  { value: 6, label: "Sat" },
  { value: 7, label: "Sun" },
];

/** Whether the area's schedule has it on this `YYYY-MM-DD`. */
export function isDue(area, date) {
  if (!area.weekdays) return true;
  return area.weekdays.includes(parseManilaDate(date).getDay() || 7);
}

/**
 * `dayRow` is the area's facility_area_days row for `date`, or nothing.
 * `openReport` is a report that is open now (#1856), so pass it for today only:
 * it beats every other status, across days, until closed or ticked.
 */
export function facilityStatus(area, dayRow, openReport, date) {
  if (openReport) return "needs_cleaning";
  if (dayRow) return dayRow.status;
  return isDue(area, date) ? "not_yet" : "not_due";
}

const WORDS = {
  clean: "Clean",
  not_yet: "Not yet",
  needs_cleaning: "Needs cleaning",
  skipped: "Skipped",
  not_due: "Not due today",
};

export function statusWord(status, { past = false } = {}) {
  return past && status === "not_yet" ? "Not cleaned" : WORDS[status];
}

/**
 * Whether the area belongs on the list of `date`: something was done to it that
 * day, or it had been added and not yet retired.
 */
export function areaOnDay(area, date, dayRow) {
  if (dayRow) return true;
  if (area.created_at && manilaDate(area.created_at) > date) return false;
  if (area.active) return true;
  return !!area.retired_at && manilaDate(area.retired_at) > date;
}

export function weekdaysText(weekdays) {
  if (!weekdays) return "Every day";
  return WEEKDAYS.filter((d) => weekdays.includes(d.value)).map((d) => d.label).join(", ");
}

export function floorLabel(floor) {
  if (floor == null) return "No floor yet";
  const tail = floor % 100;
  const suffix = tail >= 11 && tail <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[floor % 10] ?? "th");
  return `${floor}${suffix} floor`;
}
