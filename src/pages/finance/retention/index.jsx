import ProtectedRoute from "../../../components/ProtectedRoute";
import RetentionList from "../../../components/finance/RetentionList";
import { useAuth } from "../../../context/AuthContext";
import { getPermissionContext } from "../../../utils/permissions";

/**
 * Retention money still to collect (#1986). Finance access and Super Admins see all of it; anyone else sees only
 * what they are named to collect, without amounts. The database decides both.
 */
export default function RetentionPage() {
  const { user } = useAuth();
  const { isSuperAdmin, canViewFinance } = getPermissionContext(user);
  return (
    <ProtectedRoute>
      <RetentionList finance={isSuperAdmin || canViewFinance} />
    </ProtectedRoute>
  );
}
