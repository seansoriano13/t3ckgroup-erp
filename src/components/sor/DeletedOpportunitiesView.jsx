import { useMemo, useState } from "react";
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
import { Trash2, RotateCcw, AlertTriangle } from "lucide-react";
import HighlightText from "../HighlightText";
import { sorCodeOf, matchesSorSearch } from "../../utils/sorCode";
import Spinner from "../ui/Spinner";
import QueryError from "../ui/QueryError";
import EmptyState from "../ui/EmptyState";
import Avatar from "../Avatar";
import { opportunityService } from "../../services/opportunityService";
import { listDate } from "../../utils/listDates";
import { formatManilaDateTime } from "../../lib/manilaDate";
import { formatPHP } from "../../constants/sor";
import { confirmActionToast } from "../ui/CustomToast";
import { Button } from "../ui/button";
import { Tooltip } from "../ui/Tooltip";
import { STICKY_HEAD_STACK, STICKY_HEAD_FRAME, STICKY_HEAD_CONTAINER, STICKY_HEAD_CLASS } from "../ui/stickyTableHead";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { FieldBox } from "@/components/ui/FieldBox";

function formatWhen(iso) {
  if (!iso) return "Deleted before this was recorded";
  return formatManilaDateTime(iso);
}

/**
 * Issue #206 — the Deleted view: who deleted what, when, with a restore for
 * a Super Admin or the SOR's own Deal Owner, and a guarded permanent delete
 * for a Super Admin only. Nothing here is purged on a timer — a row stays
 * until someone explicitly destroys it.
 */
const DELETED_SORT = {
  number: (r) => sorCodeOf(r) || r.sales_reference,
  company: (r) => r.client_name,
  project: (r) => r.project_title,
  "deal-owner": (r) => r.deal_owner?.name,
  "expected-value": (r) => Number(r.expected_value),
  "deleted-by": (r) => r.deleted_by_employee?.name,
  "deleted-at": (r) => (r.deleted_at ? new Date(r.deleted_at).getTime() : null),
};

