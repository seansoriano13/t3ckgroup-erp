import { Navigate } from "react-router";
import { useAuth } from "../../context/AuthContext";
import { userIsRequestApprover } from "../../utils/permissions";
import { useLiveApprovalTypes } from "../../components/approval/useApprovalEngine";

/**
 * Smart redirect shim for /approvals.
 * Forwards users to the primary queue they have permission to access.
 */
export default function ApprovalsRedirect() {
  const { user } = useAuth();
  // Someone who can be asked at an engine type lands on All once that type is Live (#1513).
  const { live, isLoading } = useLiveApprovalTypes(user);
  if (isLoading) return null;
  if (live.length > 0) return <Navigate to="/approvals/all" replace />;
  const isSuperAdmin = !!(user?.is_super_admin || user?.isSuperAdmin);
  const isHead = !!(user?.is_head || user?.isHead);
  const isHr = !!(user?.is_hr || user?.isHr);
  const isIpasApprover = !!(user?.is_ipas_approver || user?.isIpasApprover);
  const isFinalAcquire = !!(user?.is_final_acquire || user?.isFinalAcquire);

  if (isSuperAdmin || isHead || isHr) {
    return <Navigate to="/approvals/tasks" replace />;
  }

  // Someone whose only queue is IPAS goes straight to it (#247).
  if (isIpasApprover) {
    return <Navigate to="/approvals/ipas" replace />;
  }

  // On the Final Acquire list, whose only queue is Bid Decisions (#320).
  if (isFinalAcquire) {
    return <Navigate to="/approvals/bid-decisions" replace />;
  }

  // On the Purchase Request approver list (spec #1493), whose only queue is Purchase Requests.
  if (userIsRequestApprover(user)) {
    return <Navigate to="/approvals/purchase-requests" replace />;
  }

  return <Navigate to="/" replace />;
}
