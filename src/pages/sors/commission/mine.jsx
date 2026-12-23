import { useSearchParams } from "react-router";
import { Coins } from "lucide-react";
import ProtectedRoute from "../../../components/ProtectedRoute";
import ReleaseCard from "../../../components/sor/commission/ReleaseCard";
import EmptyState from "../../../components/ui/EmptyState";
import PageShell from "../../../components/ui/PageShell";

// The signed-in person's own commission (#1617), open to every employee with or without the
// Commission Dashboard in their menu. `?release=<id>` is where a release notice lands.
export default function MyCommissionPage() {
  const [params] = useSearchParams();
  const releaseId = params.get("release");
  return (
    <ProtectedRoute>
      <PageShell title="My commission" description="What was released to you.">
        {releaseId ? (
          <ReleaseCard releaseId={releaseId} />
        ) : (
          <EmptyState icon={Coins} title="Open a release from its notification" />
        )}
      </PageShell>
    </ProtectedRoute>
  );
}
