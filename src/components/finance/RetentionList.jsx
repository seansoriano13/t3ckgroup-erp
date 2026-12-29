import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { differenceInCalendarDays } from "date-fns";
import { PiggyBank } from "lucide-react";

import PageShell from "@/components/ui/PageShell";
import EmptyState from "@/components/ui/EmptyState";
import QueryError from "@/components/ui/QueryError";
import PageLoading from "@/components/ui/PageLoading";
import { Button } from "@/components/ui/button";
import SlideOver, { SlideOverBody } from "@/components/ui/SlideOver";
import { TablePager } from "@/components/ui/TablePager";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { IdentityCell } from "@/components/purchasing/list/IdentityCell";
import RetentionMoney from "@/components/sor/RetentionMoney";
import { usePaging } from "@/hooks/usePaging";
import { employeeService } from "@/services/employeeService";
import { retentionService } from "@/services/retentionService";
import { manilaToday } from "@/lib/manilaDate";
import { openRecordWindow } from "@/utils/recordLink";
import { formatSorDate, ymdToDate } from "@/utils/sorDate";
import { formatPesos } from "@/utils/opexReport";
import { pluralize } from "@/utils/plural";

const HEAD = "text-label font-bold uppercase tracking-wider";

/** How far off the date is, in words. */
function whenWords(releaseDate, today = manilaToday()) {
  const days = differenceInCalendarDays(ymdToDate(releaseDate), ymdToDate(today));
  if (days === 0) return "Today";
  const count = pluralize(Math.abs(days), "day");
  return days > 0 ? `In ${count}` : `${count} ago`;
}

const sorName = (row) => [row.client_name, row.project_title].filter(Boolean).join(" · ");

/**
 * Retention money still to collect (#1986), nearest date first. A row opens in a slide-over (`?record=`) with
 * who collects it and "Mark collected". `finance` shows every row with its amount; without it, only the rows the
 * reader is named to collect, and no amounts.
 */
export default function RetentionList({ finance = false }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const openId = searchParams.get("record");
  const { data: rows = [], isPending, isError, refetch } = useQuery({
    queryKey: ["retentionList", finance ? "all" : "mine"],
    queryFn: () => (finance ? retentionService.listToCollect() : retentionService.listMine()),
  });
  const { data: employees = [] } = useQuery({ queryKey: ["employees"], queryFn: () => employeeService.getAllEmployees() });
  const paging = usePaging(rows);
  const index = rows.findIndex((r) => r.opportunity_id === openId);
  const open = rows[index] ?? null;
  const ready = !isPending && !isError;

  const show = (id) =>
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (id) next.set("record", id);
        else next.delete("record");
        return next;
      },
      { replace: !id || !!openId },
    );

  return (
    <PageShell
      title="Retention money"
      description={finance ? "Money clients still hold, with the nearest date first." : "Retention money you are named to collect."}
    >
      {isPending && <PageLoading label="retention money" />}
      {isError && <QueryError title="The list could not be loaded." onRetry={refetch} />}
      {ready && openId && !open && (
        <p role="status" className="mb-3 text-sm text-muted-foreground">
          That SOR has no retention money left for you to collect.
        </p>
      )}
      {ready && rows.length === 0 && (
        <EmptyState
          icon={PiggyBank}
          title="Nothing to collect"
          description={finance ? "An SOR shows here once it has a Retention release date." : "An SOR shows here when you are named to collect its retention money."}
        />
      )}

      {ready && rows.length > 0 && (
        <div className="rounded-xl border border-border bg-card">
          <Table tableId="retention-money" stackOnPhone>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead phone="title" className={HEAD}>SOR</TableHead>
                <TableHead phone="meta" className={HEAD}>Can be collected</TableHead>
                {finance && <TableHead phone="meta" className={HEAD}>Who collects it</TableHead>}
                {finance && <TableHead phone="meta" className={`${HEAD} text-right`}>Still to come</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {paging.rows.map((row) => (
                <TableRow
                  key={row.opportunity_id}
                  tabIndex={0}
                  data-testid="retention-row"
                  onClick={() => show(row.opportunity_id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && e.target === e.currentTarget) {
                      e.preventDefault();
                      show(row.opportunity_id);
                    }
                  }}
                  className="cursor-pointer outline-none focus-visible:bg-muted"
                >
                  <IdentityCell reference={row.sales_reference} word={row.sales_reference ? undefined : "No Sales Reference"} name={sorName(row)} />
                  <TableCell className="text-xs">
                    <span className="block font-semibold text-foreground">{formatSorDate(row.release_date)}</span>
                    <span className="block text-muted-foreground">{whenWords(row.release_date)}</span>
                  </TableCell>
                  {finance && (
                    <TableCell className="text-xs">
                      {row.collector_id ? (
                        <span className="text-foreground">
                          {row.collector_name}
                          {row.collector_left && <span className="block font-semibold text-amber-12">No longer works here</span>}
                        </span>
                      ) : (
                        <span className="font-semibold text-amber-12">No one named</span>
                      )}
                    </TableCell>
                  )}
                  {finance && (
                    <TableCell className="text-right text-xs max-md:text-left">
                      {row.amount_left === null ? (
                        <span className="text-muted-foreground">Amount not recorded</span>
                      ) : (
                        <span className="font-mono tabular-nums">{formatPesos(Number(row.amount_left))}</span>
                      )}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <TablePager {...paging} noun="SORs" />
        </div>
      )}

      <SlideOver
        record={open}
        icon={PiggyBank}
        crumb="Retention money"
        identity={(row) => ({
          ref: row.sales_reference || "No Sales Reference",
          monoRef: !!row.sales_reference,
          title: row.project_title || row.client_name,
          subtitle: finance ? row.client_name : undefined,
        })}
        index={index}
        total={rows.length}
        onStep={(step) => show(rows[index + step].opportunity_id)}
        onClose={() => show(null)}
      >
        {(row) => (
          <SlideOverBody>
            <RetentionMoney opportunityId={row.opportunity_id} employees={employees} heading={false} />
            {/* Being named to collect does not open the SOR, so the button is only for those who may already. */}
            {(finance || row.can_open) && (
              <Button type="button" variant="outline" onClick={() => openRecordWindow({ id: row.opportunity_id, type: "OPPORTUNITY" })}>
                Open SOR
              </Button>
            )}
          </SlideOverBody>
        )}
      </SlideOver>
    </PageShell>
  );
}
