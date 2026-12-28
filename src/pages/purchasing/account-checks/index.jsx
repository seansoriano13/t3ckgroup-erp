import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { ShieldCheck } from "lucide-react";

import ProtectedRoute from "@/components/ProtectedRoute";
import StatusBadge from "@/components/StatusBadge";
import EmptyState from "@/components/ui/EmptyState";
import PageLoading from "@/components/ui/PageLoading";
import PageShell from "@/components/ui/PageShell";
import QueryError from "@/components/ui/QueryError";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TablePager } from "@/components/ui/TablePager";
import { useAuth } from "@/context/AuthContext";
import { usePaging } from "@/hooks/usePaging";
import { ipasAccountCheckService } from "@/services/ipasAccountCheckService";
import { ACCOUNT_STATE_LABELS, ACCOUNT_STATE_THEMES } from "@/utils/ipasAccountCheck";
import { formatDay } from "@/utils/ipasPayments";
import { getPermissionContext } from "@/utils/permissions";

const HEAD = "text-label font-bold uppercase tracking-wider";

/** Who called whom and when, or why nobody had to. */
const callText = (row) => {
  if (row.grandfathered) return "Paid before account checks began";
  if (!row.called_on) return "Not called yet";
  return `${row.caller?.name ?? "Purchasing"} called ${row.spoke_to}, ${formatDay(row.called_on)} (number from: ${row.number_source})`;
};

const answerText = (row) => {
  if (row.status === "rejected") return row.rejecter?.name ? `Locked by ${row.rejecter.name}, ${formatDay(row.rejected_at)}` : "Locked";
  if (row.status === "confirmed" && !row.grandfathered) return `${row.confirmer?.name ?? "Finance"}, ${formatDay(row.confirmed_at)}`;
  return "—";
};

/** Purchasing > Account checks (#2003): every supplier account that was checked or is waiting, for those who pay. */
function AccountCheckList() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const context = getPermissionContext(user);
  const mayRead = context.isSuperAdmin || context.hasPurchasingFlow || context.hasFinanceFlow;
  const { data: rows = [], isPending, isError, refetch } = useQuery({
    queryKey: ["ipas", "account-checks"],
    queryFn: ipasAccountCheckService.list,
    enabled: mayRead,
  });
  const paging = usePaging(rows);
  const open = (row) => navigate(`/purchasing/ipas/${encodeURIComponent(row.ipas_id)}`);

  return (
    <PageShell title="Account checks" description="Supplier bank accounts that were checked or wait for a check, and who did it.">
      {!mayRead ? (
        <EmptyState icon={ShieldCheck} title="You don't have access to Account checks" description="Account checks are for Purchasing and Finance." />
      ) : isPending ? (
        <PageLoading label="account checks" />
      ) : isError ? (
        <QueryError title="Account checks could not be loaded." onRetry={refetch} />
      ) : rows.length === 0 ? (
        <EmptyState icon={ShieldCheck} title="No account checks yet" description="A new or changed supplier account shows here." />
      ) : (
        <div className="rounded-xl border border-border bg-card [&_thead_tr]:rounded-t-xl [&_th:first-child]:rounded-tl-xl [&_th:last-child]:rounded-tr-xl">
          <Table tableId="account-checks" resetAbove stackOnPhone>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead phone="title" className={HEAD}>Supplier</TableHead>
                <TableHead phone="meta" className={HEAD}>IPAS</TableHead>
                <TableHead phone="meta" className={HEAD}>Account</TableHead>
                <TableHead phone="meta" className={HEAD}>Call</TableHead>
                <TableHead phone="meta" className={HEAD}>Confirmed by</TableHead>
                <TableHead phone="badge" className={HEAD}>State</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paging.rows.map((row) => (
                <TableRow
                  key={row.id}
                  tabIndex={0}
                  data-testid="account-check-row"
                  onClick={() => open(row)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && e.target === e.currentTarget) open(row);
                  }}
                  className="cursor-pointer outline-none focus-visible:bg-muted"
                >
                  <TableCell className="text-[13px] font-medium">{row.ipas?.odoo_copy?.supplier?.name ?? "—"}</TableCell>
                  <TableCell className="whitespace-nowrap text-xs">{row.ipas?.number ?? "—"}</TableCell>
                  <TableCell className="whitespace-nowrap text-xs tabular-nums">Ending {row.account_last4}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{callText(row)}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{answerText(row)}</TableCell>
                  <TableCell>
                    <StatusBadge theme={ACCOUNT_STATE_THEMES[row.status]} label={ACCOUNT_STATE_LABELS[row.status]} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <TablePager {...paging} noun="accounts" />
        </div>
      )}
    </PageShell>
  );
}

export default function AccountChecksPage() {
  return (
    <ProtectedRoute>
      <AccountCheckList />
    </ProtectedRoute>
  );
}
