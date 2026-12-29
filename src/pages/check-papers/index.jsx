import { useLocation } from "react-router";
import SupplierPaperCheck from "@/components/paper-check/SupplierPaperCheck";
import PageShell from "@/components/ui/PageShell";

// Public: no login. The token sits in the fragment (/check-papers#<token>), so it reaches no
// server log or error tracker.
export default function CheckPapersPage() {
  const { hash } = useLocation();
  const token = hash.slice(1);
  return (
    <PageShell hideHeader frame="narrow">
      <SupplierPaperCheck key={token} token={token} />
    </PageShell>
  );
}
