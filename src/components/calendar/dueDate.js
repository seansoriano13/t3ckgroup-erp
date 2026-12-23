import { manilaToday } from '@/lib/manilaDate.js';
import { GROUP_TASK_STATUS } from '@/constants/status';

/**
 * A Group Task's Due Date on the Calendar (#1840). The kind is `GROUP_TASK_DUE`, never to be read as the
 * `GROUP_TASK` Activity type, which is a `MEETING` entry somebody filed with Add to Calendar.
 */
export const DUE_KIND = 'GROUP_TASK_DUE';

export const isDueDate = (entry) => entry?.kind === DUE_KIND;

/** A Due Date of a task the viewer can open but is not a member, creator or Evaluator of. */
export const isRestDueDate = (entry) => isDueDate(entry) && entry.details?.mine === false;

// The Group Task screens call both of HR's steps "Completed".
const FINISHED = new Set([GROUP_TASK_STATUS.HR_PENDING, GROUP_TASK_STATUS.HR_VERIFIED, 'COMPLETED']);
const STATUS_LABEL = { [GROUP_TASK_STATUS.ACTIVE]: 'Active', [GROUP_TASK_STATUS.AWAITING_EVALUATION]: 'Awaiting Evaluation' };

export const isFinishedDue = (entry) => isDueDate(entry) && FINISHED.has(entry.details?.task_status);

export function taskStatusLabel(entry) {
  const status = entry.details?.task_status;
  return FINISHED.has(status) ? 'Completed' : (STATUS_LABEL[status] ?? String(status ?? '').replace(/_/g, ' '));
}

/**
 * Past its Due Date in Manila and still being worked on. Only an Active task counts, as on the Group Tasks
 * list: one awaiting its rating has been handed in.
 */
export const isOverdue = (entry, today = manilaToday()) =>
  isDueDate(entry) && entry.details?.task_status === GROUP_TASK_STATUS.ACTIVE && entry.manila_date < today;

/** The line a list shows: what it is, in words, then the task. */
export const dueLineText = (entry) => `${isOverdue(entry) ? 'Overdue' : 'Due'}: ${entry.title}`;

/** The extra text colour for a list line: red when overdue, quiet when finished. */
export const dueTextClass = (entry) =>
  isOverdue(entry) ? 'text-red-11' : isFinishedDue(entry) ? 'text-muted-foreground' : undefined;
