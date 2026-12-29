import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Building2, CalendarClock, FolderKanban, LayoutDashboard, PackageCheck, Store, Truck, UserRound } from "lucide-react";

import { cn } from "@/lib/utils";
import EmptyState from "@/components/ui/EmptyState";
import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import SlideOver from "@/components/ui/SlideOver";
import PageShell from "@/components/ui/PageShell";
import FilterBar from "@/components/ui/FilterBar";
import { TablePager } from "@/components/ui/TablePager";
import { FilterSelect } from "@/components/ui/FilterDropdown";
import { SortHead, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AwardedBadge } from "@/components/purchasing/AwardedBadge";
import { sorAwardService } from "../../../../services/sorAwardService";
import { IdentityCell } from "@/components/purchasing/list/IdentityCell";
import ExportButton from "@/components/purchasing/list/ExportButton";
import ColumnsMenu from "@/components/purchasing/list/ColumnsMenu";
import { useHiddenColumns } from "@/hooks/useHiddenColumns";
import { useAuth } from "@/context/AuthContext";
import { usePaging } from "@/hooks/usePaging";
import { useTableSort } from "@/hooks/useTableSort";
import { deliveryDeadlineService } from "../../../../services/deliveryDeadlineService";
import { orderMonitoringService } from "../../../../services/orderMonitoringService";
import { purchaseRequestService } from "../../../../services/purchaseRequestService";
import { purchasingDashboardService } from "../../../../services/purchasingDashboardService";
import { IPAS_SOURCE_LABELS } from "../../../../constants/ipas";
import { formatAmount } from "../../../../utils/ipas";
import { pluralize } from "../../../../utils/plural";
import { useRecordParam } from "../../../../hooks/useRecordParam";
import { NEXT_FILTER, TRACKER_ORDER, TRACKER_STAGES, buildTracker, sorSummary, stageStates, valueOpenByCurrency } from "../../../../utils/purchasingTracker";
import SorPanel from "./SorPanel";
import StageChips from "./StageChips";
import { TRACKER_COLUMNS, TRACKER_EXPORT_HEADER, TRACKER_SORT, trackerExportRows } from "./trackerList";
import { Age, DeadlineText, MoveText, StageCircle } from "./trackerParts";
import { ALL, FILED_INCLUDED, NO_CANVASS } from "./useTrackerFilters";
import { useStandingLabel } from "./useStandingLabel";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { BELOW_LAPTOP_QUERY, RAIL_QUERY } from "@/hooks/useScreenBand";

/**
 * The Purchasing Dashboard's tracker: one row per SOR, one circle per stage of
 * a purchase, and the one next move, with who owes it. The totals above it are
 * the stages; a click on a total, or on a row, narrows or opens it. A SOR opens
 * in a slide-over (`?sor=`) that reads what is next, then the whole purchase
 * stage by stage. It replaces the three tabs (Projects, What needs doing and
 * Register) that read the same work three ways.
 */

/** What the slide-over's header says about a SOR. */
const sorIdentity = (sor) => ({
  ref: sor.short,
  title: sor.projectTitle ?? sor.name,
  subtitle: sorSummary(sor) || "Nothing outstanding",
});

const TRACKER_COLUMN_KEYS = TRACKER_COLUMNS.map((column) => column.key);
const HEAD = "whitespace-nowrap text-label font-bold uppercase tracking-wider";
// Stage columns are narrow: a long stage name wraps rather than widening its circle's column.
const STAGE_HEAD = "w-[5.5rem] whitespace-normal px-1.5 text-center leading-tight";

// "Purchased (not received)" took three lines in a 5.5rem heading: the part in brackets goes under it in small letters.
function StageHeadLabel({ label }) {
  const match = /^(.*) \((.*)\)$/.exec(label);
  if (!match) return label;
  return (
    <>
      {match[1]}{" "}
      <span className="block whitespace-nowrap font-medium normal-case tracking-normal">({match[2]})</span>
    </>
  );
}
// Below 1280px the stage columns go, and their circles ride under the SOR so Next move and Deadline stay on screen
// (at 1024px, an iPad held sideways, the columns pushed the Deadline off the right edge).
const STAGE_HIDDEN_NARROW = "max-xl:hidden";
// The Filed circle column is the first to go when the table is short of room (below 1440px).
const FILED_NARROW = "max-[1439px]:laptop:hidden";
const NEXT_MOVE_WIDTH = "lg:min-w-[14rem]";
const CHIP = "h-9 w-auto gap-2 px-2.5";
const CHIP_WRAPPER = "w-auto shrink-0";

