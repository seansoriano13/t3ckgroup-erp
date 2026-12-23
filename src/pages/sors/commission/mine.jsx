import { useSearchParams } from "react-router";
import ProtectedRoute from "../../../components/ProtectedRoute";
import PersonPage from "../../../components/sor/commission/PersonPage";

// The signed-in person's own commission (#1618), open to every employee. `?release=<id>` is where a
// release notice lands.
export default function MyCommissionPage() {
  const [params] = useSearchParams();
  return (
    <ProtectedRoute>
      <PersonPage releaseId={params.get("release")} />
    </ProtectedRoute>
  );
}
