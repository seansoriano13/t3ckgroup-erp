import ProtectedRoute from "../../../components/ProtectedRoute";
import { EngineQueue } from "../_components/EngineQueue";

/** Activities in the Approval Center: the All page narrowed to them (#1513, #1515, #1529). HR answers them. */
export default function MeetingApprovalsPage() {
  return (
    <ProtectedRoute>
      <EngineQueue typeKey="activity" />
    </ProtectedRoute>
  );
}
