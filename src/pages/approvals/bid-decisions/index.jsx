import ProtectedRoute from "../../../components/ProtectedRoute";
import { EngineQueue } from "../_components/EngineQueue";

/**
 * Bid Decisions in the Approval Center: the All page narrowed to the Bid Decision (#320, #1516, #1529), for
 * Super Admins and the Final Acquire list. A row opens the Costing Matrix.
 */
export default function BidDecisionsPage() {
  return (
    <ProtectedRoute>
      <EngineQueue typeKey="bid_decision" />
    </ProtectedRoute>
  );
}
