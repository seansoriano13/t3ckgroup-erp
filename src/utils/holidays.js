/**
 * Company holidays (Settings > HR & Schedule, table company_holidays).
 *
 *   REGULAR              a paid day off
 *   SPECIAL_NON_WORKING  office closed, no work no pay
 *   SPECIAL_WORKING      a normal work day that is still marked on the Calendar
 *
 * A regional holiday (one with a region) is shown on the Calendar but not skipped when filing leave,
 * because the app does not know who works where.
 */
export const HOLIDAY_KINDS = {
  REGULAR: "Regular holiday",
  SPECIAL_NON_WORKING: "Special non-working day",
  SPECIAL_WORKING: "Special working day",
};

export const EMPTY_DAYS_OFF = new Map();

/** The days the whole office is closed, as a Map of "YYYY-MM-DD" to the holiday's name. */
export function companyDaysOff(holidays) {
  const off = new Map();
  for (const h of holidays ?? []) {
    if (!h?.holiday_date || h.region || h.kind === "SPECIAL_WORKING") continue;
    off.set(h.holiday_date, h.name);
  }
  return off;
}
