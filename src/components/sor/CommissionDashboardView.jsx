import { useMemo } from "react";
import { useSearchParams } from "react-router";
import PageShell from "../ui/PageShell";
import TabGroup from "../ui/TabGroup";
import { AlertCircle } from "lucide-react";
import Spinner from "../ui/Spinner";
import EmptyState from "../ui/EmptyState";
import { colourDepartments } from "./commission/commissionView";
import { useCommissionDashboard } from "./commission/useCommissionDashboard";
import { PeriodField, Segmented } from "./commission/parts";
import PoolTab from "./commission/PoolTab";
import FormulaTab from "./commission/FormulaTab";
import ReleasesTab from "./commission/ReleasesTab";
import { getPermissionContext } from "../../utils/permissions";

const TABS = [
  { value: "pool", label: "Pool" },
  { value: "formula", label: "Formula" },
];

/**
 * The Commission Dashboard: the live Commission Pool (Pool tab) and the rules
 * that produce it (Formula tab) on one screen. `?tab=formula` opens the rules,
 * `?tab=releases` the Release Conditions of the SORs (for those who see or tick them);
 * a SOR link arrives with `?record=<sor id>` and opens that SOR's
 * receipt on the Pool tab.
 */
export default function CommissionDashboardView() {
  const [params, setParams] = useSearchParams();
  const access = useCommissionDashboard();
  const departments = useMemo(() => colourDepartments(access.dashboard?.departmentTotals), [access.dashboard]);

  const tabs = getPermissionContext(access.user).canSeeCommissionReleases ? [...TABS, { value: "releases", label: "Releases" }] : TABS;
  const asked = params.get("tab");
  const tab = params.get("record") || !tabs.some((t) => t.value === asked) ? "pool" : asked;
  const setTab = (value) => {
    const next = new URLSearchParams(params);
    if (value === "pool") next.delete("tab");
    else next.set("tab", value);
    setParams(next, { replace: true });
  };

  const body = tab === "releases" ? (
    <ReleasesTab />
  ) : access.isLoading ? (
    <div className="flex h-64 flex-col items-center justify-center gap-3">
      <Spinner size="lg" />
      <p className="text-sm text-muted-foreground">Adding up the Commission Pool…</p>
    </div>
  ) : access.error ? (
    <EmptyState icon={AlertCircle} title="Couldn't load the Commission Pool" description={access.error.message} />
  ) : tab === "pool" ? (
    <PoolTab access={{ ...access, dashboard: access.dashboard ?? {} }} departments={departments} />
  ) : (
    <FormulaTab access={{ ...access, dashboard: access.dashboard ?? {} }} departments={departments} />
  );

  return (
    <PageShell
      title="Commission Dashboard"
      description="How a signed contract becomes commission, and who it reaches. Always an estimate."
      action={
        tab === "releases" ? null : (
        <>
          <Segmented
            label="Scope"
            options={[
              { value: "REALIZED", label: "Realized" },
              { value: "FORECAST", label: "Projected" },
            ]}
            value={access.scope}
            onChange={access.setScope}
          />
          <PeriodField value={access.datePreset} onChange={access.setDatePreset} />
        </>
        )
      }
      tabs={<TabGroup variant="underline" tabs={tabs} activeTab={tab} onChange={setTab} />}
    >
      {body}
    </PageShell>
  );
}