const NEXT_OPTIONS = [
  { value: NEXT_FILTER.ALL, label: "Any next move" },
  { value: NEXT_FILTER.OURS, label: "Ours to move" },
  { value: NEXT_FILTER.WAITING, label: "Waiting on someone else" },
  { value: NEXT_FILTER.LATE, label: "Late by the ageing rules" },
];
const AGEING = [
  { value: ALL, label: "Any age" },
  { value: "7", label: "7d or more" },
  { value: "14", label: "14d or more" },
  { value: "30", label: "30d or more" },
];
const CANVASS = [
  { value: ALL, label: "With or without a canvass" },
  { value: NO_CANVASS, label: "Purchased with no canvass" },
];
const FILED = [
  { value: ALL, label: "SORs with something open" },
  { value: FILED_INCLUDED, label: "Include fully filed SORs" },
];

const valuesOf = (list, allLabel) => [
  { value: ALL, label: allLabel },
  ...[...new Set(list.filter(Boolean))].sort((a, b) => a.localeCompare(b)).map((value) => ({ value, label: value })),
];

function personOptions(rows, key, names, allLabel) {
  const ids = [...new Set(rows.map((row) => row[key]).filter(Boolean))];
  return [
    { value: ALL, label: allLabel },
    ...ids.map((id) => ({ value: id, label: names[id] ?? "Unknown" })).sort((a, b) => a.label.localeCompare(b.label)),
  ];
}

/** The tracker's data: what the two old tabs read, plus the client deadlines of the SORs they name. */
function useTrackerData() {
  // A live work queue: the lines change on the request, IPAS and transmittal
  // pages it links to, and nothing there refreshes it, so read it afresh each
  // time the page opens rather than showing what it held up to 15 minutes ago.
  const rowsQuery = useQuery({
    queryKey: ["purchasing-dashboard", "rows"],
    queryFn: () => purchasingDashboardService.rows(),
    refetchOnMount: "always",
  });
  const ordersQuery = useQuery({
    queryKey: ["order-monitoring", "list"],
    queryFn: () => orderMonitoringService.list(),
    refetchOnMount: "always",
  });
  const rows = useMemo(() => rowsQuery.data ?? [], [rowsQuery.data]);
  const orders = useMemo(() => ordersQuery.data ?? [], [ordersQuery.data]);

  const peopleIds = useMemo(() => [...new Set(rows.flatMap((row) => [row.buyer_id, row.canvasser_id]).filter(Boolean))].sort(), [rows]);
  const { data: names = {} } = useQuery({
    queryKey: ["purchasing-dashboard", "names", peopleIds],
    queryFn: () => purchasingDashboardService.names(peopleIds),
    enabled: peopleIds.length > 0,
  });

  const sorIds = useMemo(
    () => [...new Set([...rows.map((row) => row.opportunity_id), ...orders.flatMap((order) => order.sors.map((sor) => sor.id))].filter(Boolean))].sort(),
    [rows, orders],
  );
  const { data: deadlines } = useQuery({
    queryKey: ["purchasing-dashboard", "deadlines", sorIds],
    queryFn: () => deliveryDeadlineService.forSors(sorIds),
    enabled: sorIds.length > 0,
  });
  const { data: nearDays } = useQuery({
    queryKey: ["order-monitoring", "deadline-near-days"],
    queryFn: () => deliveryDeadlineService.getNearDays(),
    enabled: sorIds.length > 0,
  });

  const { data: awards } = useQuery({
    queryKey: ["purchasing-dashboard", "awards", sorIds],
    queryFn: () => sorAwardService.forSors(sorIds),
    enabled: sorIds.length > 0,
  });

  // Last request change or chat message per request, from the Purchase Requests list's own figure.
  const activityQuery = useQuery({
    queryKey: ["purchasing-dashboard", "activity"],
    queryFn: () => purchaseRequestService.listQueue(),
    refetchOnMount: "always",
  });
  const activity = useMemo(
    () => new Map((activityQuery.data ?? []).map((request) => [request.id, request.last_activity_at || request.created_at])),
    [activityQuery.data],
  );

  return {
    rows,
    orders,
    activity,
    names,
    awards,
    deadlines,
    nearDays,
    isLoading: rowsQuery.isLoading || ordersQuery.isLoading,
    isError: rowsQuery.isError || ordersQuery.isError,
    refetch: () => Promise.all([rowsQuery.refetch(), ordersQuery.refetch()]),
  };
}

