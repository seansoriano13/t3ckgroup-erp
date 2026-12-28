import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, Coins } from "lucide-react";
import { Table, TableBody, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { commissionService } from "../../../services/commissionService";
import { useAuth } from "../../../context/AuthContext";
import { getPermissionContext } from "../../../utils/permissions";
import { formatPHP } from "../../../constants/sor";
import { cn } from "@/lib/utils";
import { Button } from "../../ui/button";
import EmptyState from "../../ui/EmptyState";
import QueryError from "../../ui/QueryError";
import PageLoading from "../../ui/PageLoading";
import PageShell from "../../ui/PageShell";
import { Tooltip } from "../../ui/Tooltip";
import WarningLine from "../../ui/WarningLine";
import PersonPicker from "./PersonPicker";
import ReleaseCard from "./ReleaseCard";
import ShareRow from "./ShareRow";
import DepartmentTotals from "./DepartmentTotals";
import KpiScore from "./KpiScore";
import TaskSummary from "./TaskSummary";
import { Pager, Segmented } from "./parts";
import { paidIfRegular } from "./commissionView";
import { neverCame } from "./warrantyView";

const PAGE_SIZE = 10;

const DEPARTMENT_HINT = "The department's whole share of the pool, on the SORs listed here. Not what any one person gets.";

/** The total of each department the person has a share in, over these SORs. */
const departmentTotals = (rows) => {
  const totals = new Map();
  for (const d of rows.flatMap((row) => row.departments ?? [])) totals.set(d.name, (totals.get(d.name) ?? 0) + d.amount);
  return [...totals].map(([name, amount]) => ({ name, amount }));
};

/** What a row pays in all: the first part and the part kept back for the warranty (#1912), each after its own cuts. */
const paidOf = ({ amount, cut, warranty }) =>
  (cut ? cut.paid : warranty ? warranty.now : amount) + (warranty ? (warranty.cut ? warranty.cut.paid : warranty.comesBack) : 0);

/** The person's Commission Shares per SOR, Realized or Projected: their amounts and their department's total. */
function Shares({ data }) {
  const [scope, setScope] = useState("realized");
  const [page, setPage] = useState(0);
  const employeeId = data.isMine ? null : data.employee?.id;
  const { data: employment } = useQuery({
    queryKey: ["commissionPerson", employeeId, "employment"],
    queryFn: () => commissionService.getPersonEmployment(employeeId),
  });
  const rows = data[scope];
  const total = rows.reduce((sum, row) => sum + row.amount - neverCame(row.warranty), 0);
  const paid = rows.reduce((sum, row) => sum + paidOf(row), 0);
  const waits = rows.reduce((sum, row) => sum + (row.warranty?.state === "waiting" ? row.warranty.waits : 0), 0);
  const safePage = Math.min(page, Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1));

  return (
    <section aria-label="Commission Shares" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-foreground">Commission Shares</h2>
          <Tooltip content={`Live figures. A release fixes the amounts that are paid. ${paidIfRegular(data.isMine)}`}>
            <p tabIndex={0} className="w-fit rounded-sm text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
              An estimate · {formatPHP(total)} in all{rows.some((row) => row.cut || row.warranty?.cut) && `, ${formatPHP(paid)} after cuts`}{waits > 0 && `, of which ${formatPHP(waits)} waits for the warranty`}
            </p>
          </Tooltip>
          {employment && !employment.regular && (
            <WarningLine>
              {data.isMine ? "Your" : "Their"} employment status {employment.status ? `is ${employment.status}` : "is blank"}. {paidIfRegular(data.isMine)}
            </WarningLine>
          )}
        </div>
        <Segmented
          label="Scope"
          options={[
            { value: "realized", label: "Realized" },
            { value: "projected", label: "Projected" },
          ]}
          value={scope}
          onChange={(value) => {
            setScope(value);
            setPage(0);
          }}
        />
      </div>
      {data.charges?.map((charge, i) => (
        <p key={`${charge.caseId}-${i}`} role="status" className="text-xs break-words text-amber-11">
          {formatPHP(charge.amount)} will be taken from {data.isMine ? "your" : "their"} next release that has cuts, for a Negligence Case on {charge.sorNo}. {charge.reason}
        </p>
      ))}
      {data.unrated.length > 0 && (
        <p role="status" className="text-xs text-muted-foreground">
          Left out, with no Commission Rate on the Contract Date: {data.unrated.map((sor) => sor.sorCode).join(", ")}
        </p>
      )}
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No {scope === "realized" ? "Realized" : "Projected"} shares.</p>
      ) : (
        <>
          <Table stackOnPhone>
            <TableHeader>
              <TableRow>
                <TableHead phone="title">SOR</TableHead>
                <TableHead>Share</TableHead>
                <TableHead className="text-right" phone="hide">Contract Date</TableHead>
                <TableHead className="text-right" phone="badge">Amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE).map((row) => (
                <ShareRow key={row.id} row={row} employeeId={data.employee?.id} />
              ))}
            </TableBody>
          </Table>
          <Pager page={safePage} pageSize={PAGE_SIZE} total={rows.length} onPage={setPage} />
          <DepartmentTotals departments={departmentTotals(rows)} title={data.isMine ? "Your department" : "Their department"} hint={DEPARTMENT_HINT} />
        </>
      )}
    </section>
  );
}