export default function DeletedOpportunitiesView({ currentUserId, isSuperAdmin, search = "" }) {
  const queryClient = useQueryClient();
  const [purgeTarget, setPurgeTarget] = useState(null);
  const [confirmText, setConfirmText] = useState("");

  const { data: unsortedRows = [], isLoading, isError, refetch } = useQuery({
    queryKey: ["deletedOpportunities", currentUserId, isSuperAdmin],
    queryFn: () => opportunityService.getDeletedOpportunities(currentUserId, { isSuperAdmin }),
    enabled: Boolean(currentUserId),
  });
  // Same fields as the main register's search box.
  const searched = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return unsortedRows;
    return unsortedRows.filter((o) => matchesSorSearch(o, q));
  }, [unsortedRows, search]);
  const { sorted, sort, toggle } = useTableSort(searched, DELETED_SORT);
  // Paged like the List, so a long bin stays one screen of rows.
  const paging = usePaging(sorted);
  const rows = paging.rows;

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["deletedOpportunities"] });
    queryClient.invalidateQueries({ queryKey: ["opportunities"] });
    // M3: a restored SOR counts in the Commission Dashboard again.
    queryClient.invalidateQueries({ queryKey: ["commissionDashboard"] });
  };

  const restoreMutation = useMutation({
    mutationFn: (id) => opportunityService.restoreOpportunity(id, currentUserId),
    onSuccess: () => {
      invalidate();
      toast.success("SOR restored.");
    },
    onError: (err) => toast.error(err.message),
  });

  const purgeMutation = useMutation({
    mutationFn: () => opportunityService.purgeOpportunity(purgeTarget.id, confirmText.trim(), currentUserId),
    onSuccess: () => {
      invalidate();
      toast.success("SOR permanently deleted.");
      setPurgeTarget(null);
      setConfirmText("");
    },
    onError: (err) => toast.error(err.message),
  });

  const handleRestore = (row) => {
    confirmActionToast(
      "Restore this SOR?",
      `${row.client_name} — ${row.project_title} moves back into the live register. Its Purchase Request, if it has one, carries on where it stopped.`,
      "Restore",
      "warning",
      () => restoreMutation.mutate(row.id),
    );
  };

  const expectedConfirmText = purgeTarget?.sales_reference || purgeTarget?.client_name || "";

  if (isLoading) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-2xl border border-border bg-card py-16 text-muted-foreground">
        <Spinner size="sm" />
        <span className="text-sm font-bold uppercase tracking-widest">Loading Deleted…</span>
      </div>
    );
  }

  if (isError) {
    return <QueryError title="The Deleted list could not be loaded." onRetry={refetch} />;
  }

  if (unsortedRows.length === 0) {
    return (
      <EmptyState
        icon={Trash2}
        title="Nothing deleted"
        description={isSuperAdmin ? "No SOR has been deleted." : "None of your SORs have been deleted."}
      />
    );
  }

  return (
    <div className={STICKY_HEAD_STACK}>
    <div className={STICKY_HEAD_FRAME}>
        <Table tableId="deleted-opportunities" stackOnPhone containerClassName={STICKY_HEAD_CONTAINER} className={STICKY_HEAD_CLASS}>
          <TableHeader>
            <TableRow>
              <SortHead id="number" sortKey="number" sort={sort} onSort={toggle} phone="title">Number</SortHead>
              <SortHead id="company" sortKey="company" sort={sort} onSort={toggle} phone="meta">Company</SortHead>
              <SortHead id="project" sortKey="project" sort={sort} onSort={toggle} phone="meta" className="md:max-lg:hidden">Project</SortHead>
              <SortHead id="deal-owner" sortKey="deal-owner" sort={sort} onSort={toggle} phone="hide" className="hidden lg:table-cell">Deal Owner</SortHead>
              <SortHead id="expected-value" sortKey="expected-value" sort={sort} onSort={toggle} className="text-right" phone="badge">Expected Value</SortHead>
              <SortHead id="deleted-by" sortKey="deleted-by" sort={sort} onSort={toggle} phone="hide" className="hidden lg:table-cell">Deleted By</SortHead>
              <SortHead id="deleted-at" sortKey="deleted-at" sort={sort} onSort={toggle} phone="hide" className="hidden lg:table-cell">Deleted At</SortHead>
              <TableHead id="actions" className="text-right" phone="meta">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={8} className="p-0">
                  <EmptyState title="No deleted SOR matches this search." className="py-10" />
                </TableCell>
              </TableRow>
            )}
            {rows.map((row) => {
              const canRestore = isSuperAdmin || row.deal_owner_id === currentUserId;
              return (
                <TableRow key={row.id} className="border-b border-border/50 last:border-0">
                  <TableCell className="font-mono text-xs">
                    <HighlightText text={sorCodeOf(row) || row.sales_reference} search={search} />
                    {sorCodeOf(row) && row.sales_reference ? (
                      <div className="font-sans text-[11px] text-muted-foreground"><HighlightText text={row.sales_reference} search={search} /></div>
                    ) : null}
                  </TableCell>
                  <TableCell className="font-semibold">
                    <Tooltip content={row.client_name}>
                      <span className="block max-w-[14rem] truncate max-md:max-w-none">
                        <HighlightText text={row.client_name} search={search} />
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
                  <TableCell className="hidden lg:table-cell">
                    {row.deleted_by_employee ? (
                      <span className="inline-flex items-center gap-1.5">
                        <Avatar employeeId={row.deleted_by_employee.id} name={row.deleted_by_employee.name} src={row.deleted_by_employee.avatar_path} size="xs" />
                        <span className="text-xs font-semibold">{row.deleted_by_employee.name}</span>
                      </span>
                    ) : (
                      <span className="text-xs italic text-muted-foreground/60">Unknown</span>
                    )}
                  </TableCell>
                  <TableCell className="hidden whitespace-nowrap text-xs text-muted-foreground lg:table-cell" title={formatWhen(row.deleted_at)}>
                    {row.deleted_at ? listDate(row.deleted_at) : formatWhen(row.deleted_at)}
                  </TableCell>
                  <TableCell data-label="">
                    <div className="flex w-full items-center justify-end gap-1.5">
                      {canRestore && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => handleRestore(row)}
                          title="Restore"
                          className="gap-1"
                        >
                          <RotateCcw size={12} /> Restore
                        </Button>
                      )}
                      {isSuperAdmin && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setPurgeTarget(row);
                            setConfirmText("");
                          }}
                          title="Permanently delete"
                          aria-label="Delete forever"
                          className="gap-1 border border-red-500/30 text-red-600 hover:bg-red-500/10 hover:text-red-600 dark:text-red-400 dark:hover:text-red-400"
                        >
                          {/* Icon only on a tablet, so the row's buttons stay on screen. */}
                          <Trash2 size={12} aria-hidden="true" /> <span className="md:max-lg:sr-only">Delete forever</span>
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {paging.total > 0 && <TablePager {...paging} noun="deleted SORs" />}

      {purgeTarget && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (open) return;
            setPurgeTarget(null);
            setConfirmText("");
          }}
        >
          <DialogContent showCloseButton={false} className="max-w-md sm:max-w-md p-5 gap-0">
            <p className="mb-1 flex items-center gap-1.5 text-sm font-bold text-red-600 dark:text-red-400">
              <AlertTriangle size={15} /> Permanently delete this SOR?
            </p>
            <p className="mb-3 text-xs text-muted-foreground">
              {purgeTarget.client_name} — {purgeTarget.project_title}. This cannot be undone. Its
              tasks are kept, unlinked — only the SOR itself and its own records are removed.
            </p>
            <FieldBox label={<>Type <span className="font-mono text-foreground">{expectedConfirmText}</span> to confirm</>} className="mb-1 block" />
            <Input
              autoFocus
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              containerClassName="mb-3 w-full" className="font-medium"
            />
            {purgeMutation.isError && (
              <p className="mb-3 rounded-lg bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-600 dark:text-red-400">
                {purgeMutation.error.message}
              </p>
            )}
            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setPurgeTarget(null);
                  setConfirmText("");
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={confirmText.trim() !== expectedConfirmText || purgeMutation.isPending}
                onClick={() => purgeMutation.mutate()}
                className="bg-red-600 text-white hover:bg-red-700 hover:text-white"
              >
                Delete forever
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
    </div>
  );
}
