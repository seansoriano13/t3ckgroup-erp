import { deriveHours, safeDeriveHours } from '../utils/time';
import { netHoursAfterMealBreak } from '../utils/mealBreak';

/**
 * Business rules shared by every leave-filing path (Offset single-day,
 * Offset range, SIL single-day, SIL range). An audit (issue #91) found each
 * of these enforced in some paths and silently skipped in others — a SIL day
 * filed on a Saturday, a 9.5-hour Offset window billed with no lunch taken
 * out of it, a non-Regular employee spending a SIL balance they were never
 * eligible for. Whichever path is calling, it consults the same functions
 * here, so a future rule change is one edit instead of four.
 */

/** The only employment status SIL accrues against or may be spent from. */
export const SIL_ELIGIBLE_STATUS = 'Regular';

const WEEKEND_MESSAGE = 'Leaves cannot be applied on weekends (Saturday / Sunday)';

/**
 * Weekends aren't a scheduled workday for either leave type, so filing
 * against one is rejected the same way everywhere: Offset or SIL, a single
 * date or one date inside a range. Pass `dateLabel` (the same date, for a
 * range caller checking one day at a time) to name the offending date in the
 * error, matching how the range paths already report every other per-day
 * error.
 */
export function assertNotWeekend(dateStr, dateLabel) {
  const weekday = new Date(dateStr).getUTCDay();
  if (weekday !== 0 && weekday !== 6) return;
  throw new Error(dateLabel ? `${WEEKEND_MESSAGE}: ${dateLabel}.` : `${WEEKEND_MESSAGE}.`);
}

/**
 * A day's leave hours of 5 or more is assumed to span the employee's lunch
 * hour, so it loses 1 hour — the same real, unpaid break regardless of
 * whether the figure came from a start/end window (single-day) or was typed
 * directly for a day inside a range.
 */
export function applyLunchDeduction(hours, meals) {
  // Hours-only days (typed inside a range) are taken as starting at the
  // 08:00 workday start, so the Meal Break rule still decides by the clock.
  const end = 8 * 60 + Math.round(hours * 60);
  const hh = String(Math.floor(end / 60) % 24).padStart(2, '0');
  const mm = String(end % 60).padStart(2, '0');
  return netHoursAfterMealBreak(hours, '08:00', `${hh}:${mm}`, meals ? { meals } : {});
}

/**
 * Net leave hours for a start/end window, Meal Break already taken off.
 */
export function deriveLeaveHours(startTime, endTime, options = {}) {
  return netHoursAfterMealBreak(deriveHours(startTime, endTime, false), startTime, endTime, options);
}

/**
 * Live-preview hours for a form that is still being typed: the same net hours
 * as deriveLeaveHours, but 0 (not a throw) for an empty or backwards window.
 */
export function previewLeaveHours(startTime, endTime, { allowOvernight = false } = {}) {
  const gross = safeDeriveHours(startTime, endTime, allowOvernight);
  return gross > 0 ? netHoursAfterMealBreak(gross, startTime, endTime) : 0;
}

/**
 * Undertime hours: the difference between the scheduled ("original") window
 * and what was actually worked ("actual"), each net of its own lunch
 * deduction. Written as two independent deriveLeaveHours calls (rather than
 * one derivation over four times) so a window that crosses the 5-hour lunch
 * threshold on one side but not the other is still deducted correctly on
 * each side before the subtraction, not averaged away.
 */
export function deriveUndertimeHours(original, actual) {
  const originalHours = deriveLeaveHours(original.startTime, original.endTime);
  const actualHours = deriveLeaveHours(actual.startTime, actual.endTime);
  return originalHours - actualHours;
}

/**
 * SIL is a Regular-only benefit end to end: only a Regular employee may file
 * for it or be approved for it. Non-Regular employees (Probationary, OJT)
 * are blocked at the same gate `creditSilRefund` already used one-way (on
 * refund only) — this closes the other direction.
 */
export function assertSilEligible(employmentStatus) {
  if (employmentStatus !== SIL_ELIGIBLE_STATUS) {
    throw new Error('Only Regular employees are eligible for SIL leave.');
  }
}

/**
 * What an employee can actually still commit: the balance minus hours
 * already claimed by their own pending applications (issue #106). Nothing is
 * deducted from the stored balance until HR approves, so without this,
 * checking a new application against the raw balance lets the same hours be
 * promised to several pending requests at once — every one of them passes
 * validation individually, and HR only discovers the conflict when
 * approving the second one throws a balance error nobody was warned about.
 */
export function computeAvailableHours(balance, pendingHours) {
  return parseFloat(balance || 0) - parseFloat(pendingHours || 0);
}

/** Offset and SIL draw on an hours balance; the other leave types do not. */
export function drawsOnBalance(type) {
  return type === 'OFFSET' || type === 'SIL';
}

/**
 * Every employee's hours already committed to pending SIL / Offset applications,
 * keyed `${employee_id}_${type}`. `type` is read from `type` (HR list) or
 * `requestType` (Approval Center).
 */
export function pendingHoursByEmployee(requests) {
  const totals = new Map();
  (requests || []).forEach((req) => {
    const type = req.type ?? req.requestType;
    if (!drawsOnBalance(type)) return;
    // Only still-pending applications hold hours; a cancelled, withdrawn or
    // decided one must not lower "Available". Rows without a status are
    // already filtered to pending by the caller.
    if (req.status && req.status !== 'PENDING') return;
    const key = `${req.employee_id}_${type}`;
    totals.set(key, (totals.get(key) || 0) + parseFloat(req.hours || 0));
  });
  return totals;
}

/**
 * What is left for this request's employee once every pending application is
 * counted (this one included): the HR list's "hrs available". Null for leave
 * types that do not draw on a balance.
 */
export function availableHoursForRequest(req, pendingTotals) {
  const type = req.type ?? req.requestType;
  if (!drawsOnBalance(type)) return null;
  const balance = type === 'OFFSET' ? req.employee?.offset_hours_balance : req.employee?.sil_hours_balance;
  const pending = pendingTotals.get(`${req.employee_id}_${type}`) || 0;
  return computeAvailableHours(balance, pending);
}

/**
 * Refuses an application that would exceed what's actually available once
 * pending applications are counted, naming both figures so the employee (or
 * HR, filing on their behalf) understands why — not just the raw balance,
 * which may still look sufficient on its own.
 */
export function assertWithinAvailableBalance({ currentBalance, pendingHours, requestedHours, leaveTypeLabel }) {
  const available = computeAvailableHours(currentBalance, pendingHours);
  if (requestedHours > available) {
    throw new Error(
      `Insufficient ${leaveTypeLabel} hours. ${pendingHours} hrs already committed to pending applications, leaving ${available} hrs available.`
    );
  }
}
