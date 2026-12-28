import { MEETING_STATUS_LABEL } from '@/services/meetingRequestService';
import { isDueDate, isFinishedDue, taskStatusLabel } from './dueDate.js';

const ENTRY_STATUS_LABEL = { APPROVED: 'Approved', PENDING: 'Pending' };
// The same colours My Activities gives an Activity's status.
const MEETING_THEME = { PENDING_HEAD: 'amber', PENDING_HR: 'amber', DECLINED: 'red' };

/**
 * The status an entry's detail panel shows as its header badge (#1675): an Activity's stage, or the Approved /
 * Pending of Time Off and Overtime, or a Group Task's status on its Due Date. `null` for an entry that has no status of its own (an SOR date, a holiday).
 */
export function entryStatus(entry) {
  if (!entry || entry.kind === 'SOR_DATE' || entry.kind === 'HOLIDAY' || entry.kind === 'IPAS_ARRIVAL') return null;
  if (isDueDate(entry)) {
    return { status: entry.details?.task_status, label: taskStatusLabel(entry), theme: isFinishedDue(entry) ? 'green' : 'blue' };
  }
  if (entry.kind === 'MEETING') {
    const stage = entry.details?.stage;
    return stage ? { status: stage, label: MEETING_STATUS_LABEL[stage] ?? stage, theme: MEETING_THEME[stage] } : null;
  }
  return entry.status ? { status: entry.status, label: ENTRY_STATUS_LABEL[entry.status] ?? entry.status } : null;
}
