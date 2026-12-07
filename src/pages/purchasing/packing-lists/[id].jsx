import ProtectedRoute from "../../../components/ProtectedRoute";
import PageShell from "../../../components/ui/PageShell";
import PackingListsRetired from "../../../components/purchasing/PackingListsRetired";

/** #1539: Packing Lists are retired. An old link lands on one plain message. */
export default function PackingListRetiredRecordPage() {
  return (
    <ProtectedRoute>
      <PageShell title="Packing Lists" frame="narrow">
        <PackingListsRetired />
      </PageShell>
    </ProtectedRoute>
  );
}
