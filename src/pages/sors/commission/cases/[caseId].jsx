import { useParams } from "react-router";
import ProtectedRoute from "../../../../components/ProtectedRoute";
import NegligenceCase from "../../../../components/sor/commission/negligence/NegligenceCase";
import PageShell from "../../../../components/ui/PageShell";

// One Negligence Case (#1909), where its notices and the Approval Center lead: the person named and HR may not
// be able to open the SOR. The database answers "not found" to anyone who may not read it.
export default function NegligenceCasePage() {
  const { caseId } = useParams();
  return (
    <ProtectedRoute>
      <PageShell title="Negligence Case" frame="narrow">
        <NegligenceCase key={caseId} caseId={caseId} />
      </PageShell>
    </ProtectedRoute>
  );
}