const ORDER_OPTIONS = [
  { value: TRACKER_ORDER.URGENCY, label: "Sort: Urgency" },
  { value: TRACKER_ORDER.RECENT, label: "Sort: Recent activity" },
];

/** Urgency or Recent activity, remembered per employee on this browser; blocked storage just means the default. */
function useTrackerOrder(userId) {
  const key = `erp_purchasing_dashboard_order_${userId ?? "anon"}`;
  const [order, setOrder] = useState(() => {
    try {
      const saved = localStorage.getItem(key);
      return saved === TRACKER_ORDER.RECENT ? saved : TRACKER_ORDER.URGENCY;
    } catch {
      return TRACKER_ORDER.URGENCY;
    }
  });
  const choose = (next) => {
    setOrder(next);
    try {
      localStorage.setItem(key, next);
    } catch {
      /* ignore */
    }
  };
  return [order, choose];
}

/** The filter bar: search, three inline choices, the rest in Filters. */
function trackerBar(f, { rows, orders, names }, columns, exportRows, sortBy) {
  const { values, set } = f;
  return {
    search: { value: f.search, onChange: f.setSearch, placeholder: "Search SOR, IPAS or PO" },
    // On a phone the search takes its own line, so its placeholder is not cut.
    className: "max-md:flex-wrap max-md:[&>:first-child]:basis-full",
    chips: (
      <>
        <FilterSelect
          options={[{ value: ALL, label: "Every stage" }, ...TRACKER_STAGES.map((s) => ({ value: s.key, label: s.label }))]}
          value={values.stage}
          onChange={set("stage")}
          label="Stage"
          className={CHIP}
          wrapperClassName={CHIP_WRAPPER}
        />
        <FilterSelect options={NEXT_OPTIONS} value={values.next} onChange={set("next")} label="Next move" className={CHIP} wrapperClassName={CHIP_WRAPPER} />
        <FilterSelect options={personOptions(rows, "buyer_id", names, "Any Buyer")} value={values.buyerId} onChange={set("buyerId")} label="Buyer" className={CHIP} wrapperClassName={CHIP_WRAPPER} />
      </>
    ),
    // The same grid of small dropdowns as the IPAS list's Filters.
    filters: (
      <div className="grid gap-2 sm:grid-cols-2">
        <FilterSelect options={ORDER_OPTIONS} value={sortBy.order} onChange={sortBy.choose} label="Sort" />
        <FilterSelect icon={UserRound} options={personOptions(rows, "canvasser_id", names, "Any Canvasser")} value={values.canvasserId} onChange={set("canvasserId")} label="Canvasser" allValue={ALL} />
        <FilterSelect icon={CalendarClock} options={AGEING} value={values.age} onChange={set("age")} label="Ageing" allValue={ALL} />
        <FilterSelect icon={PackageCheck} options={CANVASS} value={values.canvass} onChange={set("canvass")} label="Canvass" allValue={ALL} />
        <FilterSelect icon={Building2} options={valuesOf(orders.map((o) => o.entity), "All entities")} value={values.entity} onChange={set("entity")} label="Entity" allValue={ALL} />
        <FilterSelect
          icon={Truck}
          options={[{ value: ALL, label: "Import and Local" }, ...Object.entries(IPAS_SOURCE_LABELS).map(([value, label]) => ({ value, label }))]}
          value={values.source}
          onChange={set("source")}
          label="Source"
          allValue={ALL}
        />
        <FilterSelect icon={Store} options={valuesOf(orders.map((o) => o.supplier), "All suppliers")} value={values.supplier} onChange={set("supplier")} label="Supplier" allValue={ALL} />
        <FilterSelect icon={FolderKanban} options={FILED} value={values.filed} onChange={set("filed")} label="Filed" allValue={ALL} />
      </div>
    ),
    activeCount: f.activeCount,
    hasActiveFilters: f.hasActiveFilters,
    onClearAll: f.clearAll,
    actions: (
      <>
        <ColumnsMenu columns={columns.list} hidden={columns.hidden} onToggle={columns.toggle} />
        <ExportButton name="purchasing-dashboard" sheetName="Purchasing Dashboard" header={TRACKER_EXPORT_HEADER} rows={exportRows} />
      </>
    ),
  };
}

/**
 * `tabs` is the Dashboard's view switch. `filters` is `useTrackerFilters()`; `handlers` open the record a line names
 * (`onOpenRow`, `onOpenOrder`, `onOpenSor`). `suspended` hides the SOR panel
 * while a Purchase Request sits over it.
 */
