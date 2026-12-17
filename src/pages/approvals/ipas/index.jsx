import ProtectedRoute from "../../../components/ProtectedRoute";
import { EngineQueue } from "../_components/EngineQueue";
import { IPAS_APPROVAL_TYPE_OF_SECTION } from "../../../constants/ipas";

// Every IPAS sign-off is an Approval type of its own (#1518, #1519).
const IPAS_APPROVAL_TYPE_KEYS = Object.values(IPAS_APPROVAL_TYPE_OF_SECTION);

/**
 * IPAS Sign-offs in the Approval Center: the All page narrowed to the IPAS types (#247, #1518, #1529), for the
 * people on a section's approval list. A row opens the IPAS.
 */
export default function IpasSignoffsPage() {
  return (
    <ProtectedRoute requireIpasApprover>
      <EngineQueue typeKeys={IPAS_APPROVAL_TYPE_KEYS} />
    </ProtectedRoute>
  );
}
