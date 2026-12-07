import ProtectedRoute from "../../../components/ProtectedRoute";
import { EngineQueue } from "../_components/EngineQueue";

/**
 * All (#1513, spec #1508): every Live Approval waiting for the signed-in person in one list, where the
 * Approval Center opens. Someone with nothing to approve is told the page is not for them.
 */
export default function AllApprovalsPage() {
  return (
    <ProtectedRoute>
      <EngineQueue />
    </ProtectedRoute>
  );
}
