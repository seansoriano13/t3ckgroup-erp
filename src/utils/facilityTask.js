import { TASK_STATUS } from "@/constants/status";

/**
 * Whether the app writes this task's description (#1855): a Facilities day task
 * that has not been graded. `task` is the taskQueryService shape.
 */
export function appWritesDescription(task) {
  if (!task?.facilityDate || task.evaluatedById) return false;
  return task.status !== TASK_STATUS.COMPLETE && task.status !== TASK_STATUS.NOT_APPROVED;
}
