import { Fragment, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { ArrowUpDown, ChevronDown, ChevronRight, Copy, Search, ShoppingCart } from "lucide-react";

import HighlightText from "@/components/HighlightText";
import { Button } from "@/components/ui/button";
import EmptyState from "@/components/ui/EmptyState";
import FilterBar from "@/components/ui/FilterBar";
import { FilterSelect } from "@/components/ui/FilterDropdown";
import PageLoading from "@/components/ui/PageLoading";
import PageShell from "@/components/ui/PageShell";
import QueryError from "@/components/ui/QueryError";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TablePager } from "@/components/ui/TablePager";
import { Textarea } from "@/components/ui/textarea";
import { usePaging } from "@/hooks/usePaging";
import { cn } from "@/lib/utils";
import { odooService } from "@/services/odooService";
import { purchasingDashboardService } from "@/services/purchasingDashboardService";
import { formatDay } from "@/utils/ipasPayments";
import {
  SORTS,
  amountText,
  batches,
  canvassMessage,
  dateText,
  freeStockText,
  groupNeeded,
  matchesSearch,
  sortNeeded,
  statusText,
} from "@/utils/totalNeeded";

const HEAD = "whitespace-nowrap text-label font-bold uppercase tracking-wider";

/** The projects behind one total, earliest date first. */
function Lines({ entry, search, onOpenRequest }) {
  return (
    <ul className="w-full divide-y divide-border" aria-label={`Projects for ${entry.name}`}>
      {entry.lines.map((line) => (
        <li
          key={line.item_id}
          data-testid="total-needed-line"
          className="grid gap-x-4 gap-y-0.5 py-2 text-xs md:grid-cols-[11rem_minmax(0,1fr)_auto] md:items-baseline"
        >
          <span className={cn("tabular-nums", line.needed_on ? "font-medium text-foreground" : "text-muted-foreground")}>
            {dateText(line)}
          </span>
          <span className="min-w-0 break-words text-foreground">
            <HighlightText
              text={[line.sor_reference, line.project_title ?? line.request_title].filter(Boolean).join(" · ") || "Direct request"}
              search={search}
            />
            <span className="block text-muted-foreground">
              <Button variant="link" size="xs" className="h-auto p-0" onClick={() => onOpenRequest(line.request_id)}>
                {line.request_number ?? "Open request"}
              </Button>{" "}
              · {statusText(line.status)}
            </span>
          </span>
          <span className="font-semibold tabular-nums text-foreground md:text-right">{amountText(line.quantity, line.unit)}</span>
        </li>
      ))}
    </ul>
  );
}

