import { useMemo, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { useAuth } from "../../context/AuthContext";
import { Button } from "../ui/button";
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
import ComputationTab from "./commission/ComputationTab";
import ReleasesTab from "./commission/ReleasesTab";
import { getPermissionContext } from "../../utils/permissions";

const TABS = [
  { value: "pool", label: "Pool" },
  { value: "formula", label: "Formula" },
];

/**
 * The Commission page: the live Commission Pool (Pool tab) and the rules
 * that produce it (Formula tab) on one screen. `?tab=formula` opens the rules,
 * `?tab=computation` works out one commission by hand (the full view only),
 * `?tab=releases` the Release Conditions of the SORs (for those who see or tick them);
 * a SOR link arrives with `?record=<sor id>` and opens that SOR's
 * receipt on the Pool tab.
 *
 * The bare menu link takes a viewer with nothing to do here but read their own
 * amounts to their own commission page (#1618).
 */
export default function CommissionDashboardView() {
  const { user } = useAuth();
  const [params] = useSearchParams();
  // Decided on arrival: a link to a tab or a SOR stays, and so does moving around afterwards.
  const [linked] = useState(() => params.has("tab") || params.has("record"));
  if (!linked && !getPermissionContext(user).canSeeCommissionReleases) return <Navigate to="/sors/commission/mine" replace />;
  return <Dashboard />;
}

function Dashboard() {
  const [params, setParams] = useSearchParams();
  const access = useCommissionDashboard();
  const departments = useMemo(() => colourDepartments(access.dashboard?.departmentTotals), [access.dashboard]);

  const { canComputeCommission, canSeeCommissionReleases } = getPermissionContext(access.user);
  const tabs = [
    ...TABS,
    ...(canComputeCommission ? [{ value: "computation", label: "Computation", beta: true }] : []),
    ...(canSeeCommissionReleases ? [{ value: "releases", label: "Releases", beta: true }] : []),
  ];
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
  ) : tab === "computation" ? (
    <ComputationTab rates={access.rates} ratesLoading={access.ratesLoading} />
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
      title="Commission"
      description="How a signed contract becomes commission, and who it reaches. Always an estimate."
      action={
        <>
          <Button asChild variant="outline" size="sm">
            <Link to="/sors/commission/mine">My commission</Link>
          </Button>
          {(tab === "pool" || tab === "formula") && (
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
          )}
        </>
      }
      tabs={<TabGroup variant="underline" tabs={tabs} activeTab={tab} onChange={setTab} />}
    >
      {body}
    </PageShell>
  );
}
