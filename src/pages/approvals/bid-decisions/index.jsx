import ProtectedRoute from "../../../components/ProtectedRoute";
import { EngineQueue } from "../_components/EngineQueue";

/**
 * Bid Decisions (#320, #1516): the All page narrowed to the Bid Decision. A row opens the Costing Matrix, where
 * Go, No-go or Revise is decided with the figures in view.
 */
export default function BidDecisionsPage() {
  return (
    <ProtectedRoute>
      <EngineQueue typeKey="bid_decision" />
    </ProtectedRoute>
  );
}
