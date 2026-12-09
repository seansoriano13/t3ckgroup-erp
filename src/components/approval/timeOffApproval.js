import { LEAVE_APPROVAL_TYPE } from "@/services/leaveApprovalEngine";
import { TIME_OFF_ROW_APPROVAL_TYPE } from "@/services/timeOffRowApprovalEngine";

/** The engine type and record id of a Leaves Manager request: a leave group, or one overtime or undertime row. */
export function timeOffApprovalOf(request) {
  if (!request) return null;
  const byType = { SIL: LEAVE_APPROVAL_TYPE.sil_leaves, LWOP: LEAVE_APPROVAL_TYPE.lwop_leaves, OFFSET: LEAVE_APPROVAL_TYPE.offset_leaves };
  if (byType[request.type]) return request.leave_group_id ? { type: byType[request.type], recordId: request.leave_group_id } : null;
  if (request.type === "OVERTIME") return { type: TIME_OFF_ROW_APPROVAL_TYPE.overtime_requests, recordId: request.id };
  if (request.type === "UNDERTIME") return { type: TIME_OFF_ROW_APPROVAL_TYPE.undertime_requests, recordId: request.id };
  return null;
}