function NeededTable({ label, noun = "products", groups, tableId, stock, search, open, onToggle, onCopy, refused, onOpenRequest }) {
  const paging = usePaging(groups);
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <Table tableId={tableId} stackOnPhone aria-label={label}>
        <TableHeader>
          <TableRow className="bg-muted/40 hover:bg-muted/40">
            <TableHead phone="title" className={cn(HEAD, "md:min-w-[12rem]")}>Product</TableHead>
            <TableHead phone="badge" className={cn(HEAD, "md:text-right")}>Total needed</TableHead>
            <TableHead phone="meta" className={HEAD}>Earliest</TableHead>
            {stock && <TableHead phone="meta" className={HEAD}>In stock</TableHead>}
            <TableHead phone="meta" className={HEAD}>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {paging.rows.map((entry) => {
            const expanded = open.has(entry.key);
            const Chevron = expanded ? ChevronDown : ChevronRight;
            const projects = entry.lines.length;
            return (
              <Fragment key={entry.key}>
                <TableRow data-testid="total-needed-row" className="cursor-pointer" onClick={() => onToggle(entry.key)}>
                  <TableCell className="align-top">
                    <Button
                      variant="ghost"
                      aria-expanded={expanded}
                      onClick={(event) => {
                        event.stopPropagation();
                        onToggle(entry.key);
                      }}
                      className="h-auto w-full min-w-0 items-start justify-start gap-1.5 whitespace-normal p-0 text-left hover:bg-transparent aria-expanded:bg-transparent dark:hover:bg-transparent"
                    >
                      <Chevron className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="min-w-0">
                        <span className="line-clamp-2 break-words text-sm font-semibold text-foreground">
                          <HighlightText text={entry.name} search={search} />
                        </span>
                        <span className="block text-[11px] font-normal text-muted-foreground">
                          {projects} {projects === 1 ? "item" : "items"}
                        </span>
                      </span>
                    </Button>
                  </TableCell>
                  <TableCell className="whitespace-nowrap align-top text-sm font-semibold tabular-nums text-foreground md:text-right">
                    {amountText(entry.total, entry.unit)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap align-top text-xs tabular-nums">
                    {entry.earliest ? formatDay(entry.earliest) : <span className="text-muted-foreground">No date</span>}
                  </TableCell>
                  {stock && (
                    <TableCell className={cn("align-top text-xs tabular-nums", stock[entry.productId]?.failed && "text-destructive")}>
                      {freeStockText(stock[entry.productId])}
                    </TableCell>
                  )}
                  <TableCell label="" className="align-top md:text-right">
                    <Button
                      variant="outline"
                      size="sm"
                      className="max-md:mt-1.5 md:max-lg:h-auto md:max-lg:max-w-[8.5rem] md:max-lg:whitespace-normal md:max-lg:py-1 md:max-lg:text-left"
                      onClick={(event) => {
                        event.stopPropagation();
                        onCopy(entry);
                      }}
                    >
                      <Copy aria-hidden="true" />
                      Start a canvass message
                    </Button>
                  </TableCell>
                </TableRow>
                {(expanded || refused === entry.key) && (
                  <TableRow className="bg-muted/20 hover:bg-muted/20">
                    <TableCell phone="meta" label="" colSpan={stock ? 5 : 4} className="md:pl-8">
                      <div className="flex w-full min-w-0 flex-col gap-2">
                        {refused === entry.key && (
                          <Textarea
                            readOnly
                            aria-label={`Canvass message for ${entry.name}`}
                            value={canvassMessage(entry)}
                            rows={6}
                            autoFocus
                            onFocus={(event) => event.target.select()}
                          />
                        )}
                        {expanded && <Lines entry={entry} search={search} onOpenRequest={onOpenRequest} />}
                      </div>
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
      <TablePager {...paging} noun={noun} />
    </div>
  );
}

/**
 * Total needed (#2006): what is still to buy, one row per Odoo product and unit, with the projects
 * behind it. The database picks the items; groupNeeded adds them up. Free stock is read from Odoo
 * only when asked, and is shown beside the total, never taken from it. Nothing here changes a record.
 */
export default function TotalNeeded({ tabs, onOpenRequest }) {
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState(SORTS[0].value);
  const [open, setOpen] = useState(() => new Set());
  const [stock, setStock] = useState({});
  const [reading, setReading] = useState(false);
  const [refused, setRefused] = useState(null);
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["purchasing-dashboard", "total-needed"],
    queryFn: () => purchasingDashboardService.totalNeeded(),
    refetchOnMount: "always",
  });
  const groups = useMemo(() => groupNeeded(data ?? []), [data]);
  const shown = useMemo(() => {
    const pick = (list) => sortNeeded(list.filter((entry) => matchesSearch(entry, search)), sort);
    return { products: pick(groups.products), byHand: pick(groups.byHand) };
  }, [groups, search, sort]);
  const count = groups.products.length + groups.byHand.length;

  const toggle = (key) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const readStock = async () => {
    const ids = [...new Set(shown.products.map((entry) => entry.productId))];
    const put = (batch, read) => setStock((was) => ({ ...was, ...Object.fromEntries(batch.map((id) => [id, read(id)])) }));
    setReading(true);
    let failed = false;
    for (const batch of batches(ids)) {
      put(batch, () => ({ pending: true }));
      try {
        const result = await odooService.fetchStock(batch);
        if (!result?.success) throw new Error(result?.message);
        const at = new Date();
        put(batch, (id) => {
          const product = result.stock?.products?.[id];
          return product ? { free: product.free, type: product.type, at } : { failed: true };
        });
      } catch {
        failed = true;
        put(batch, () => ({ failed: true }));
      }
    }
    setReading(false);
    if (failed) toast.error("Could not read free stock from Odoo. The totals are still right.");
  };

  const copy = async (entry) => {
    try {
      await navigator.clipboard.writeText(canvassMessage(entry));
      setRefused(null);
      toast.success("Canvass message copied.");
    } catch {
      setRefused(entry.key);
      toast.error("Could not copy. Select the message below and copy it.");
    }
  };

  const toolbar = count > 0 && (
    <FilterBar
      search={{ value: search, onChange: setSearch, placeholder: "Search product, SOR or project" }}
      chips={<FilterSelect options={SORTS} value={sort} onChange={setSort} allValue={SORTS[0].value} icon={ArrowUpDown} label="Sort" />}
      actions={
        groups.products.length > 0 && (
          <Button variant="outline" size="sm" onClick={readStock} disabled={reading || shown.products.length === 0}>
            {reading ? "Reading free stock…" : "Read free stock"}
          </Button>
        )
      }
      hasActiveFilters={Boolean(search.trim())}
      onClearAll={() => setSearch("")}
    />
  );

  const table = { search, open, onToggle: toggle, onCopy: copy, refused, onOpenRequest };

  return (
    <PageShell
      title="Purchasing Dashboard"
      description="What is still to buy, added up per product across projects."
      tabs={tabs}
      toolbar={toolbar || undefined}
    >
      {isPending ? (
        <PageLoading label="Total needed" />
      ) : isError ? (
        <QueryError title="Total needed could not be loaded." onRetry={refetch} />
      ) : count === 0 ? (
        <EmptyState icon={ShoppingCart} title="Nothing is waiting to be bought" description="Products show here while their items are To purchase or Still canvassing." />
      ) : shown.products.length + shown.byHand.length === 0 ? (
        <EmptyState icon={Search} title="No product matches" description="Change the search." />
      ) : (
        <div className="flex flex-col gap-6">
          {shown.products.length > 0 && <NeededTable {...table} label="Products" tableId="total-needed" groups={shown.products} stock={stock} />}
          {shown.byHand.length > 0 && (
            <section className="flex flex-col gap-2">
              <div>
                <h2 className="text-base font-semibold text-foreground">Typed by hand</h2>
                <p className="text-xs text-muted-foreground">No Odoo product, so each item stands alone and has no free stock.</p>
              </div>
              <NeededTable {...table} label="Typed by hand" noun="items" tableId="total-needed-by-hand" groups={shown.byHand} />
            </section>
          )}
        </div>
      )}
    </PageShell>
  );
}
