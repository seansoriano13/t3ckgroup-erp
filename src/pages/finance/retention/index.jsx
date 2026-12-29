import { Navigate } from "react-router";

import ProtectedRoute from "../../../components/ProtectedRoute";
import RetentionList from "../../../components/finance/RetentionList";
import { useAuth } from "../../../context/AuthContext";
import { getPermissionContext } from "../../../utils/permissions";

/** Retention money still to collect (#1986). Finance access and Super Admins; the database refuses everyone else. */
export default function RetentionPage() {
  const { user } = useAuth();
  const { isSuperAdmin, canViewFinance } = getPermissionContext(user);
  if (user && !(isSuperAdmin || canViewFinance)) return <Navigate to="/" replace />;
  return (
    <ProtectedRoute>
      <RetentionList />
    </ProtectedRoute>
  );
}
