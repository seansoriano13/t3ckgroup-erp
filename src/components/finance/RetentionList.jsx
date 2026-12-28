import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { differenceInCalendarDays } from "date-fns";
import { PiggyBank } from "lucide-react";

import PageShell from "@/components/ui/PageShell";
import EmptyState from "@/components/ui/EmptyState";
import QueryError from "@/components/ui/QueryError";
import PageLoading from "@/components/ui/PageLoading";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { TablePager } from "@/components/ui/TablePager";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { IdentityCell } from "@/components/purchasing/list/IdentityCell";
import RetentionMoney from "@/components/sor/RetentionMoney";
import { usePaging } from "@/hooks/usePaging";
import { employeeService } from "@/services/employeeService";
import { retentionService } from "@/services/retentionService";
import { openRecordWindow } from "@/utils/recordLink";
import { formatSorDate, ymdToDate } from "@/utils/sorDate";
import { formatPesos } from "@/utils/opexReport";

const HEAD = "text-label font-bold uppercase tracking-wider";

/** How far off the date is, in words. */
function whenWords(releaseDate, today = new Date()) {
  const days = differenceInCalendarDays(ymdToDate(releaseDate), today);
  if (days === 0) return "Today";
  const count = `${Math.abs(days)} ${Math.abs(days) === 1 ? "day" : "days"}`;
  return days > 0 ? `In ${count}` : `${count} ago`;
}

const sorName = (row) => [row.client_name, row.project_title].filter(Boolean).join(" · ");

/** Finance's list of retention money still to collect (#1986), nearest date first. A row opens who collects it. */
export default function RetentionList() {
  const [openId, setOpenId] = useState(null);
  const { data: rows = [], isPending, isError, refetch } = useQuery({
    queryKey: ["retentionList"],
    queryFn: () => retentionService.listToCollect(),
  });
  const { data: employees = [] } = useQuery({ queryKey: ["employees"], queryFn: () => employeeService.getAllEmployees() });
  const paging = usePaging(rows);
  const open = rows.find((r) => r.opportunity_id === openId) ?? null;

  return (
    <PageShell title="Retention money" description="Money clients still hold, with the nearest date first.">
      {isPending && <PageLoading label="retention money" />}
      {isError && <QueryError title="The list could not be loaded." onRetry={refetch} />}
      {!isPending && !isError && rows.length === 0 && (
        <EmptyState icon={PiggyBank} title="Nothing to collect" description="An SOR shows here once it has a Retention release date." />
      )}

      {!isPending && !isError && rows.length > 0 && (
        <div className="rounded-xl border border-border bg-card">
          <Table tableId="retention-money" stackOnPhone>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead phone="title" className={HEAD}>SOR</TableHead>
                <TableHead phone="meta" className={HEAD}>Can be collected</TableHead>
                <TableHead phone="meta" className={HEAD}>Who collects it</TableHead>
                <TableHead phone="meta" className={`${HEAD} text-right`}>Still to come</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paging.rows.map((row) => (
                <TableRow
                  key={row.opportunity_id}
                  tabIndex={0}
                  data-testid="retention-row"
                  onClick={() => setOpenId(row.opportunity_id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && e.target === e.currentTarget) {
                      e.preventDefault();
                      setOpenId(row.opportunity_id);
                    }
                  }}
                  className="cursor-pointer outline-none focus-visible:bg-muted"
                >
                  <IdentityCell reference={row.sales_reference} word={row.sales_reference ? undefined : "No Sales Reference"} name={sorName(row)} />
                  <TableCell className="text-xs">
                    <span className="block font-semibold text-foreground">{formatSorDate(row.release_date)}</span>
                    <span className="block text-muted-foreground">{whenWords(row.release_date)}</span>
                  </TableCell>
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
                  <TableCell className="text-right text-xs tabular-nums max-md:text-left">
                    {row.amount_left === null ? <span className="text-muted-foreground">Amount not recorded</span> : formatPesos(Number(row.amount_left))}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <TablePager {...paging} noun="SORs" />
        </div>
      )}

      <Dialog open={!!open} onOpenChange={(next) => !next && setOpenId(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
          {open && (
            <>
              <DialogHeader>
                <DialogTitle>Retention money{open.sales_reference ? ` · ${open.sales_reference}` : ""}</DialogTitle>
                <DialogDescription>{sorName(open)}</DialogDescription>
              </DialogHeader>
              <RetentionMoney opportunityId={open.opportunity_id} employees={employees} heading={false} />
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setOpenId(null);
                  openRecordWindow({ id: open.opportunity_id, type: "OPPORTUNITY" });
                }}
              >
                Open SOR
              </Button>
            </>
          )}
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
