import { Navigate, useLocation } from "react-router";
import ProtectedRoute from "@/components/ProtectedRoute";
import PageShell from "@/components/ui/PageShell";

/**
 * HR Verifications now live on Task Approvals, beside the head's grade step.
 * Old links and bookmarks land there, keeping any ?record= and deep-link state.
 * Someone without HR access sees the same no-access screen as the other HR
 * pages instead of being sent on (#1321).
 */
export default function HrVerificationRedirect() {
  const location = useLocation();
  return (
    <ProtectedRoute requireHr>
      <PageShell title="HR Verifications">
        <Navigate to={`/approvals/tasks${location.search}`} state={location.state} replace />
      </PageShell>
    </ProtectedRoute>
  );
}