/** One release's card; the one a notification points at is marked and scrolled to. */
function Release({ releaseId, employeeId, linked }) {
  const ref = useRef(null);
  useEffect(() => {
    if (linked) ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [linked]);
  return (
    <div ref={ref} data-testid={`release-${releaseId}`} aria-current={linked ? "true" : undefined} className={cn(linked && "rounded-lg ring-2 ring-ring")}>
      <ReleaseCard releaseId={releaseId} employeeId={employeeId} />
    </div>
  );
}

/**
 * One person's commission (#1618): their releases and confirmations, their shares per SOR and a task
 * summary. Their own unless `employeeId` names someone, which the database allows to the full view
 * only. `releaseId` is the release a notification points at.
 */
export default function PersonPage({ employeeId = null, releaseId = null }) {
  const { user } = useAuth();
  const { data, error, isLoading, refetch } = useQuery({
    queryKey: ["commissionPerson", employeeId],
    queryFn: () => commissionService.getPerson(employeeId),
    refetchOnMount: "always",
    retry: false,
  });
  const context = getPermissionContext(user);
  const name = data && !data.isMine ? data.employee?.name : null;
  const released = data?.releases.map((r) => r.id) ?? [];
  // A head's people are on the Pool tab, so they get the way there.
  const isHead = data?.isMine && [...data.realized, ...data.projected].some((row) => row.departments?.some((d) => d.isHead));
  // A linked release they have no amount on still opens, and says so.
  const cards = releaseId && !released.includes(releaseId) ? [releaseId, ...released] : released;

  return (
    <PageShell
      title={name ? `${name}'s commission` : "My commission"}
      description="Releases, Commission Shares, KPI Score and tasks."
      action={
        <>
          {data?.fullView && <PersonPicker />}
          {name && (
            <Button asChild variant="outline" size="sm">
              <Link to="/sors/commission/mine">My commission</Link>
            </Button>
          )}
          <Button asChild variant="outline" size="sm">
            {data?.fullView || isHead || context.canSeeCommissionReleases || context.hasSalesFlow ? (
              <Link to="/sors/commission?tab=pool">All commissions</Link>
            ) : (
              <Link to="/sors/commission?tab=projects">Won projects</Link>
            )}
          </Button>
        </>
      }
    >
      {isLoading ? (
        <PageLoading />
      ) : error ? (
        // The database's own words, only when it says this person may not see the page or is not there.
        ["42501", "P0002"].includes(error.code) ? (
          <EmptyState icon={AlertCircle} title="Couldn't load this page" description={error.message} />
        ) : (
          <QueryError title="Couldn't load this page" onRetry={refetch} />
        )
      ) : data ? (
        <div className="space-y-8">
          <section aria-label="Releases" className="space-y-3">
            <h2 className="text-sm font-semibold text-foreground">Releases</h2>
            {cards.length === 0 ? (
              <EmptyState icon={Coins} title={name ? "Nothing released to them yet" : "Nothing released to you yet"} />
            ) : (
              cards.map((id) => <Release key={id} releaseId={id} employeeId={data.isMine ? null : employeeId} linked={id === releaseId} />)
            )}
          </section>
          <Shares key={employeeId ?? "mine"} data={data} />
          <KpiScore key={`kpi-${employeeId ?? "mine"}`} employeeId={data.isMine ? null : employeeId} listLink />
          <TaskSummary key={`tasks-${employeeId ?? "mine"}`} employeeId={data.isMine ? null : employeeId} name={name} />
        </div>
      ) : null}
    </PageShell>
  );
}
