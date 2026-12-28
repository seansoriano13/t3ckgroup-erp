import { useMemo } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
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
import SalesTarget from "./commission/SalesTarget";
import ScoresTab from "./commission/ScoresTab";
import WonProjectsTab from "./commission/WonProjectsTab";
import { getPermissionContext } from "../../utils/permissions";
import { kpiScoreService } from "../../services/kpiScoreService";

const PROJECTS = { value: "projects", label: "Projects", beta: true };
const POOL = { value: "pool", label: "Pool" };
const FORMULA = { value: "formula", label: "Formula" };

/**
 * The Commission page: the live Commission Pool (Pool tab) and the rules
 * that produce it (Formula tab) on one screen, open to every employee. `?tab=projects` lists the won
 * projects (#1905), `?tab=formula` opens the rules,
 * `?tab=computation` works out one commission by hand (the full view only),
 * `?tab=releases` the Release Conditions of the SORs (for those who see or tick them),
 * `?tab=scores` the KPI Scores (the full view, HR and heads);
 * a line above the first two says how far the yearly sales target is, to Sales and the full view (#1911);
 * a SOR link arrives with `?record=<sor id>` and opens that SOR's
 * receipt on the Pool tab.
 *
 * The bare menu link opens the first tab: the Pool for those who run the releases, the won projects for
 * everyone else, with My commission one press away.
 */
export default function CommissionDashboardView() {
  const [params, setParams] = useSearchParams();
  const access = useCommissionDashboard();
  const departments = useMemo(() => colourDepartments(access.dashboard?.departmentTotals), [access.dashboard]);

  const { canComputeCommission, canSeeCommissionReleases } = getPermissionContext(access.user);
  const tabs = [
    ...(canSeeCommissionReleases ? [POOL, PROJECTS] : [PROJECTS, POOL]),
    FORMULA,
    ...(canComputeCommission ? [{ value: "computation", label: "Computation", beta: true }] : []),
    ...(canSeeCommissionReleases ? [{ value: "releases", label: "Releases", beta: true }] : []),
  ];
  const asked = params.get("tab");
  // The database knows who heads people. A link to the tab opens it at once, and it says so if they may not.
  const { data: scores } = useQuery({ queryKey: ["commissionKpiAccess"], queryFn: () => kpiScoreService.getAccess() });
  if (scores || asked === "scores") tabs.push({ value: "scores", label: "Scores", beta: true });
  const first = tabs[0].value;
  const tab = params.get("record") ? "pool" : tabs.some((t) => t.value === asked) ? asked : first;
  const setTab = (value) => {
    const next = new URLSearchParams(params);
    if (value === first) next.delete("tab");
    else next.set("tab", value);
    setParams(next, { replace: true });
  };

  const body = tab === "projects" ? (
    <WonProjectsTab />
  ) : tab === "releases" ? (
    <ReleasesTab />
  ) : tab === "scores" ? (
    <ScoresTab />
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
      {(tab === "projects" || tab === "pool") && <SalesTarget />}
      {body}
    </PageShell>
  );
}
