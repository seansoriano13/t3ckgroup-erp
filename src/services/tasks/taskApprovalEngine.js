import { supabase } from "../../lib/supabase";
import { fetchAllRowsIn } from "../../lib/fetchAllRows";
import { approvalService } from "../approvalService";
import { notificationService } from "../notificationService";
import { clipText } from "../../utils/clipText";

/**
 * Tasks in the approval engine (#1521, #1529): the bridge the Tasks service uses for every grade, verify, return
 * and undo, one at a time from the task window or in bulk.
 *
 * The database answers a batch one task at a time, so a task it refuses does not stop the others. The
 * result names the refused ones (`failed`) so the person is told which. The engine's own per-task notice
 * is skipped for a bulk answer; the one batched notice per person is sent here, as the old path did.
 */

const short = (task) => (task.task_description && clipText(task.task_description, 30)) || "a task";

/** Splits the database's per-task results into the ids that saved and the ones refused, with the reason. */
function split(results) {
  const done = [];
  const failed = [];
  for (const r of results) {
    if (r.ok) done.push(r.record);
    else failed.push({ id: r.record, message: r.error || "Refused" });
  }
  return { done, failed };
}

/**
 * Who logged each task and what it says, read before the answer: a head can no longer read a task on an SOR they
 * cannot open once it is answered (ADR 0021), so a read afterwards finds nobody to tell. Never stops the answer.
 */
const tasksToTellAbout = (ids) =>
  // A chunk of ids at a time: a bulk answer of a few hundred tasks in one address
  // passes its length limit, and the read failed with no notice sent at all.
  fetchAllRowsIn(ids, (chunk) =>
    supabase.from("tasks").select("id, logged_by, task_description").in("id", chunk).order("id"),
  ).catch(() => []);

/** One notice per person for the tasks of a batch that saved: "3 task(s) ...: a, b, c…". Never stops the answer. */
async function noticePerEmployee(tasks, done, { senderId, type, title, message }) {
  const saved = new Set(done);
  const data = tasks.filter((t) => saved.has(t.id));
  if (!data.length) return;
  const byEmployee = {};
  for (const t of data) (byEmployee[t.logged_by] ||= []).push(short(t));
  await Promise.allSettled(
    Object.entries(byEmployee).map(([empId, names]) =>
      notificationService.createNotification({
        recipient_id: empId,
        sender_id: senderId,
        type,
        title,
        message: message(names),
      }),
    ),
  );
}

const listed = (names) => `${names.slice(0, 3).join(", ")}${names.length > 3 ? "…" : ""}`;

/** When none of a batch saved, say why instead of a silent nothing. */
function throwIfNoneSaved(done, failed) {
  if (done.length === 0 && failed.length > 0) throw new Error(failed[0].message);
}

/**
 * A result the callers read as the old functions' list of saved ids, with `failed` added: the tasks the
 * engine refused, each with its reason.
 */
const result = (done, failed) => Object.assign([...done], { failed });

export const taskApprovalEngine = {
  /**
   * One answer from the task window: `{ step, answer, reason, grade }`, where answer is approved, returned or
   * taken_back. The engine refuses what today's rules refuse, in their words.
   */
  async answerOne(taskId, { step, answer, reason = null, grade = null }) {
    if (answer === "taken_back") return approvalService.takeBack({ type: "task", recordId: taskId, step, reason });
    return approvalService.answer({ type: "task", recordId: taskId, step, answer, reason, detail: grade ? { grade } : {} });
  },

  /** The head's grade for several tasks. */
  async gradeMany(ids, { grade, remarks, adminId, adminName }) {
    const items = ids.map((record) => ({ record, step: "grade", answer: "approved", reason: remarks || null, detail: { grade } }));
    const tasks = await tasksToTellAbout(ids);
    const { done, failed } = split(await approvalService.answerMany("task", items));
    throwIfNoneSaved(done, failed);
    if (done.length) {
      notificationService
        .broadcastToRole(["HR"], {
          sender_id: adminId,
          type: "TASK_APPROVED_BY_HEAD",
          title: "Bulk Tasks Approved",
          message: `${adminName || "An Admin"} bulk-approved ${done.length} task(s). Ready for Verification.`,
          excludeSuperAdmin: true,
        })
        .catch(console.error);
      await noticePerEmployee(tasks, done, {
        senderId: adminId,
        type: "TASK_GRADED",
        title: "Tasks Approved",
        message: (names) => `${names.length} task(s) bulk-approved with grade ${grade}: ${listed(names)}`,
      });
    }
    return result(done, failed);
  },

  /** The head's return of several tasks, with one reason. */
  async returnMany(ids, { remarks, adminId }) {
    const items = ids.map((record) => ({ record, step: "grade", answer: "returned", reason: remarks, detail: {} }));
    const tasks = await tasksToTellAbout(ids);
    const { done, failed } = split(await approvalService.answerMany("task", items));
    throwIfNoneSaved(done, failed);
    await noticePerEmployee(tasks, done, {
      senderId: adminId,
      type: "TASK_REJECTED",
      title: "Tasks Rejected",
      message: (names) => `${names.length} task(s) bulk-rejected: ${listed(names)}. Check remarks.`,
    });
    return result(done, failed);
  },

  /** HR's verification of several tasks. */
  async verifyMany(ids, { notes, hrId, hrName }) {
    const items = ids.map((record) => ({ record, step: "verify", answer: "approved", reason: notes || null, detail: {} }));
    const { done, failed } = split(await approvalService.answerMany("task", items));
    throwIfNoneSaved(done, failed);
    if (done.length) {
      notificationService
        .broadcastToRole(["SUPER_ADMIN"], {
          sender_id: hrId,
          type: "TASK_COMPLETED",
          title: "Bulk HR Verification Complete",
          message: `${hrName || "HR"} bulk-verified ${done.length} task(s) for payroll.`,
        })
        .catch(console.error);
    }
    return result(done, failed);
  },

  /** The head's undo of several grades or returns. */
  async undoGradeMany(ids) {
    const items = ids.map((record) => ({ record, step: "grade", reason: "Bulk approval reverted by Manager." }));
    const { done, failed } = split(await approvalService.takeBackMany("task", items));
    throwIfNoneSaved(done, failed);
    return result(done, failed);
  },

  /** HR's undo of several verifications. */
  async undoVerifyMany(ids) {
    const items = ids.map((record) => ({ record, step: "verify", reason: "HR verification undone." }));
    const { done, failed } = split(await approvalService.takeBackMany("task", items));
    throwIfNoneSaved(done, failed);
    return result(done, failed);
  },
};