export default function Tracker({ filters: f, handlers, suspended = false, tabs }) {
  const { user } = useAuth();
  const data = useTrackerData();
  const labelOf = useStandingLabel();
  const { recordId, open, step, close } = useRecordParam("sor");

  // Remembered per employee on this browser.
  const columns = useHiddenColumns(`erp_purchasing_dashboard_columns_${user?.id ?? "anon"}`, { known: TRACKER_COLUMN_KEYS });
  const shown = TRACKER_COLUMNS.filter((column) => column.locked || columns.show(column.key));

  const [order, chooseOrder] = useTrackerOrder(user?.id);
  const stageColumnsHidden = useMediaQuery(RAIL_QUERY);
  const belowLaptop = useMediaQuery(BELOW_LAPTOP_QUERY);

  const today = useMemo(() => new Date(), []);
  const tracker = useMemo(
    () => buildTracker({ rows: data.rows, orders: data.orders, deadlines: data.deadlines, nearDays: data.nearDays, labelOf, filters: f.query, today, order, activity: data.activity }),
    [data.rows, data.orders, data.deadlines, data.nearDays, data.activity, labelOf, f.query, today, order],
  );
  const { sorted: visible, sort, toggle } = useTableSort(tracker.sors, TRACKER_SORT);
  const paging = usePaging(visible);
  const exportRows = useMemo(() => trackerExportRows(visible, today), [visible, today]);

  const page = (children, toolbar) => (
    <PageShell title="Purchasing Dashboard" description="Where every project's buying stands, and what to do next." tabs={tabs} toolbar={toolbar}>
      {children}
    </PageShell>
  );

  if (data.isLoading) return page(<PageLoading label="Purchasing Dashboard" />);
  if (data.isError) return page(<QueryError title="The Purchasing Dashboard could not be loaded." onRetry={data.refetch} />);
  if (data.rows.length === 0 && data.orders.length === 0) {
    return page(<EmptyState icon={LayoutDashboard} title="Nothing outstanding" description="No SOR you can read has buying left to do." />);
  }

  const { stages } = tracker;
  const toggleStage = (key) => f.set("stage")(f.values.stage === key ? ALL : key);
  const lateOrders = tracker.orders.filter((order) => order.late).length;
  const valueOpen = valueOpenByCurrency(tracker.orders);

  const stats = [
    ...stages.map((stage) => ({
      label: stage.label,
      value: stage.count,
      sub: pluralize(stage.sorCount, "SOR"),
      onClick: () => toggleStage(stage.key),
    })),
    { label: "Late orders", value: lateOrders, tone: "attention", sub: "past their ageing rule", onClick: () => f.set("next")(NEXT_FILTER.LATE) },
  ];

  const picked = visible.findIndex((sor) => sor.key === recordId);
  const panelSor = !suspended && picked >= 0 ? visible[picked] : null;
  const openOnKey = (event, key) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      open(key);
    }
  };

  // Money is not a stage, so its chip is the last in the row and is not a button.
  const valueOpenChip =
    valueOpen.length > 0 ? (
      <p
        className="flex min-h-8 flex-wrap items-center gap-x-1.5 rounded-lg border border-border px-2.5 py-1 text-xs text-muted-foreground"
        aria-label="Value of open orders, pre-tax"
      >
        Value open{" "}
        {valueOpen.map((v, index) => (
          <span key={v.currency ?? "none"}>
            {index > 0 && "· "}
            <span className="font-semibold tabular-nums text-foreground">{formatAmount(v.total, v.currency)}</span>
          </span>
        ))}
      </p>
    ) : null;

  // On a tablet one chip stays on the line (the rest fold into Filters), so the
  // download button does not drop onto a row of its own.
  const toolbar = (
    <FilterBar
      inlineChips={belowLaptop ? 1 : undefined}
      {...trackerBar(f, data, { list: TRACKER_COLUMNS, hidden: columns.hidden, toggle: columns.toggle }, exportRows, { order, choose: chooseOrder })}
    />
  );

  return page(
    <div className="flex flex-col gap-6">
      <StageChips stats={stats} end={valueOpenChip} />

      {visible.length === 0 ? (
        <EmptyState icon={FolderKanban} title="No SOR matches" description="Change the search or the filters." />
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <div className="overflow-x-auto">
            <Table tableId="purchasing-tracker" stackOnPhone className="xl:min-w-[62rem]">
              <TableHeader>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  {shown.map((column) =>
                    column.stage ? (
                      // A stage circle column does not sort: its circles are the same shape for every row.
                      <TableHead key={column.key} phone="hide" className={cn(HEAD, STAGE_HEAD, STAGE_HIDDEN_NARROW, column.key === "filed" && FILED_NARROW)}>
                        <StageHeadLabel label={column.label} />
                      </TableHead>
                    ) : (
                      <SortHead
                        key={column.key}
                        id={column.key}
                        sortKey={column.key}
                        sort={sort}
                        onSort={toggle}
                        phone={column.key === "sor" ? "title" : "meta"}
                        className={cn(
                          HEAD,
                          column.key === "sor" && "lg:min-w-[15rem] 2xl:min-w-[18rem]",
                          column.key === "next-move" && NEXT_MOVE_WIDTH,
                        )}
                      >
                        {column.label}
                      </SortHead>
                    ),
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {paging.rows.map((sor) => {
                  const states = stageStates(sor);
                  return (
                    <TableRow
                      key={sor.key}
                      tabIndex={0}
                      aria-label={`${sor.name}, open`}
                      data-state={recordId === sor.key ? "selected" : undefined}
                      className={cn("cursor-pointer", sor.lateCount > 0 && "bg-destructive/5 hover:bg-destructive/10")}
                      onClick={() => open(sor.key)}
                      onKeyDown={(event) => openOnKey(event, sor.key)}
                    >
                      {shown.map((column) => {
                        if (column.key === "sor") {
                          // "Direct request" and "No SOR" are words, not numbers, so they are not mono.
                          const word = sor.direct || sor.noSor ? sor.short : undefined;
                          return (
                            <IdentityCell
                              key={column.key}
                              hairline={sor.direct}
                              reference={word ? undefined : sor.short}
                              word={word}
                              name={sor.noSor ? "Orders with no SOR" : sor.projectTitle}
                              search={f.search}
                            >
                              <AwardedBadge date={data.awards?.get(sor.key)} className="mt-1" />
                              {/* Below 1280px the five stage counts ride under the SOR as a mini-row. */}
                              {stageColumnsHidden && (
                              <span className="mt-1.5 flex gap-1.5">
                                {TRACKER_STAGES.map((stage, index) => (
                                  <StageCircle key={stage.key} stage={stage} state={states[index]} />
                                ))}
                              </span>
                              )}
                            </IdentityCell>
                          );
                        }
                        if (column.stage) {
                          const index = TRACKER_STAGES.findIndex((stage) => stage.key === column.key);
                          return (
                            <TableCell key={column.key} phone="hide" className={cn("px-1.5 text-center", STAGE_HIDDEN_NARROW, column.key === "filed" && FILED_NARROW)}>
                              <span className="inline-flex">
                                <StageCircle stage={column.stage} state={states[index]} />
                              </span>
                            </TableCell>
                          );
                        }
                        if (column.key === "next-move") {
                          return (
                            <TableCell key={column.key} className={cn(NEXT_MOVE_WIDTH, "lg:max-w-[18rem]")}>
                              <MoveText next={sor.next} />
                            </TableCell>
                          );
                        }
                        return (
                          // "No client deadline" fits on one line in 8.5rem, on a tablet too; with the SOR at 15rem the table stays inside a 1280px laptop instead of cutting the Deadline off.
                          <TableCell key={column.key} className="md:min-w-[8.5rem]">
                            <div className="flex flex-col gap-0.5">
                              <DeadlineText deadline={sor.deadline} />
                              <Age days={sor.ageDays} late={sor.lateCount > 0} />
                            </div>
                          </TableCell>
                        );
                      })}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          <TablePager {...paging} noun="SORs" />
        </div>
      )}

      <SlideOver
        record={panelSor}
        icon={FolderKanban}
        crumb="Purchasing Dashboard"
        identity={sorIdentity}
        index={Math.max(picked, 0)}
        total={visible.length}
        onStep={(direction) => visible[picked + direction] && step(visible[picked + direction].key)}
        onClose={close}
      >
        {(sor) => (
          <SorPanel
            sor={sor}
            labelOf={labelOf}
            search={f.search}
            today={today}
            onOpenRow={handlers.onOpenRow}
            onOpenOrder={handlers.onOpenOrder}
            onOpenSor={handlers.onOpenSor}
            canOpenSor={handlers.canOpenSor}
          />
        )}
      </SlideOver>
    </div>,
    toolbar,
  );
}
