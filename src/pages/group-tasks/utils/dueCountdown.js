import { manilaDate, manilaTime } from "@/lib/manilaDate";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Countdown to a Group Task's Due Date.
 * Returns null when there is no (valid) due date, so old rows stay quiet.
 * { label, overdue, tone }: "N days left", "N hours left" under a day,
 * "Overdue by N days" once past (at least 1 day, rounded down).
 * tone is the one rule for the colour: "overdue" (past due), "soon" (under 24
 * hours left, where the label switches to hours) or "muted".
 */
export function getDueCountdown(dueDate, now = new Date()) {
  if (!dueDate) return null;
  const due = new Date(dueDate).getTime();
  if (Number.isNaN(due)) return null;
  const diff = due - new Date(now).getTime();

  if (diff < 0) {
    const days = Math.max(1, Math.floor(-diff / DAY_MS));
    return { label: `Overdue by ${days} ${days === 1 ? "day" : "days"}`, overdue: true, tone: "overdue" };
  }
  if (diff < DAY_MS) {
    const hours = Math.max(1, Math.ceil(diff / HOUR_MS));
    return { label: `${hours} ${hours === 1 ? "hour" : "hours"} left`, overdue: false, tone: "soon" };
  }
  const days = Math.floor(diff / DAY_MS);
  return { label: `${days} ${days === 1 ? "day" : "days"} left`, overdue: false, tone: "muted" };
}

const TONE_CLASS = {
  overdue: "text-red-9",
  soon: "text-amber-11",
  muted: "text-muted-foreground",
};

/** Text colour for a countdown tone. Never bold. Shared by the task window, card and table. */
export function dueToneClass(tone) {
  return TONE_CLASS[tone] ?? TONE_CLASS.muted;
}

/** A stored due date as the "YYYY-MM-DD" a date input wants: the Manila calendar day. */
export function dueDateInputValue(dueDate) {
  if (!dueDate) return "";
  const d = new Date(dueDate);
  if (Number.isNaN(d.getTime())) return "";
  return manilaDate(d);
}

/** A date picked in the edit box as a stored due instant: same Manila time of day as before, or 23:59 Manila when there was none. */
export function dueDateFromInput(ymd, previousDueDate) {
  if (!ymd) return null;
  const prev = previousDueDate ? new Date(previousDueDate) : null;
  const time = prev && !Number.isNaN(prev.getTime()) ? manilaTime(prev) : "23:59";
  return `${ymd}T${time}:00+08:00`;
}
