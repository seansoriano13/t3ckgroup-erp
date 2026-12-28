import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ShoppingBag } from "lucide-react";
import Spinner from "../ui/Spinner";
import TabGroup from "../ui/TabGroup";
import EmptyState from "../ui/EmptyState";
import { Input } from "../ui/input";
import { SelectField } from "../ui/SelectField";
import MarketplaceBreakdown from "./MarketplaceBreakdown";
import RetailHeadline from "./RetailHeadline";
import OrdersByMonth from "./OrdersByMonth";
import ProductSales from "./ProductSales";
import IncomeChaseList from "./IncomeChaseList";
import { emptyCopy, scopeNote } from "./retailReportCopy";
import { retailOrdersQuery } from "../../services/retailOrderService";
import { useRetailArrivals } from "../../hooks/useRetailArrivals";
import {
  DEFAULT_RETAIL_FILTERS,
  RETAIL_RANGES,
  monthOverMonth,
  monthMarketplaceGroups,
  monthlySeries,
  applyFilters,
  isBackwardsRange,
  isSearching,
  rangeBounds,
  summarize,
} from "../../utils/retailReport";
import { useIsPhone } from "@/hooks/useScreenBand";

const GROUP_BY = [
  { value: "month", label: "By month" },
  { value: "product", label: "By product" },
];

/** Retail's time range: the header's action slot on the Retail page. */
export function RetailRangeControl({ range, onRangeChange, custom, onCustomChange }) {
  // Five pills do not fit a phone (Custom was cut off): there it is a Select.
  const phone = useIsPhone();
  const backwards = range === "custom" && isBackwardsRange(custom);
  const dates = range === "custom" && (
    <div className="flex flex-col gap-1 md:items-end">
      <div className="flex flex-wrap items-center gap-2 md:justify-end">
        <Input
          type="date"
          aria-label="From date"
          value={custom.from}
          max={custom.to || undefined}
          onChange={(e) => onCustomChange((c) => ({ ...c, from: e.target.value }))}
          containerClassName="w-40 max-md:flex-1"
          className="h-9"
        />
        <Input
          type="date"
          aria-label="To date"
          value={custom.to}
          min={custom.from || undefined}
          onChange={(e) => onCustomChange((c) => ({ ...c, to: e.target.value }))}
          containerClassName="w-40 max-md:flex-1"
          className="h-9"
        />
      </div>
      {backwards && (
        <p role="alert" className="text-sm font-semibold text-foreground">
          From is after To. Swap the dates to see orders.
        </p>
      )}
    </div>
  );
  // One height with the filter line (36px). From 768 up the dates sit on the
  // pills' line; on a phone they go under the Range select.
  if (phone) {
    return (
      <div className="flex w-full flex-col gap-2">
        <SelectField
          aria-label="Range"
          options={RETAIL_RANGES}
          value={range}
          onChange={onRangeChange}
          containerClassName="w-full"
          size="sm"
        />
        {dates}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-start justify-end gap-2">
      {dates}
      <TabGroup
        tabs={RETAIL_RANGES}
        activeTab={range}
        onChange={onRangeChange}
        size="sm"
        className="max-w-full"
      />
    </div>
  );
}

/**
 * The Retail report — sales from Shopee/Lazada, read from `retail_orders`
 * (synced from Odoo). Read-only: retail orders are entered in Odoo, have no
 * stages, and stay out of the SOR pipeline and commission. The time range is
 * the Page's: `RetailRangeControl` sits in the header, this takes its value.
 * So are the filters (`RetailFilterBar`, in the toolbar).
 */
export default function RetailReport({ range, custom, filters = DEFAULT_RETAIL_FILTERS }) {
  const {
    data: orders = [],
    isLoading,
    isError,
  } = useQuery(retailOrdersQuery);

  // The sync writes new orders on its own; this refetches when it does and
  // names the ones that just landed so the rows below can flash.
  const arrivals = useRetailArrivals(orders, !isLoading && !isError);

  // The counted orders in the range that pass every filter: the one list every
  // figure and block below reads (headline, Missing line, chart, month groups,
  // breakdown and chase list), so they all follow the same controls.
  // A backwards Custom range keeps the last good one until it is fixed.
  const backwards = range === "custom" && isBackwardsRange(custom);
  const [lastGoodCustom, setLastGoodCustom] = useState(custom);
  if (!backwards && (lastGoodCustom.from !== custom.from || lastGoodCustom.to !== custom.to)) {
    setLastGoodCustom(custom);
  }
  const effectiveCustom = backwards ? lastGoodCustom : custom;
  const inRange = useMemo(
    () => applyFilters(orders, filters, rangeBounds(range, new Date(), effectiveCustom)),
    [orders, filters, range, effectiveCustom],
  );
  const summary = useMemo(() => summarize(inRange), [inRange]);
  const series = useMemo(() => monthlySeries(inRange), [inRange]);
  const groups = useMemo(() => monthMarketplaceGroups(inRange), [inRange]);
  // The orders list groups by month, or by product.
  const [groupBy, setGroupBy] = useState("month");
  // "This month" ignores the date range (are we up or down is not a range
  // question) but follows the filters like everything else.
  const mom = useMemo(() => monthOverMonth(applyFilters(orders, filters)), [orders, filters]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center gap-2 py-24 text-muted-foreground">
        <Spinner size="sm" />
        <span className="text-sm">Loading retail orders…</span>
      </div>
    );
  }

  if (isError) {
    return (
      <EmptyState
        icon={ShoppingBag}
        title="Couldn't load retail orders"
        description="Refresh the page to try again."
        className="py-24"
      />
    );
  }

  const empty = emptyCopy(filters);

  return (
    <div className="space-y-8">
      <RetailHeadline summary={summary} mom={mom} series={series} scope={scopeNote(filters)} empty={empty} searching={isSearching(filters)} />

      <MarketplaceBreakdown orders={inRange} />

      {/* A Marketplace Order ID search sets the range aside (see `applyFilters`)
          and finds few orders: say so, and open the months holding them. */}
      <div className="space-y-3">
        <TabGroup tabs={GROUP_BY} activeTab={groupBy} onChange={setGroupBy} label="Group orders by" />
        {groupBy === "month" ? (
          <OrdersByMonth groups={groups} empty={empty} arrivals={arrivals} searching={isSearching(filters)} />
        ) : (
          <ProductSales orders={inRange} empty={empty} />
        )}
      </div>

      <IncomeChaseList orders={inRange} allOrders={orders} />
    </div>
  );
}
