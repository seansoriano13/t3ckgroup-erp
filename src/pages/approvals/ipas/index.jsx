import ProtectedRoute from "../../../components/ProtectedRoute";
import { IPAS_APPROVAL_TYPE_OF_SECTION } from "../../../constants/ipas";
import { EngineQueue } from "../_components/EngineQueue";

const IPAS_TYPE_KEYS = Object.values(IPAS_APPROVAL_TYPE_OF_SECTION);

/** IPAS Sign-offs (#247, #1518, #1519): the All page narrowed to the IPAS sections, Delivery and Filing. */
export default function IpasSignoffsPage() {
  return (
    <ProtectedRoute>
      <EngineQueue typeKeys={IPAS_TYPE_KEYS} />
    </ProtectedRoute>
  );
}
