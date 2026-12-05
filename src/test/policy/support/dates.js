/**
 * Dates for the policy tests that file an Activity. The database refuses a day more than one year ahead
 * (#1087), so a test can no longer use a fixed year far in the future. Everything here counts from today.
 *
 * `ahead(n)` is [year, monthIndex, day] of the UTC date n days from today, to spread into `Date.UTC`:
 *
 *     Date.UTC(...ahead(90 + n), 1, 0, 0)   // 01:00 UTC (09:00 Manila) on day 90 + n
 *
 * Every test file keeps to its own stretch of days (the first number), as it kept to its own year before,
 * and stays under 330 days so the limit never bites. A row a test inserts straight into the table is not
 * held to the limit, so those may sit further out.
 */
export const ahead = (days) => {
    const d = new Date(Date.now() + days * 86_400_000)
    return [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()]
}

const QUARTER_MS = 15 * 60_000
const MANILA_OFFSET_MS = 8 * 3_600_000
const DAY_MS = 86_400_000

/**
 * Milliseconds from `at` (default now) to the next Manila midnight.
 *
 * An Activity starts and ends on the quarter hour, on one Manila day (meeting_requests_quarter_hours,
 * meeting_request_days_same_manila_day). So 23:45–00:00 Manila can never be booked: it ends on the next
 * day. Tests that book an Activity a few minutes from now use this to keep clear of Manila midnight.
 */
export const msToManilaMidnight = (at = Date.now()) => DAY_MS - ((at + MANILA_OFFSET_MS) % DAY_MS)

/**
 * The start of a one-quarter-hour Activity at least `minutes` from now: the next quarter hour after that,
 * moved to 00:00 Manila when it would be 23:45 (a block the database refuses, see above).
 */
export const quarterBlockStartIn = (minutes, now = Date.now()) => {
    const start = Math.ceil((now + minutes * 60_000) / QUARTER_MS) * QUARTER_MS
    return new Date(msToManilaMidnight(start) <= QUARTER_MS ? start + QUARTER_MS : start)
}

/** The first Monday on or after day `days` from today, as an offset in days (for tests that need weekdays). */
export const mondayOnOrAfter = (days) => {
    const [y, m, d] = ahead(days)
    const weekday = new Date(Date.UTC(y, m, d)).getUTCDay() // 0 Sunday .. 6 Saturday
    return days + ((8 - weekday) % 7)
}
