import { useSearchParams } from "react-router";

import TabGroup from "@/components/ui/TabGroup";
import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import { useAccessOverview } from "@/components/access/useAccess";
import PersonAccess from "./PersonAccess";
import GroupAccess from "./GroupAccess";
import AccessHistory from "./AccessHistory";

const VIEWS = [
  { value: "person", label: "By person", Panel: PersonAccess },
  { value: "group", label: "By group", Panel: GroupAccess },
  { value: "history", label: "History", Panel: AccessHistory },
];

/** Settings > Access (#1836, spec #1830): who can open and do what. HR and Super Admins. */
export default function AccessSettings() {
  const [params, setParams] = useSearchParams();
  const { value: view, Panel } = VIEWS.find((v) => v.value === params.get("view")) ?? VIEWS[0];
  const overview = useAccessOverview();

  // The person or group picked stays in the address, so each view comes back to it.
  const choose = (next) =>
    setParams((prev) => { const p = new URLSearchParams(prev); p.set("view", next); return p; }, { replace: true });

  return (
    <div className="space-y-6" data-testid="access-settings">
      <TabGroup label="Access view" tabs={VIEWS.map(({ value, label }) => ({ value, label }))} activeTab={view} onChange={choose} />
      {overview.isLoading ? (
        <PageLoading label="access" />
      ) : overview.isError ? (
        <QueryError title="Access could not be loaded." onRetry={() => overview.refetch()} />
      ) : (
        <Panel overview={overview.data} />
      )}
    </div>
  );
}
