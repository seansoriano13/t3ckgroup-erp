import { useParams } from "react-router";
import ProtectedRoute from "../../../components/ProtectedRoute";
import PersonPage from "../../../components/sor/commission/PersonPage";

// Anyone's commission page (#1618). The database refuses everyone but the full view and the person.
export default function PersonCommissionPage() {
  const { employeeId } = useParams();
  return (
    <ProtectedRoute>
      <PersonPage employeeId={employeeId} />
    </ProtectedRoute>
  );
}
