import { Navigate } from "react-router";
import { useAuth } from "../../context/AuthContext";
import { useMyApprovalTypes } from "../../components/approval/useApprovalEngine";

/**
 * /approvals: someone who can be asked at any Approval type lands on All (#1513); anyone else goes home.
 */
export default function ApprovalsRedirect() {
  const { user } = useAuth();
  const mine = useMyApprovalTypes(user);
  return <Navigate to={mine.length > 0 ? "/approvals/all" : "/"} replace />;
}
