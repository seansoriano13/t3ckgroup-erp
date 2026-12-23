// Pure helpers for the KPI Score screens (#1906, #1907).
import { parseManilaDate } from "@/lib/manilaDate.js";
import { formatContractDate } from "./commissionView";

export const GRADES = [5, 4, 3, 2, 1];

/** The release that uses the scores of the cycle starting on this day: "November 2027", "May 2028". */
const releaseOf = (cycleStart) => {
  const year = Number(cycleStart.slice(0, 4));
  return cycleStart.slice(5, 7) === "04" ? `November ${year}` : `May ${year + 1}`;
};
/** Whether a cycle's scores lower commission (#1908), and on which release. */
export const countsNote = ({ cycleStart, cutsFrom }) => {
  if (cutsFrom && cycleStart >= cutsFrom) return `Counts for the ${releaseOf(cycleStart)} release.`;
  return `Shown only.${cutsFrom ? ` Scores count for commission in cycles that start on or after ${formatContractDate(cutsFrom)}.` : ""}`;
};
/** The hover text beside a score. `mine` is the viewer's own. */
export const scoreHelp = (mine = true) =>
  `Half comes from the grades on ${mine ? "your" : "their"} tasks and Group Tasks. Half comes from marking ${mine ? "your" : "their"} own part of a Group Task done by its Due Date. Where it counts, the KPI table on the Formula tab says how much of a share is paid.`;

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

/** The Final Approver who decides a score, by name where one is set. */
export const deciderName = (decider) => decider?.name ?? "A Commission Final Approver";

/** Why there is no score yet, in words; null when there is one. A head's is never worked out by the app. */
export function noScoreReason({ reason, grades, standing }) {
  if (reason === "head") return standing ? `A head's score is typed by ${standing.decider?.name ?? "a Commission Final Approver"}` : "The app works out no score for a head";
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

export const isWholeScore = (text) => /^\d{1,3}$/.test(text.trim()) && Number(text) <= 100;

/** One step of how a score became final, without who and when. */
export function describeStep({ action, old, new: now, note, percent }) {
  const said = {
    typed: `typed ${now}`,
    changed: `changed ${old} to ${now}`,
    questioned: "asked a question",
    answered: old == null ? "answered" : `answered and kept ${old}`,
    fixed: `fixed at ${now}`,
    keep_proposed: `proposed to pay ${percent}% of the share`,
    keep_agreed: `agreed to pay ${percent}% of the share`,
    keep_decided: `decided to pay ${percent}% of the share`,
  }[action];
  return note ? `${said}: ${note}` : said;
}

/** What still has to be done to a score, for the Scores list. */
export const OPEN = {
  question: { label: "Question", theme: "amber", title: "They questioned this score. It waits for an answer." },
  to_type: { label: "To type", theme: "amber", title: "The app gives no score here: a Commission Final Approver types it." },
};
const FIXED = { label: "Fixed", theme: "gray", title: "Later grades and tasks don't move it." };
/** A final score in the lowest row of the KPI table, until both Final Approvers agree on what is paid (#1908). */
const REVIEW = {
  to_decide: { label: "Lowest row", theme: "amber", title: "The lowest row of the KPI table. Both Commission Final Approvers have to agree on what is paid." },
  to_agree: { label: "To agree", theme: "amber", title: "One Commission Final Approver proposed what is paid. The other has to agree." },
};
export const standingBadge = ({ open, review, fixed }) => OPEN[open] ?? REVIEW[review] ?? (fixed ? FIXED : null);

/** "4 to type, 1 question, 2 in the lowest row", or "". */
export const openNote = ({ toType, questions, reviews }) => [toType > 0 && `${toType} to type`, questions > 0 && count(questions, "question"), reviews > 0 && `${reviews} in the lowest row`].filter(Boolean).join(", ");

export const countOpen = (people) => ({ toType: people.filter((p) => p.open === "to_type").length, questions: people.filter((p) => p.open === "question").length, reviews: people.filter((p) => p.review).length });

/** What is open first: the viewer's own to do, then the rest, questions before scores to type. The order is kept otherwise. */
export const openFirst = (people) => {
  const rank = (p) => {
    if (OPEN[p.open]) return (p.canDecide ? 0 : 3) + (p.open === "question" ? 0 : 1);
    return p.review ? (p.canReview ? 2 : 5) : 6;
  };
  return [...people].sort((a, b) => rank(a) - rank(b));
};

/** What one score pays, by the KPI table (#1908): a sentence, or null where the cycle has no cuts or there is no score. */
export function payLine({ score, pay, review }) {
  if (!pay || score == null) return null;
  const release = `${pay.release.kind === "may" ? "May" : "November"} ${pay.release.year}`;
  if (pay.used && pay.keep == null) return `The ${release} release is approved, and this score paid nothing on it.`;
  if (pay.used) return `The ${release} release paid ${pay.keep}% of each share for this score.`;
  if (pay.from == null) return "The KPI table is not typed yet, so what a score pays is not known.";
  const row = `A score from ${pay.from} to ${pay.to}`;
  if (pay.from > 0) return `${row} pays ${pay.keep}% of each share on the ${release} release.`;
  const who = review?.alone ? "The other Commission Final Approver decides" : "Both Commission Final Approvers agree on";
  return pay.keep != null ? `${row} is in the lowest row. This one pays ${pay.keep}% of each share on the ${release} release.` : `${row} is in the lowest row. ${who} what it pays.`;
}

/** The KPI table as its form edits it: the first score of each row, highest first. The last one always starts at 0. */
export const rowsFromBands = (bands) => {
  const above = bands.filter((b) => b.from > 0).map((b) => ({ from: String(b.from), keep: String(b.keep) }));
  return above.length ? above : [{ from: "", keep: "" }];
};
/** Where row `i` ends: just below the row above it. "" while that is not known. */
export const rowEnd = (rows, i) => (i === 0 ? 100 : isWholeScore(rows[i - 1]?.from ?? "") ? Number(rows[i - 1].from) - 1 : "");

/** The rows as the database takes them, or what is wrong. A row ends where the one above it starts, so there is no gap. */
export function bandsFromRows(rows) {
  let above = 101;
  for (const { from, keep } of rows) {
    if (!isWholeScore(from) || Number(from) === 0) return { problem: "Each row starts at a whole score from 1 to 100." };
    if (Number(from) >= above) return { problem: `Each row starts below the one above it: ${from} is not below ${above}.` };
    if (keep === "" || !(Number(keep) >= 0 && Number(keep) <= 100)) return { problem: "Type what each row pays, from 0 to 100 percent." };
    above = Number(from);
  }
  return {
    bands: [...rows.map((row, i) => ({ from: Number(row.from), to: rowEnd(rows, i), keep: Number(row.keep) })), { from: 0, to: rowEnd(rows, rows.length), keep: null }],
  };
}
