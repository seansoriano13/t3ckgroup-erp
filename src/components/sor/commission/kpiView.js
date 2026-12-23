// Pure helpers for the KPI Score screens (#1906).
import { parseManilaDate } from "@/lib/manilaDate.js";
import { formatContractDate } from "./commissionView";

export const GRADES = [5, 4, 3, 2, 1];

export const SHOWN_ONLY = "Shown only. It changes no amount yet.";
/** The hover text beside a score. `mine` is the viewer's own. */
export const scoreHelp = (mine = true) =>
  `Half comes from the grades on ${mine ? "your" : "their"} tasks and Group Tasks. Half comes from marking ${mine ? "your" : "their"} own part of a Group Task done by its Due Date. The day a score starts to change an amount will be shown here.`;

const month = (day, options) => parseManilaDate(day).toLocaleDateString("en-PH", { month: "short", ...options });

/** "Apr to Sep 2026", "Oct 2026 to Mar 2027". */
export function cycleName({ start, end }) {
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  return `${month(start, sameYear ? {} : { year: "numeric" })} to ${month(end, { year: "numeric" })}`;
}

export const cycleOptions = (cycles, runningLabel = " (now)") =>
  cycles.map((cycle, i) => ({ value: cycle.start, label: `${cycleName(cycle)}${i === 0 ? runningLabel : ""}` }));

/** A half as screens show it: one decimal at most. */
export const formatHalf = (value) => (value == null ? "—" : String(Number(Number(value).toFixed(1))));

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Why there is no score yet, in words; null when there is one. */
export function noScoreReason({ reason, grades }) {
  if (reason === "no_grade_points") return "What each grade is worth is not set yet";
  if (reason === "few_grades") return `Needs ${grades.needed} grades, has ${grades.count}`;
  return null;
}

export const gradesNote = ({ grades }) => [count(grades.count, "grade"), grades.ungraded > 0 && `${grades.ungraded} not graded yet`].filter(Boolean).join(", ");

export const onTimeNote = ({ groupTasks, onTimeHalf }) =>
  groupTasks.used ? `${formatHalf(onTimeHalf)} out of 100` : `Not counted: needs ${groupTasks.needed} dated Group Tasks`;

/** The Group Tasks left out of the on-time count, or "". */
export const leftOutNote = ({ groupTasks: g }) =>
  [g.notYet > 0 && `${g.notYet} not due yet`, g.onHold > 0 && `${g.onHold} on hold`, g.noRecord > 0 && `${g.noRecord} with no record of the day it was done`]
    .filter(Boolean)
    .join(", ");

export const TIMING = {
  on_time: { label: "On time", theme: "green" },
  late: { label: "Late", theme: "red" },
  not_yet: { label: "Not due yet", theme: "gray" },
  on_hold: { label: "On hold", theme: "gray" },
  no_record: { label: "No record", theme: "gray", title: "Marked done before the app kept the day, so it is not counted." },
};

/** Said when the date on the task is not the one that counts. */
export function movedNote(task) {
  if (!task.moves || task.currentDue === task.due) return null;
  return task.currentDue ? `Moved to ${formatContractDate(task.currentDue)}, too late to count` : "Removed, too late to count";
}

/** Each move of a Due Date in one line. */
export const describeMove = (move) =>
  `${move.from ? formatContractDate(move.from) : "No date"} to ${move.to ? formatContractDate(move.to) : "no date"}, moved ${formatContractDate(move.on)}${move.by ? ` by ${move.by}` : ""}${move.counts ? "" : " (too late to count)"}`;
