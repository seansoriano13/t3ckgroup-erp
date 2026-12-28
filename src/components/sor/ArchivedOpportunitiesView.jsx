import { useMemo } from "react";
import {
  SortHead,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useTableSort } from "@/hooks/useTableSort";
import { usePaging } from "@/hooks/usePaging";
import { TablePager } from "@/components/ui/TablePager";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Archive, ArchiveRestore } from "lucide-react";
import HighlightText from "../HighlightText";
import { sorCodeOf, matchesSorSearch } from "../../utils/sorCode";
import Spinner from "../ui/Spinner";
import QueryError from "../ui/QueryError";
import { opportunityService } from "../../services/opportunityService";
import { formatPHP } from "../../constants/sor";
import { listDate } from "../../utils/listDates";
import { formatManilaDateTime } from "../../lib/manilaDate";
import { Button } from "../ui/button";
import EmptyState from "../ui/EmptyState";
import { Tooltip } from "../ui/Tooltip";
import { STICKY_HEAD_STACK, STICKY_HEAD_FRAME, STICKY_HEAD_CONTAINER, STICKY_HEAD_CLASS } from "../ui/stickyTableHead";
import ClientLink from "../client/ClientLink";

const ARCHIVED_SORT = {
  number: (r) => sorCodeOf(r) || r.sales_reference,
  company: (r) => r.client_name,
  project: (r) => r.project_title,
  "deal-owner": (r) => r.deal_owner?.name,
  "expected-value": (r) => Number(r.expected_value),
  "archived-at": (r) => (r.archived_at ? new Date(r.archived_at).getTime() : null),
};

const openSor = (id) =>
  window.dispatchEvent(
    new CustomEvent("OPEN_ENTITY_DETAILS", { detail: { id, type: "OPPORTUNITY_QUICK_VIEW" } }),
  );

/**
 * Issue #1193 - the Archived tab: SORs put away from My work, the List and the Board. They still
 * count everywhere and still open; a Super Admin can un-archive. Nothing here is locked.
 */
export default function ArchivedOpportunitiesView({ isSuperAdmin, search = "" }) {
  const queryClient = useQueryClient();
  const { data: unsortedRows = [], isLoading, isError, refetch } = useQuery({
    queryKey: ["archivedOpportunities"],
    queryFn: () => opportunityService.getArchivedOpportunities(),
  });
  const searched = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? unsortedRows.filter((o) => matchesSorSearch(o, q)) : unsortedRows;
  }, [unsortedRows, search]);
  const { sorted, sort, toggle } = useTableSort(searched, ARCHIVED_SORT);
  // Paged like the List, so a long bin stays one screen of rows.
  const paging = usePaging(sorted);
  const rows = paging.rows;

  const unarchive = useMutation({
    mutationFn: (id) => opportunityService.setArchived(id, false),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["archivedOpportunities"] });
      queryClient.invalidateQueries({ queryKey: ["opportunities"] });
      toast.success("SOR un-archived.");
    },
    onError: (err) => toast.error(err.message),
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-2xl border border-border bg-card py-16 text-muted-foreground">
        <Spinner size="sm" />
        <span className="text-sm font-bold uppercase tracking-widest">Loading Archived...</span>
      </div>
    );
  }

  if (isError) {
    return <QueryError title="The Archived list could not be loaded." onRetry={refetch} />;
  }

  if (unsortedRows.length === 0) {
    return <EmptyState icon={Archive} title="Nothing archived" />;
  }

  return (
    <div className={STICKY_HEAD_STACK}>
      <div className={STICKY_HEAD_FRAME}>
        <Table tableId="archived-opportunities" stackOnPhone containerClassName={STICKY_HEAD_CONTAINER} className={STICKY_HEAD_CLASS}>
            <TableHeader>
              <TableRow>
                <SortHead id="number" sortKey="number" sort={sort} onSort={toggle} phone="title">Number</SortHead>
                <SortHead id="company" sortKey="company" sort={sort} onSort={toggle} phone="meta">Company</SortHead>
                <SortHead id="project" sortKey="project" sort={sort} onSort={toggle} phone="meta" className="md:max-lg:hidden">Project</SortHead>
                <SortHead id="deal-owner" sortKey="deal-owner" sort={sort} onSort={toggle} phone="hide" className="hidden lg:table-cell">Deal Owner</SortHead>
                <SortHead id="expected-value" sortKey="expected-value" sort={sort} onSort={toggle} className="text-right" phone="badge">Expected Value</SortHead>
                <SortHead id="archived-at" sortKey="archived-at" sort={sort} onSort={toggle} phone="hide" className="hidden lg:table-cell">Archived At</SortHead>
                <TableHead id="actions" className="text-right" phone="meta">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="p-0">
                    <EmptyState title="No archived SOR matches this search." className="py-10" />
                  </TableCell>
                </TableRow>
              )}
              {rows.map((row) => (
                <TableRow key={row.id} className="border-b border-border/50 last:border-0">
                  <TableCell className="font-mono text-xs">
                    <HighlightText text={sorCodeOf(row) || row.sales_reference} search={search} />
                  </TableCell>
                  <TableCell className="font-semibold">
                    <Tooltip content={row.client_name}>
                      <span className="block max-w-[14rem] truncate max-md:max-w-none">
                        <ClientLink companyId={row.client_company_id}>
                          <HighlightText text={row.client_name} search={search} />
                        </ClientLink>
                      </span>
                    </Tooltip>
                    {/* On a tablet the project sits under the company, so the row fits without scrolling sideways. */}
                    <span className="hidden max-w-[14rem] truncate text-xs font-normal text-muted-foreground md:max-lg:block" title={row.project_title}>
                      <HighlightText text={row.project_title} search={search} />
                    </span>
                  </TableCell>
                  <TableCell className="text-muted-foreground md:max-lg:hidden">
                    <HighlightText text={row.project_title} search={search} />
                  </TableCell>
                  <TableCell className="hidden text-xs font-semibold lg:table-cell">
                    <HighlightText text={row.deal_owner?.name} search={search} />
                  </TableCell>
                  <TableCell className="text-right font-bold">{formatPHP(row.expected_value)}</TableCell>
                  <TableCell
                    className="hidden whitespace-nowrap text-xs text-muted-foreground lg:table-cell"
                    title={row.archived_at ? formatManilaDateTime(row.archived_at) : undefined}
                  >
                    {listDate(row.archived_at)}
                  </TableCell>
                  <TableCell data-label="">
                    <div className="flex w-full items-center justify-end gap-1.5">
                      <Button type="button" variant="outline" size="sm" onClick={() => openSor(row.id)}>
                        Open
                      </Button>
                      {isSuperAdmin && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => unarchive.mutate(row.id)}
                          className="gap-1"
                        >
                          <ArchiveRestore size={12} /> Un-archive
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {paging.total > 0 && <TablePager {...paging} noun="archived SORs" />}
      </div>
    </div>
  );
}
