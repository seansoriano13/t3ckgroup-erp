import { TASK_STATUS } from "@/constants/status";

/**
 * Whether a task's end time passed before it was submitted. A Facilities day task (#1855) is
 * never overdue: its end time is the last tick, and the app submits it when the day closes.
 */
export function isTaskOverdue(task, now = new Date()) {
  return task.status === TASK_STATUS.INCOMPLETE && !!task.endAt && !task.facilityDate && new Date(task.endAt) < now;
}
