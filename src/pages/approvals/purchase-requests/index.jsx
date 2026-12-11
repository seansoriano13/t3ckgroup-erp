import ProtectedRoute from "../../../components/ProtectedRoute";
import { EngineQueue } from "../_components/EngineQueue";

/** Purchase Requests (#1513): the All page narrowed to Request approval, for the Request approver list. */
export default function PurchaseRequestApprovalsPage() {
  return (
    <ProtectedRoute>
      <EngineQueue typeKey="request_approval" />
    </ProtectedRoute>
  );
}
