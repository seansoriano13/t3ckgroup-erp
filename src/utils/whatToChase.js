import { differenceInCalendarDays } from "date-fns";
import { TASK_STATUS } from "@/constants/status";
import { manilaDate, manilaToday, parseManilaDate } from "@/lib/manilaDate";
import { isTaskOverdue } from "./taskOverdue";
import { getPermissionContext } from "./permissions";
import { isSuperAdminRow } from "./personAccess";
import { inHeadsTeam, ORG_WIDE_SUB_DEPARTMENT } from "./departmentReach";

/**
 * The Accomplishment Report's numbers, and the same rules for All Tasks when a
 * line or a count opens it, so the list holds the tasks that were counted.
 */

/** Status filter values All Tasks has no stored status for. */
export const INCOMPLETE_NOT_OVERDUE = "ONGOING";
export const OVERDUE = "OVERDUE";
/** A department or sub-department filter for people who have none. */
export const NO_TEAM = "NONE";

/** A person's department or sub-department, or null. "ALL" is a head over the whole department, so not a team. */
export const teamOf = (value) => (value?.trim().toUpperCase() === ORG_WIDE_SUB_DEPARTMENT ? null : value || null);

/** The six statuses of the report. `filter` is the All Tasks status value that lists them. */
export const REPORT_STATUSES = [
  { key: "incomplete", label: "Incomplete", filter: INCOMPLETE_NOT_OVERDUE },
  { key: "overdue", label: "Overdue", filter: OVERDUE },
  { key: "awaiting", label: "Awaiting approval", filter: TASK_STATUS.AWAITING_APPROVAL },
  { key: "returned", label: "Returned", filter: TASK_STATUS.NOT_APPROVED },
  { key: "pendingHr", label: "Pending HR", filter: "COMPLETE_UNVERIFIED" },
  { key: "verified", label: "HR verified", filter: "COMPLETE_VERIFIED" },
];

/** Which of the six a task is, or null when the report does not count it. A task is never two. */
export function reportStatus(task, now = new Date()) {
  switch (task.status) {
    case TASK_STATUS.INCOMPLETE:
      return isTaskOverdue(task, now) ? "overdue" : "incomplete";
    case TASK_STATUS.AWAITING_APPROVAL:
      return "awaiting";
    case TASK_STATUS.NOT_APPROVED:
      return "returned";
    case TASK_STATUS.COMPLETE:
      return task.hrVerified ? "verified" : "pendingHr";
    default:
      return null;
  }
}

/** Super Admins and management log tasks the report leaves out. */
function isReportedAuthor(creator) {
  return !(
    isSuperAdminRow(creator) ||
    (creator?.role || "").toLowerCase().includes("admin") ||
    (creator?.department || "").toLowerCase().includes("management")
  );
}

/** A range as the month picker gives it: plain days, the end not included. */
function inRange(task, { from, to } = {}) {
  const at = new Date(task.createdAt);
  if (from && at < new Date(`${from}T00:00:00`)) return false;
  return !to || at < new Date(`${to}T00:00:00`);
}

/**
 * The tasks of this viewer's report: the company for HR, the team (without the
 * head's own) for a head, everyone the report counts for anyone else.
 */
export function reportTasks(tasks, user, range) {
  const { isHr, isHead } = getPermissionContext(user);
  const head = { department: user?.department, subDepartment: user?.sub_department || user?.subDepartment };
  return tasks.filter((t) => {
    if (reportStatus(t) === null || !isReportedAuthor(t.creator) || !inRange(t, range)) return false;
    if (isHr || !isHead) return true;
    return (
      t.loggedById !== user?.id &&
      inHeadsTeam(head, { department: t.creator?.department, subDepartment: t.creator?.sub_department })
    );
  });
}

const LINE_LIMIT = 7;
const CHASED = ["overdue", "awaiting"];

function groupOf(task, by) {
  if (by === "person") {
    return { id: task.loggedById, name: task.loggedByName || "Unknown", filter: { employee: task.loggedById } };
  }
  const department = task.creator?.department || NO_TEAM;
  const subDepartment = teamOf(task.creator?.sub_department) || NO_TEAM;
  return {
    id: `${department}|${subDepartment}`,
    name: [subDepartment, department].find((n) => n !== NO_TEAM) || "No department",
    filter: { department, subDepartment },
  };
}

/**
 * `tasks` (already the viewer's, see reportTasks) as the lines to chase and the
 * six totals. A line is one team or person (`by`) and one reason; the oldest
 * comes first, then the bigger count. `days` is counted from the day the oldest
 * task was logged, in Manila.
 */
export function chase(tasks, { by = "team", now = new Date() } = {}) {
  const today = parseManilaDate(manilaToday(now));
  const totals = Object.fromEntries(REPORT_STATUSES.map((s) => [s.key, 0]));
  const lines = new Map();
  let total = 0;

  for (const task of tasks) {
    const status = reportStatus(task, now);
    if (!status) continue;
    totals[status] += 1;
    total += 1;
    if (!CHASED.includes(status)) continue;
    const group = groupOf(task, by);
    const key = `${group.id}|${status}`;
    const line = lines.get(key) || { key, groupId: group.id, name: group.name, filter: group.filter, status, count: 0, days: 0 };
    line.count += 1;
    line.days = Math.max(line.days, differenceInCalendarDays(today, parseManilaDate(manilaDate(task.createdAt))));
    lines.set(key, line);
  }

  const sorted = [...lines.values()].sort(
    (a, b) => b.days - a.days || b.count - a.count || a.name.localeCompare(b.name) || a.status.localeCompare(b.status),
  );
  const rest = sorted.slice(LINE_LIMIT);

  return {
    lines: sorted.slice(0, LINE_LIMIT),
    more: {
      tasks: rest.reduce((sum, l) => sum + l.count, 0),
      groups: new Set(rest.map((l) => l.groupId)).size,
    },
    totals,
    total,
  };
}
