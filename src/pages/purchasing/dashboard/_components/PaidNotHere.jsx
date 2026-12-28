import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { PackageCheck, Search } from "lucide-react";

import HighlightText from "@/components/HighlightText";
import ExportButton from "@/components/purchasing/list/ExportButton";
import { IdentityCell } from "@/components/purchasing/list/IdentityCell";
import EmptyState from "@/components/ui/EmptyState";
import FilterBar from "@/components/ui/FilterBar";
import PageLoading from "@/components/ui/PageLoading";
import PageShell from "@/components/ui/PageShell";
import QueryError from "@/components/ui/QueryError";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TablePager } from "@/components/ui/TablePager";
import { usePaging } from "@/hooks/usePaging";
import { manilaToday } from "@/lib/manilaDate.js";
import { cn } from "@/lib/utils";
import { purchasingDashboardService } from "@/services/purchasingDashboardService";
import { daysPastLabel } from "@/utils/expectedArrival";
import { formatAmount } from "@/utils/ipas";
import { formatDay } from "@/utils/ipasPayments";
import {
  exportCells,
  exportHeader,
  lateDaysOf,
  matchesSearch,
  missingAmount,
  showsMoney,
  sorText,
  statusLabel,
  waitedLabel,
} from "@/utils/paidNotHere";

const HEAD = "whitespace-nowrap text-label font-bold uppercase tracking-wider";
/** Lines shown on a row before "+n more"; the export and the IPAS have them all. */
const LINES_SHOWN = 3;

function Missing({ lines, search }) {
  if (!lines.length) return <span className="text-muted-foreground">No item list on the IPAS</span>;
  return (
    <ul className="min-w-0 space-y-0.5">
      {lines.slice(0, LINES_SHOWN).map((line, index) => (
        <li key={line.line_id ?? index} className="break-words">
          <span className="font-semibold tabular-nums text-foreground">{missingAmount(line)}</span>{" "}
          <span className="text-muted-foreground">
            <HighlightText text={line.name ?? "Item"} search={search} />
          </span>
        </li>
      ))}
      {lines.length > LINES_SHOWN && <li className="text-muted-foreground">+{lines.length - LINES_SHOWN} more</li>}
    </ul>
  );
}

/**
 * Paid but not here (#2005): every open IPAS with a payment whose goods aren't all here, the longest
 * wait on top. The database picks the rows and leaves the amounts out for those who may not see them.
 * A row opens its IPAS. Nothing here changes a record.
 */
export default function PaidNotHere({ tabs }) {
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["purchasing-dashboard", "paid-not-here"],
    queryFn: () => purchasingDashboardService.paidNotHere(),
    refetchOnMount: "always",
  });
  const rows = useMemo(() => data ?? [], [data]);
  const visible = useMemo(() => rows.filter((row) => matchesSearch(row, search)), [rows, search]);
  const money = showsMoney(rows);
  const paging = usePaging(visible);
  const today = manilaToday();
  const open = (row) => navigate(`/purchasing/ipas/${encodeURIComponent(row.ipas_id)}`);

  const toolbar = rows.length > 0 && (
    <FilterBar
      search={{ value: search, onChange: setSearch, placeholder: "Search IPAS, PO or supplier" }}
      actions={<ExportButton name="paid-but-not-here" sheetName="Paid but not here" header={exportHeader(money)} rows={exportCells(visible, money)} />}
      hasActiveFilters={Boolean(search.trim())}
      onClearAll={() => setSearch("")}
    />
  );

  return (
    <PageShell title="Purchasing Dashboard" description="Orders we paid for that haven't all arrived. The longest wait is on top." tabs={tabs} toolbar={toolbar || undefined}>
      {isPending ? (
        <PageLoading label="Paid but not here" />
      ) : isError ? (
        <QueryError title="Paid but not here could not be loaded." onRetry={refetch} />
      ) : rows.length === 0 ? (
        <EmptyState icon={PackageCheck} title="Nothing paid is still on the way" description="An order shows here from its first payment until all its goods arrive." />
      ) : visible.length === 0 ? (
        <EmptyState icon={Search} title="No order matches" description="Change the search." />
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <Table tableId="paid-not-here" stackOnPhone>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead phone="title" className={HEAD}>Order</TableHead>
                <TableHead phone="badge" className={HEAD}>Waited</TableHead>
                <TableHead phone="meta" className={HEAD}>Expected</TableHead>
                <TableHead phone="meta" className={HEAD}>Missing</TableHead>
                {money && <TableHead phone="meta" className={cn(HEAD, "md:text-right")}>Paid</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {paging.rows.map((row) => {
                const late = lateDaysOf(row, today);
                const sors = sorText(row);
                return (
                  <TableRow
                    key={row.ipas_id}
                    tabIndex={0}
                    aria-label={`${row.ipas_number}, open`}
                    data-testid="paid-not-here-row"
                    onClick={() => open(row)}
                    onKeyDown={(event) => {
                      if ((event.key === "Enter" || event.key === " ") && event.target === event.currentTarget) {
                        event.preventDefault();
                        open(row);
                      }
                    }}
                    className={cn("cursor-pointer outline-none focus-visible:bg-muted", late > 0 && "bg-destructive/5 hover:bg-destructive/10")}
                  >
                    <IdentityCell reference={row.ipas_number} name={row.supplier ?? "No supplier"} search={search}>
                      <span className="mt-0.5 block text-[11px] text-muted-foreground">
                        <HighlightText text={[row.po_number, sors].filter(Boolean).join(" · ")} search={search} />
                      </span>
                    </IdentityCell>
                    <TableCell className="whitespace-nowrap align-top">
                      <span className="block text-sm font-semibold tabular-nums text-foreground">{waitedLabel(row.days_waited)}</span>
                      <span className="block text-[11px] text-muted-foreground max-lg:hidden">since {formatDay(row.first_paid_on)}</span>
                    </TableCell>
                    <TableCell className="align-top text-xs">
                      <div className="flex flex-col gap-0.5">
                        <span className={cn("whitespace-nowrap", late > 0 ? "font-semibold text-destructive" : row.expected_on ? "text-foreground" : "text-muted-foreground")}>
                          {row.expected_on ? formatDay(row.expected_on) : "No date"}
                        </span>
                        {late > 0 && <span className="whitespace-nowrap text-[11px] font-medium text-destructive">{daysPastLabel(late)}</span>}
                        <span className="text-[11px] text-muted-foreground">{statusLabel(row)}</span>
                      </div>
                    </TableCell>
                    <TableCell className="align-top text-xs lg:min-w-[14rem]">
                      <Missing lines={row.missing ?? []} search={search} />
                    </TableCell>
                    {money && (
                      <TableCell className="align-top text-xs tabular-nums md:text-right">
                        {row.paid_amount === null ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          <div className="flex flex-col md:items-end">
                            <span className="whitespace-nowrap font-semibold text-foreground">{formatAmount(row.paid_amount, row.currency)}</span>
                            {row.order_amount !== null && (
                              <span className="whitespace-nowrap text-[11px] text-muted-foreground">of {formatAmount(row.order_amount, row.currency)}</span>
                            )}
                          </div>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <TablePager {...paging} noun="orders" />
        </div>
      )}
    </PageShell>
  );
}
