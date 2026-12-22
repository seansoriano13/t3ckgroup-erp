import EmptyState from "@/components/ui/EmptyState";
import { useEffect, useState } from "react";
import { CircleAlert, MessageSquareReply, Paperclip } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { TablePager } from "@/components/ui/TablePager";
import { SortHead, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { usePaging } from "@/hooks/usePaging";
import { useTableSort } from "@/hooks/useTableSort";
import HighlightText from "../../../components/HighlightText";
import { shortAge, shortDate } from "../../../utils/approvalItems.js";
import { neighbourTaskId, resolveNavigationKey } from "../../../utils/approvalQueue.js";
import { StageMeter, StatusPill } from "./ApprovalParts";
import { statusOf } from "./approvalUi";
import { PersonChip } from "@/components/ui/DetailParts";
import WarningLine from "@/components/ui/WarningLine";
import { CAPTION_BASE } from "@/lib/captionStyle";

const APPROVAL_SORT = {
  request: (i) => i.title,
  person: (i) => i.person?.name,
  submitted: (i) => new Date(i.submittedAt).getTime(),
  waiting: (i) => (i.done ? null : new Date(i.clockAt).getTime()),
  status: (i) => statusOf(i),
  // How far along its chain the request is; a finished one sorts last.
  stage: (i) => {
    const at = i.chain.findIndex((s) => s.state === "current");
    return at >= 0 ? at : i.chain.length;
  },
};

const HEAD = `${CAPTION_BASE} tracking-wider`;

/**
 * One dense table for any Approval Center queue.
 *
 * Rows are ApprovalItems. Clicking a row (or Enter on the keyboard cursor)
 * opens it; J / K move the cursor while `keyboard` is on — the page turns it
 * off while the review sheet is open, so the sheet owns the keys then.
 * `showStage` brings the Stage column down from the widest screens, for a
 * queue whose rows sit at different steps of their chain.
 */
export function ApprovalTable({
  items: unsortedItems,
  queueIcon: QueueIcon,
  personLabel = "Logged by",
  onOpen,
  selectedIds = [],
  onToggle,
  onToggleAll,
  selectable = false,
  renderRowAction,
  repliedIds,
  searchTerm = "",
  keyboard = true,
  paginate = false,
  showStage = false,
  empty,
  filtered = false,
  onClearFilters,
}) {
  const { sorted: items, sort, toggle } = useTableSort(unsortedItems, APPROVAL_SORT);
  const [cursorId, setCursorId] = useState(null);
  const paging = usePaging(items);
  const rows = paginate ? paging.rows : items;
  const cursor = rows.some((i) => i.id === cursorId) ? cursorId : rows[0]?.id;

  useEffect(() => {
    if (!keyboard) return;
    const onKey = (e) => {
      if (e.target?.closest?.("button, a, input, textarea, [role='checkbox'], [role='tab'], [role='dialog']")) return;
      const dir = resolveNavigationKey(e);
      const index = rows.findIndex((i) => i.id === cursor);
      if (dir) {
        const next = neighbourTaskId(rows, index, dir);
        if (next) {
          e.preventDefault();
          setCursorId(next);
          document.querySelector(`[data-approval-row="${CSS.escape(String(next))}"]`)?.scrollIntoView({ block: "nearest" });
        }
        return;
      }
      if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.altKey && rows[index]) {
        e.preventDefault();
        onOpen(rows[index], { keyboard: true });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keyboard, rows, cursor, onOpen]);

  if (items.length === 0 && filtered) {
    return (
      <EmptyState
        title="No results match these filters"
        description="Nothing here fits the current search or filters."
        action={
          onClearFilters && (
            <Button variant="outline" size="sm" className="mt-2" onClick={onClearFilters}>
              Clear filters
            </Button>
          )
        }
      />
    );
  }

  if (items.length === 0) {
    return (
      <EmptyState title={empty?.title} description={empty?.description} action={empty?.action} />
    );
  }

  // Select-all covers the visible page only, so a bulk action never touches rows the user can't see.
  const allChecked = rows.every((i) => selectedIds.includes(i.id));

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <Table tableId="approvals" stackOnPhone>
        <TableHeader>
          <TableRow className="bg-muted/40 hover:bg-muted/40">
            <TableHead phone="select" className="w-10 pl-4">
              {selectable && <Checkbox checked={allChecked} onCheckedChange={(v) => onToggleAll?.(v, rows)} aria-label="Select all" />}
            </TableHead>
            <SortHead id="request" phone="title" sortKey="request" sort={sort} onSort={toggle} className={HEAD}>Request</SortHead>
            <SortHead id="person" sortKey="person" sort={sort} onSort={toggle} className={`${HEAD} md:table-cell`}>{personLabel}</SortHead>
            <SortHead id="submitted" sortKey="submitted" sort={sort} onSort={toggle} phone="hide" className={`${HEAD} hidden lg:table-cell`}>Submitted</SortHead>
            <SortHead id="waiting" sortKey="waiting" sort={sort} onSort={toggle} className={`${HEAD} md:table-cell`}>Waiting</SortHead>
            <SortHead id="stage" sortKey="stage" sort={sort} onSort={toggle} phone="hide" className={`${HEAD} hidden ${showStage ? "lg:table-cell" : "2xl:table-cell"}`}>Stage</SortHead>
            <SortHead id="status" phone="badge" sortKey="status" sort={sort} onSort={toggle} className={HEAD}>Status</SortHead>
            <TableHead phone="hide" className="w-12 md:w-24">
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((item) => {
            const checked = selectedIds.includes(item.id);
            const replied = repliedIds?.has?.(item.id);
            return (
              <TableRow
                key={item.id}
                data-approval-queue=""
                data-approval-row={item.id}
                data-state={checked ? "selected" : undefined}
                tabIndex={0}
                onClick={(e) => {
                  setCursorId(item.id);
                  // detail 0: a click made by the keyboard, not a pointer.
                  onOpen(item, { keyboard: e.detail === 0 });
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && e.target === e.currentTarget) {
                    e.preventDefault();
                    e.stopPropagation();
                    onOpen(item, { keyboard: true });
                  }
                }}
                className={`group h-14 cursor-pointer laptop:h-12 max-md:h-auto outline-none focus-visible:bg-muted ${cursor === item.id && keyboard ? "bg-muted/60" : ""}`}
              >
                {/* With no tick box (e.g. Bid Decisions) the empty cell hides on a phone card, so it does not push the title 8px right of the lines under it. */}
                <TableCell phone={selectable ? "select" : "hide"} className="pl-4" onClick={(e) => e.stopPropagation()}>
                  {selectable && <Checkbox checked={checked} onCheckedChange={() => onToggle?.(item.id)} aria-label={`Select ${item.title}`} />}
                </TableCell>
                {/* On a tablet the Request column takes the room the hidden columns leave, instead of stopping at 200px beside an empty strip; on a laptop it is wide enough for a Bid Decision's offer and ABC line. */}
                <TableCell phone="title" className="w-full max-w-0 max-md:w-auto max-md:max-w-none lg:w-auto lg:max-w-[360px] 2xl:max-w-[420px]">
                  <div className="flex items-center gap-2.5">
                    <span className="hidden size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground sm:grid">
                      <QueueIcon size={14} />
                    </span>
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
                        {item.isHighPriority && <CircleAlert size={12} className="shrink-0 text-red-10" aria-label="High priority" />}
                        <span className="truncate">
                          <HighlightText text={item.title} search={searchTerm} />
                        </span>
                        {replied && (
                          <span className={`inline-flex shrink-0 items-center gap-0.5 ${CAPTION_BASE} tracking-wider text-blue-11`} title="You replied on this task">
                            <MessageSquareReply size={11} /> Replied
                          </span>
                        )}
                      </p>
                      {/* A block line, not a flex row, so a line too long for the column ends in "…" instead of being cut mid-figure; the full line is in its tooltip.
                          Below 1280px (an iPad held sideways) the column is too narrow for a Bid Decision's offer and ABC, so the line wraps instead. */}
                      <p className="truncate text-[11px] text-muted-foreground max-xl:whitespace-normal" title={`${item.ref} · ${item.typeLabel}`}>
                        <span className="font-mono">{item.ref}</span> · <HighlightText text={item.typeLabel} search={searchTerm} />
                        {item.attachmentCount > 0 && (
                          <span className="ml-1 inline-flex items-center gap-0.5 align-middle">
                            · <Paperclip size={11} /> {item.attachmentCount}
                          </span>
                        )}
                      </p>
                      <WarningLine className="truncate text-[11px]">{item.warning}</WarningLine>
                    </div>
                  </div>
                </TableCell>
                <TableCell className="max-w-[180px] max-md:max-w-none md:max-lg:max-w-[170px] md:min-w-[136px] md:table-cell max-md:before:hidden">
                  <PersonChip person={item.person} wrapDetail />
                </TableCell>
                <TableCell phone="hide" className="hidden whitespace-nowrap font-mono text-xs text-muted-foreground lg:table-cell">{shortDate(item.submittedAt)}</TableCell>
                <TableCell className={`font-mono text-xs tabular-nums md:table-cell ${item.isStale ? "font-bold text-amber-11" : "text-muted-foreground"}`}>
                  {item.done ? "—" : shortAge(item.clockAt)}
                </TableCell>
                <TableCell phone="hide" className={`hidden ${showStage ? "lg:table-cell" : "2xl:table-cell"}`}>
                  <StageMeter chain={item.chain} />
                </TableCell>
                <TableCell phone="badge">
                  <StatusPill item={item} />
                </TableCell>
                <TableCell phone="hide" className="pr-2 text-right md:pr-4" onClick={(e) => e.stopPropagation()}>
                  <div className="flex justify-end gap-1 max-md:opacity-100 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">{renderRowAction?.(item)}</div>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {paginate ? (
        <TablePager {...paging} noun="requests">
          <span className="hidden sm:inline">
            <span className="font-mono">J / K</span> to move · <span className="font-mono">Enter</span> to open
          </span>
        </TablePager>
      ) : (
        <div className="flex items-center justify-between border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
          <span>
            {items.length} request{items.length === 1 ? "" : "s"}
          </span>
          <span className="hidden sm:inline">
            <span className="font-mono">J / K</span> to move · <span className="font-mono">Enter</span> to open
          </span>
        </div>
      )}
    </div>
  );
}
