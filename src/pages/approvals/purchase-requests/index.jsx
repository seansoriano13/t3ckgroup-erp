import ProtectedRoute from "../../../components/ProtectedRoute";
import { EngineQueue } from "../_components/EngineQueue";

/**
 * Purchase Requests in the Approval Center: the All page narrowed to Request approval (#1495, #1513, #1529), for
 * the people on the Request approver list. A request no longer waiting opens in its request window instead.
 */
export default function PurchaseRequestApprovalsPage() {
  return (
    <ProtectedRoute>
      <EngineQueue typeKey="request_approval" />
    </ProtectedRoute>
  );
}
