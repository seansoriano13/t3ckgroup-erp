import { Navigate } from "react-router";
import { useAuth } from "../../context/AuthContext";
import { APPROVAL_TYPE_LIST } from "./_components/approvalTypes";

/**
 * /approvals opens the Approval Center on All (#1513) for anyone who can be asked at an Approval type, and the
 * home page for everyone else.
 */
export default function ApprovalsRedirect() {
  const { user } = useAuth();
  const asked = APPROVAL_TYPE_LIST.some((def) => def.isApprover(user));
  return <Navigate to={asked ? "/approvals/all" : "/"} replace />;
}
