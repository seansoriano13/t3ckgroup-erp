import { useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { ChevronDown, ChevronRight, PackageSearch, RefreshCw, Search } from "lucide-react";
import Spinner from "../../ui/Spinner";
import StatusBadge from "../../StatusBadge";
import OpportunityItemsEditor from "../OpportunityItemsEditor";
import TabSkeleton from "./TabSkeleton";
import { useSorModalData } from "./useSorModalData";
import { useSorPurchaseRequest } from "./useSorPurchaseRequest";
import { requestedItemForLine, p0ForLine, showsStockBadge } from "../../../utils/sorPurchaseRequest";
import { odooPurchaseOrderUrl } from "../../../utils/odooLinks";
import { ExternalLink } from "@/components/ui/external-link";
import { ITEM_STATUS_LABELS, ITEM_STATUS_THEME } from "../../../constants/purchaseRequest";
import { opportunityService } from "../../../services/opportunityService";
import { stockBadge, STOCK_BADGE_THEME } from "../../../constants/stock";
import { formatPHP } from "../../../constants/sor";
import { formatDate } from "../../../utils/formatDate";
import { Button } from "../../ui/button";
import { Input } from "@/components/ui/input";

/**
 * A Product List line's Requested Item status (#310): a badge when the SOR's
 * Purchase Request has an item picked from this line, nothing otherwise.
 */
function RequestedItemStatus({ line, requested }) {
  const item = requestedItemForLine(line, requested);
  if (!item) return null;
  return (
    <span className="mt-1 block">
      <StatusBadge
        label={ITEM_STATUS_LABELS[item.status] || item.status}
        theme={ITEM_STATUS_THEME[item.status]}
        title="Requested Item status"
      />
    </span>
  );
}

/** The P0 a bought line was ordered on (#747), linked to Odoo when its order id is known. Nothing before it is bought. */
function LineP0({ line, requested }) {
  const p0 = p0ForLine(line, requested);
  if (!p0) return null;
  const href = odooPurchaseOrderUrl(p0.odooPoId);
  return (
    <span className="mt-0.5 block text-[11px] font-medium text-muted-foreground" data-testid="line-p0">
      P0:{" "}
      {href ? (
        <ExternalLink href={href} className="font-mono font-semibold text-foreground underline underline-offset-2">
          {p0.poNumber}
        </ExternalLink>
      ) : (
        <span className="font-mono font-semibold text-foreground">{p0.poNumber}</span>
      )}
    </span>
  );
}

export function ItemStockRow({ item, snapshotData }) {
  const [expanded, setExpanded] = useState(false);
  const product = item.odoo_product_id ? snapshotData?.products?.[item.odoo_product_id] || null : null;
  const badge = stockBadge({ quantity: item.quantity, product, odooProductId: item.odoo_product_id });
  const warehouses = snapshotData?.warehouses || [];
  const canExpand = !!product && warehouses.length > 0;

  return (
    <div className="col-span-3 -mt-1 sm:col-span-12">
      <Button
        type="button"
        variant="ghost"
        onClick={() => canExpand && setExpanded((e) => !e)}
        className={cn("h-auto gap-1 p-0 text-left hover:bg-transparent", canExpand ? "cursor-pointer" : "cursor-default")}
        disabled={!canExpand}
      >
        <StatusBadge label={badge.label} theme={STOCK_BADGE_THEME[badge.kind]} />
        {canExpand && (expanded ? <ChevronDown size={12} className="text-muted-foreground" /> : <ChevronRight size={12} className="text-muted-foreground" />)}
      </Button>

      {expanded && canExpand && (
        <div className="mt-2 grid grid-cols-4 gap-2 rounded-lg bg-muted/30 px-3 py-2 text-[11px]">
          <span className="col-span-4 font-bold tracking-widest text-muted-foreground uppercase text-[9px]">By warehouse</span>
          {warehouses.map((w) => {
            const wh = product.byWarehouse?.[w.id];
            return (
              <div key={w.id} className="col-span-4 grid grid-cols-4 gap-2">
                <span className="col-span-1 font-medium text-foreground truncate">{w.name}</span>
                <span className="text-right text-muted-foreground">On hand {wh?.onHand ?? 0}</span>
                <span className="text-right text-muted-foreground">Free {wh?.free ?? 0}</span>
                <span className="text-right text-muted-foreground">Forecast {wh?.forecast ?? 0}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * The two ways a Product List can be empty are different problems with
 * different next steps (#301): with a Sales Reference there is a quotation
 * in Odoo to pull from, without one there is nothing to pull yet.
 */
function EmptyItems({ opportunity }) {
  const hasSalesReference = !!opportunity?.sales_reference;

  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
      <PackageSearch size={28} className="text-muted-foreground/50" />
      {hasSalesReference ? (
        <>
          <p className="text-sm font-semibold text-foreground">No products on this SOR yet</p>
          <p className="max-w-xs text-xs text-muted-foreground">
            <span className="font-mono font-semibold text-foreground">{opportunity.sales_reference}</span> has no product lines in Odoo yet. They come in when the S0 is saved or Odoo is read again.
          </p>
        </>
      ) : (
        <>
          <p className="text-sm font-semibold text-foreground">Add a Sales Reference first</p>
          <p className="max-w-xs text-xs text-muted-foreground">
            The Product List comes from the Odoo quotation. Set this SOR&apos;s S0 on the S0 card to pull it.
          </p>
        </>
      )}
    </div>
  );
}

/**
 * Items (#301) — the Product List in its own tab, so a 157-line list (the
 * worst case on staging) scrolls against its own header instead of pushing
 * the rest of the modal down the page. Search is client-side: the whole list
 * is already in memory, and a round trip per keystroke would be slower than
 * filtering it.
 *
 * The Product List and its stock snapshot both wait for this tab to open
 * (#298's lazy-fetch-once pattern). The list's query lives on the shell
 * because edit mode needs it too — see `handleEditToggle`.
 */
export default function ItemsTab({ ctx, hasOpened }) {
  const {
    opportunity,
    id,
    items,
    itemsLoading,
    isEditing,
    editForm,
    setEditForm,
    autoSyncingOdoo,
    handleRefreshStock,
    refreshingStock,
    accessLevel,
  } = ctx;

  // ADR 0021 / #297: `sor_participant_items` carries no unit_price column at
  // all, so a Participant's Product List shows quantities without prices or
  // line totals — not those figures hidden by the screen.
  const showMoney = accessLevel !== "participant";

  const [search, setSearch] = useState("");

  // #310: a line with a Requested Item shows that item's status. Lines are
  // matched by product, never line id (ids change on every save).
  const { data: purchaseRequest } = useSorPurchaseRequest(id);

  const { data: stockSnapshot, isLoading } = useSorModalData({
    tab: "items",
    opportunityId: id,
    queryFn: () => opportunityService.getStockSnapshot(id),
    hasOpened,
  });

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return items;
    return items.filter(
      (it) => (it.product_name || "").toLowerCase().includes(term) || (it.unit || "").toLowerCase().includes(term),
    );
  }, [items, search]);

  // A line the S0 dropped stays on the list, marked, and is left out of the total (#677).
  const total = visible.reduce((sum, it) => (it.removed_from_s0 ? sum : sum + (Number(it.quantity) || 0) * (Number(it.unit_price) || 0)), 0);
  const isSyncing = autoSyncingOdoo;

  if (isEditing) {
    return (
      <div className="p-6">
        <OpportunityItemsEditor items={editForm.items || []} onChange={(newItems) => setEditForm((f) => ({ ...f, items: newItems }))} />
      </div>
    );
  }

  if (isLoading || itemsLoading) return <TabSkeleton />;

  if (!items.length && !isSyncing) {
    return <EmptyItems opportunity={opportunity} />;
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      {isSyncing && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-background/50 backdrop-blur-sm">
          <Spinner size="md" className="text-primary" />
        </div>
      )}

      <div className="shrink-0 border-b border-border/60 bg-card">
        <div className="flex flex-wrap items-center gap-2 px-6 py-3">
          <div className="relative min-w-[180px] flex-1">
            <Search size={13} className="absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search products…"
              aria-label="Search products"
              containerClassName="w-full" className="h-9 pr-3 pl-8 font-medium placeholder:text-muted-foreground/60"
            />
          </div>
          <span className="text-[11px] font-semibold tabular-nums text-muted-foreground">
            {search.trim() ? `${visible.length} of ${items.length}` : `${items.length} item${items.length === 1 ? "" : "s"}`}
          </span>
          <span className="text-[11px] text-muted-foreground">
            {stockSnapshot?.fetched_at ? `Stock as of ${formatDate(stockSnapshot.fetched_at)}` : "Stock not yet checked"}
          </span>
          <Button
            type="button"
            variant="ghost"
            onClick={handleRefreshStock}
            disabled={refreshingStock}
            className="h-auto gap-1 p-0 text-[11px] font-bold text-foreground hover:bg-transparent hover:text-foreground hover:underline"
          >
            {refreshingStock ? <Spinner size="sm" /> : <RefreshCw size={12} />}
            Refresh
          </Button>
        </div>

        <div className="hidden grid-cols-12 gap-3 border-t border-border/60 bg-muted/40 sm:grid px-6 py-2.5 text-label font-bold tracking-widest text-muted-foreground uppercase">
          <span className={showMoney ? "col-span-5" : "col-span-10"}>Product &amp; Unit</span>
          <span className="col-span-2 text-right">Quantity</span>
          {showMoney && (
            <>
              <span className="col-span-2 text-right">Unit Price</span>
              <span className="col-span-3 text-right">Line Total</span>
            </>
          )}
        </div>
      </div>

      <div className="custom-scrollbar min-h-0 flex-1 divide-y divide-border/50 overflow-y-auto">
        {visible.length === 0 ? (
          <p className="px-6 py-12 text-center text-sm text-muted-foreground">No product matches that search.</p>
        ) : (
          visible.map((it) => (
            <div key={it.id} className={cn("grid grid-cols-3 items-center gap-x-3 gap-y-1 px-6 py-3 text-sm sm:grid-cols-12 sm:gap-y-0 transition-colors hover:bg-muted/25", it.removed_from_s0 && "opacity-70")}>
              <div className={cn("col-span-3 min-w-0 pr-2", showMoney ? "sm:col-span-5" : "sm:col-span-10")}>
                <span className={cn("block truncate font-semibold text-foreground", it.removed_from_s0 && "line-through")}>{it.product_name}</span>
                {it.removed_from_s0 && (
                  <span className="mt-1 block">
                    <StatusBadge label="Removed from S0" theme="amber" title="The S0 no longer lists this product. It is kept here and left out of Expected Value." />
                  </span>
                )}
                <RequestedItemStatus line={it} requested={purchaseRequest?.items} />
                <LineP0 line={it} requested={purchaseRequest?.items} />
                {it.unit && <span className="mt-0.5 inline-block text-[11px] font-medium text-muted-foreground">Unit: {it.unit}</span>}
              </div>
              <div className="text-left sm:col-span-2 sm:text-right">
                <span className="block text-label font-bold tracking-widest text-muted-foreground uppercase sm:hidden">Quantity</span>
                <span className="inline-block rounded-md bg-mauve-3 px-2 py-0.5 text-[12px] font-semibold tabular-nums text-foreground">
                  {it.quantity} {it.unit ? "" : "qty"}
                </span>
              </div>
              {showMoney && (
                <>
                  <span className="text-right font-medium tabular-nums text-muted-foreground sm:col-span-2">
                    <span className="block text-label font-bold tracking-widest uppercase sm:hidden">Unit Price</span>
                    {formatPHP(it.unit_price)}
                  </span>
                  <span className="text-right font-bold tabular-nums text-foreground sm:col-span-3 sm:whitespace-nowrap">
                    <span className="block text-label font-bold tracking-widest text-muted-foreground uppercase sm:hidden">Line Total</span>
                    {it.removed_from_s0 ? "—" : formatPHP(Number(it.quantity) * Number(it.unit_price))}
                  </span>
                </>
              )}
              {showsStockBadge(it, purchaseRequest?.items) && <ItemStockRow item={it} snapshotData={stockSnapshot?.data} />}
            </div>
          ))
        )}
      </div>

      {showMoney && (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-x-3 gap-y-1 border-t border-border/80 sm:grid sm:grid-cols-12 bg-muted/30 px-6 py-3 text-sm">
          <span className="text-right text-label sm:col-span-9 font-bold tracking-widest text-muted-foreground uppercase">
            {search.trim() ? "Filtered Line Total" : "Product Line Total"}
          </span>
          <span className="whitespace-nowrap text-right text-base font-black sm:col-span-3 tabular-nums text-foreground">{formatPHP(total)}</span>
        </div>
      )}
    </div>
  );
}
