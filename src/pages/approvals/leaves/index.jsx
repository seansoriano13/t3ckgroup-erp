import ProtectedRoute from "../../../components/ProtectedRoute";
import { EngineQueue } from "../_components/EngineQueue";
import { LEAVE_APPROVAL_TYPE_KEYS } from "../../../services/leaveApprovalEngine";
import { TIME_OFF_ROW_APPROVAL_TYPE_KEYS } from "../../../services/timeOffRowApprovalEngine";

// Time off, in the engine, is the three leave types and overtime and undertime (#1523, #1524).
const TIME_OFF_APPROVAL_TYPE_KEYS = [...LEAVE_APPROVAL_TYPE_KEYS, ...TIME_OFF_ROW_APPROVAL_TYPE_KEYS];

/**
 * Time Off & Overtime in the Approval Center: the All page narrowed to time off (#1513, #1529), for the head,
 * HR and whoever may manage leaves. A notification or an old link opens `?record=<id>`.
 */
export default function LeaveApprovalsPage() {
  return (
    <ProtectedRoute>
      <EngineQueue typeKeys={TIME_OFF_APPROVAL_TYPE_KEYS} />
    </ProtectedRoute>
  );
}
