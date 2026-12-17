import ProtectedRoute from "../../../components/ProtectedRoute";
import { EngineQueue } from "../_components/EngineQueue";

/**
 * Transmittals in the Approval Center: the All page narrowed to the Transmittal (#254, #1520, #1529). Every step
 * that waits for the person is here, not only Check by. A row opens the slip.
 */
export default function TransmittalCheckByPage() {
  return (
    <ProtectedRoute>
      <EngineQueue typeKey="transmittal" />
    </ProtectedRoute>
  );
}
