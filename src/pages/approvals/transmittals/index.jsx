import ProtectedRoute from "../../../components/ProtectedRoute";
import { EngineQueue } from "../_components/EngineQueue";

/**
 * Transmittals (#254, #1520): the All page narrowed to the Transmittal, every step that waits for the person
 * (warehouse, technical, Check by). A row opens the slip, where its plates are signed.
 */
export default function TransmittalCheckByPage() {
  return (
    <ProtectedRoute>
      <EngineQueue typeKey="transmittal" />
    </ProtectedRoute>
  );
}
