import ProtectedRoute from "../../../components/ProtectedRoute";
import { EngineQueue } from "../_components/EngineQueue";

/** Activities (#1515): the All page narrowed to Activities, for HR. */
export default function MeetingApprovalsPage() {
  return (
    <ProtectedRoute>
      <EngineQueue typeKey="activity" />
    </ProtectedRoute>
  );
}
