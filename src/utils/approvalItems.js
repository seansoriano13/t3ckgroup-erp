/**
 * One row shape for every Approval Center queue.
 *
 * Task Approvals and HR Verifications look identical on screen, so their
 * records are flattened into one `ApprovalItem` before they
 * reach the table or the review sheet. The original record rides along as
 * `source`: the decision handlers write back through it, never through the item.
 *
 * Everything here is pure. `now` is injectable so a test can pin the clock.
 */

import { TASK_STATUS } from "../constants/status.js";
import { checklistProgressLabel, isChecklistDescription, isStaleSince, taskChecklistOf } from "./approvalQueue.js";

/** Overtime past this many hours on one row gets a plain warning line (#1320). */
export const LONG_OVERTIME_HOURS = 12;

/** The long-overtime warning from the hours alone, or null. */
export function longOvertimeHoursWarning(rawHours) {
    const hours = parseFloat(rawHours);
    if (!Number.isFinite(hours) || hours <= LONG_OVERTIME_HOURS) return null;
    return `Long overtime: ${hours} hrs. Check the times.`;
}

const LEAVE_REF = { SIL: "SIL", LWOP: "LWOP", OFFSET: "OFS", OVERTIME: "OT", UNDERTIME: "UT" };

/** A short, stable, human-readable handle for a record: `TSK-3F2A1`. */
export function shortRef(prefix, id) {
    const tail = String(id ?? "").replace(/[^a-z0-9]/gi, "").slice(-5).toUpperCase();
    return `${prefix}-${tail || "?"}`;
}

/** First line of a task's prose, or the checklist's progress when it is one. */
export function taskHeadline(task) {
    if (task?.projectTitle) return task.projectTitle;
    const desc = task?.taskDescription;
    const checklist = taskChecklistOf(task);
    // A checklist task with no written description is named by its progress.
    const prose = isChecklistDescription(desc) ? "" : String(desc || "").trim();
    if (checklist && !prose) return `Checklist · ${checklistProgressLabel(checklist) ?? "0/0"}`;
    const line = prose.split("\n").find((l) => l.trim()) || "";
    return line.trim() || task?.categoryId || "Task";
}

/**
 * The approval chain as the reviewer should read it: who has acted, whose turn
 * it is, who is next. Only steps the system actually has — no invented payroll
 * stage — so a task is Logged → Head grade → HR verification, and a leave is
 * Requested → Department head → HR approval.
 */
export function taskChain(task) {
    const graded = task?.status === TASK_STATUS.COMPLETE && task?.evaluatedById != null;
    return [
        { label: "Logged", who: task?.loggedByName || "Employee", state: "done", at: task?.createdAt || null },
        {
            label: "Head grade",
            who: graded ? task?.evaluatedByName || "Head" : task?.reportedToName || "Department head",
            state: graded ? "done" : "current",
            at: graded ? task?.evaluatedAt || null : null,
            note: graded && task?.grade ? `Grade ${task.grade}/5` : null,
        },
        {
            label: "HR verification",
            who: "HR",
            state: task?.hrVerified ? "done" : graded ? "current" : "next",
            at: task?.hrVerifiedAt || null,
        },
    ];
}

/**
 * A task as an ApprovalItem. `queue` is "tasks" (the head grades it) or "hr"
 * (HR signs it off); the HR clock runs from the grade, the head's from logging.
 */
export function taskToItem(task, queue, now = Date.now()) {
    const done = queue === "hr" ? !!task.hrVerified : task.status === TASK_STATUS.COMPLETE;
    const clockAt = queue === "hr" ? task.evaluatedAt || task.createdAt : task.createdAt;
    return {
        id: task.id,
        queue,
        ref: shortRef("TSK", task.id),
        title: taskHeadline(task),
        typeLabel: task.categoryId || "Task",
        person: {
            id: task.loggedById,
            name: task.loggedByName || "Unknown",
            avatarPath: task.loggedByAvatar || null,
            dept: task.subDepartment || task.sub_department || task.creator?.sub_department || task.creator?.department || "",
        },
        submittedAt: task.createdAt,
        clockAt,
        isStale: !done && isStaleSince(clockAt, now),
        done,
        isHighPriority: task.priority === "HIGH",
        attachmentCount: task.attachments?.length || 0,
        chain: taskChain(task),
        source: task,
    };
}

/** Compact age for a table cell: 45m, 5h, 3d. */
export function shortAge(iso, now = Date.now()) {
    if (!iso) return "—";
    const h = (Number(now) - new Date(iso).getTime()) / 3600000;
    if (Number.isNaN(h)) return "—";
    if (h < 1) return `${Math.max(1, Math.round(h * 60))}m`;
    if (h < 24) return `${Math.round(h)}h`;
    return `${Math.round(h / 24)}d`;
}

/** "12 hours ago", "yesterday", "3 days ago". */
export function relativeAge(iso, now = Date.now()) {
    if (!iso) return "";
    const h = (Number(now) - new Date(iso).getTime()) / 3600000;
    if (Number.isNaN(h)) return "";
    if (h < 1) return "just now";
    if (h < 24) {
        const n = Math.round(h);
        return `${n} hour${n === 1 ? "" : "s"} ago`;
    }
    const d = Math.round(h / 24);
    return d === 1 ? "yesterday" : `${d} days ago`;
}

/** "Sep 28" this year, "Sep 28, 2025" otherwise — a table-cell date. */
export function shortDate(iso, now = Date.now()) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    const sameYear = d.getFullYear() === new Date(now).getFullYear();
    return d.toLocaleDateString("en-PH", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}

/** The events that put a request in front of HR (#1085); the queue's "Waiting" clock restarts on each. */
const MEETING_ARRIVAL_EVENTS = new Set(["FILED", "EDITED", "RESENT"]);

