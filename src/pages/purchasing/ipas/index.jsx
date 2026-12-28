import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router";
import { Building2, Calculator, CircleDot, Eye, Layers, Plus, ReceiptText, Settings2 } from "lucide-react";

import ProtectedRoute from "../../../components/ProtectedRoute";
import PageShell from "../../../components/ui/PageShell";
import EmptyState from "../../../components/ui/EmptyState";
import QueryError from "../../../components/ui/QueryError";
import PageLoading from "../../../components/ui/PageLoading";
import TabGroup from "../../../components/ui/TabGroup";
import FilterBar from "../../../components/ui/FilterBar";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { BELOW_LAPTOP_QUERY } from "../../../hooks/useScreenBand";
import { FilterSelect } from "../../../components/ui/FilterDropdown";
import { Button } from "../../../components/ui/button";
import { TablePager } from "../../../components/ui/TablePager";
import { SortHead, Table, TableBody, TableHeader, TableRow } from "../../../components/ui/table";
import { usePaging } from "../../../hooks/usePaging";
import { useTableSort } from "../../../hooks/useTableSort";
import { useAuth } from "../../../context/AuthContext";
import IpasRow from "../../../components/ipas/IpasRow";
import NewIpasDialog from "../../../components/ipas/NewIpasDialog";
import { ipasListKey } from "../../../components/ipas/ipasKeys";
import { ipasService } from "../../../services/ipasService";
import { canReadIpas, getPermissionContext } from "../../../utils/permissions";
import { filterIpas, formatAmount } from "../../../utils/ipas";
import { ipasTotalsByCurrency } from "../../../utils/ipasFigures";
import { IPAS_EXPORT_HEADER, ipasExportRows } from "../../../utils/ipasListExport";
import { IPAS_VIEW, IPAS_VIEW_LABELS, inIpasView, withIpasFigures } from "../../../utils/ipasListViews";
import { askPriorityRank, comparePaymentForecast } from "../../../utils/ipasPaymentAsk";
import ExportButton from "../../../components/purchasing/list/ExportButton";
import ColumnsMenu from "../../../components/purchasing/list/ColumnsMenu";
import { useHiddenColumns } from "../../../hooks/useHiddenColumns";
import { shownColumns } from "../../../utils/columnOrder";
import {
  IPAS_COMPUTATION_STATUSES,
  IPAS_COMPUTATION_STATUS_LABELS,
  IPAS_COSTING_SECTION,
  IPAS_PURPOSES,
  IPAS_PURPOSE_LABELS,
  IPAS_SECTION_3_APPROVED_FILTER,
  IPAS_STATE,
  IPAS_STATE_FILTER_ALL,
  IPAS_ON_HOLD_FILTER,
  IPAS_PAYMENT_STATUSES,
  IPAS_PAYMENT_STATUS_LABELS,
  IPAS_STATUSES,
  IPAS_STATUS_LABELS,
  ipasSectionNo,
} from "../../../constants/ipas";
import { useLaptopBand } from "@/hooks/useScreenBand";

/**
 * The IPAS list (issue #242, spec #241), a Register: every IPAS the signed-in
 * employee may read, with level-2 pills for open, filed and cancelled and
 * filters for entity and Purpose. Reached by Purchasing access, Finance access,
 * Super Admins and the sign-off lists; the database returns nothing to anyone
 * else. Purchasing raises one from here.
 */

const HEAD = "text-label font-bold uppercase tracking-wider";
const CHIP = "h-9 w-auto gap-2 px-2.5";
const CHIP_WRAPPER = "w-auto shrink-0";
const ALL = "__all__";

// Supplier, Entity, Project / SO, Raised, Raised by and the payment columns hide below lg so the number, Purpose,
// Costing, Amount, Remaining balance and Status stay in view.
const NARROW_HIDDEN = new Set(["Entity", "Project / SO", "Raised", "Raised by", "Payment scheme", "DP", "FP"]);
// These four also hide on a tablet (768 to 1023px), so Amount and Remaining balance stay in view.
// On a tablet Payment status moves under the IPAS Status and the Odoo PO under the supplier (IpasRow), so the row fits
// without scrolling sideways.
const TABLET_HIDDEN = new Set(["Odoo PO", "Expected", "Payment status", "Priority", "Withholding", "Purpose", "Costing"]);
const TABLET_HIDE = "md:max-lg:hidden";
// The sheet's money columns (#596): worked out by the IPAS figures, in each PO's currency.
const MONEY_HEADINGS = ["Amount", "Payment scheme", "DP", "FP", "Remaining balance"];
const MONEY_RIGHT = new Set(["Amount", "DP", "FP", "Remaining balance"]);

const IPAS_SORT = {
  ipas: (r) => r.number,
  "odoo-po": (r) => r.po_number,
  supplier: (r) => r.supplier,
  entity: (r) => r.entity,
  purpose: (r) => IPAS_PURPOSE_LABELS[r.purpose],
  costing: (r) => IPAS_COMPUTATION_STATUSES.indexOf(r.computation_status),
  "project-so": (r) => r.sors[0]?.salesReference ?? r.sors[0]?.sorCode,
  raised: (r) => new Date(r.created_at).getTime(),
  "raised-by": (r) => r.creator?.name,
  amount: (r) => r.figures.amount,
  "payment-scheme": (r) => r.figures.paymentScheme,
  dp: (r) => r.figures.downPayment,
  fp: (r) => r.figures.fullPayment,
  "remaining-balance": (r) => r.figures.remainingBalance,
  // A cancelled IPAS has no IPAS Status (its cell says Cancelled): it sorts after every status.
  status: (r) => (r.figures.status ? IPAS_STATUSES.indexOf(r.figures.status) : IPAS_STATUSES.length),
  // No day sorts last (#2004).
  expected: (r) => r.expected_on ?? null,
  // The open ask's priority, Very High first; an IPAS with no open ask sorts last.
  priority: (r) => (r.figures.paymentAsk ? askPriorityRank(r.figures.paymentAsk.priority) : null),
  withholding: (r) => (r.source === "local" ? (r.withholding ?? "") : null),
  "payment-status": (r) => (r.figures.paymentStatus ? IPAS_PAYMENT_STATUSES.indexOf(r.figures.paymentStatus) : IPAS_PAYMENT_STATUSES.length),
};

const STATUS_OPTIONS = [
  { value: ALL, label: "Any IPAS Status" },
  ...IPAS_STATUSES.map((value) => ({ value, label: IPAS_STATUS_LABELS[value] })),
  { value: IPAS_ON_HOLD_FILTER, label: "On-Hold" },
];

const PAYMENT_STATUS_OPTIONS = [
  { value: ALL, label: "Any Payment status" },
  ...IPAS_PAYMENT_STATUSES.map((value) => ({ value, label: IPAS_PAYMENT_STATUS_LABELS[value] })),
];

const COSTING_OPTIONS = [
  { value: ALL, label: "Any costing status" },
  ...IPAS_COMPUTATION_STATUSES.map((value) => ({ value, label: IPAS_COMPUTATION_STATUS_LABELS[value] })),
  { value: IPAS_SECTION_3_APPROVED_FILTER, label: `Section ${ipasSectionNo(IPAS_COSTING_SECTION)} approved` },
];

const PURPOSE_OPTIONS = [
  { value: ALL, label: "Any Purpose" },
  ...IPAS_PURPOSES.map((value) => ({ value, label: IPAS_PURPOSE_LABELS[value] })),
];

const VIEW_OPTIONS = [
  { value: ALL, label: "All IPAS" },
  ...Object.values(IPAS_VIEW).map((value) => ({ value, label: IPAS_VIEW_LABELS[value] })),
];

const slug = (heading) => heading.toLowerCase().replace(/[^a-z0-9]+/g, "-");

// Every column of the list, in order: the headings and each row's cells are both drawn from this list, so moving a
// line here moves the column. The IPAS number is always shown; the rest can be hidden with the column picker.
// There is no State column: the Open, Filed and Cancelled tabs already say it, Done means filed, and a cancelled
// IPAS says Cancelled in its Status cell.
const LIST_HEADINGS = [
  "IPAS",
  "Odoo PO",
  "Status",
  "Expected",
  "Payment status",
  "Priority",
  "Withholding",
  "Entity",
  "Purpose",
  "Costing",
  "Project / SO",
  "Raised",
  "Raised by",
  ...MONEY_HEADINGS,
];
const LOCKED_HEADING = "IPAS";
// Someone who has never chosen columns starts without these three; a saved choice (even "show all") is kept.
const DEFAULT_HIDDEN_COLUMNS = ["raised-by", "dp", "fp"];
// In the laptop band (ADR 0051) Purpose and Costing start hidden too, so Project / SO fits.
const LAPTOP_HIDDEN_COLUMNS = [...DEFAULT_HIDDEN_COLUMNS, "purpose", "costing"];
// A column's place on a phone card (Table `stackOnPhone`); a heading not listed is hidden there.
const PHONE_ROLE = { IPAS: "title", Status: "badge", Expected: "meta", "Odoo PO": "meta", Purpose: "meta", Amount: "meta" };

const COLUMNS = LIST_HEADINGS.map((heading) => ({ key: slug(heading), label: heading, locked: heading === LOCKED_HEADING }));
const KNOWN_COLUMN_KEYS = COLUMNS.map((column) => column.key);

// The state tab a view needs: Raised by me and the Payment Forecast span every state, the rest are about open IPAS.
const viewState = (view) => (view === IPAS_VIEW.MINE || view === IPAS_VIEW.PAYMENT_FORECAST ? IPAS_STATE_FILTER_ALL : IPAS_STATE.OPEN);

function IpasList() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const permissionContext = getPermissionContext(user);
  const { hasPurchasingFlow, isSuperAdmin } = permissionContext;
  // The database returns nothing to someone it refuses (ipas_can_read): say so instead of "No IPAS yet" (E5).
  const mayRead = canReadIpas(permissionContext);
  // The option lists: Purchasing access and Super Admins.
  const canEditSettings = hasPurchasingFlow || isSuperAdmin;

  // A link from the sidebar count opens a view already picked (?view=payment_forecast).
  const [searchParams] = useSearchParams();
  const linkedView = Object.values(IPAS_VIEW).find((value) => value === searchParams.get("view")) ?? null;
  const initialView = linkedView;
  const [view, setView] = useState(initialView);
  const [state, setState] = useState(initialView ? viewState(initialView) : IPAS_STATE.OPEN);
  const [entity, setEntity] = useState(null);
  const [purpose, setPurpose] = useState(null);
  const [costing, setCosting] = useState(null);
  const [status, setStatus] = useState(null);
  const [paymentStatus, setPaymentStatus] = useState(null);
  const [search, setSearch] = useState("");

  const [creating, setCreating] = useState(false);
  // Remembered per employee on this browser.
  const inLaptopBand = useLaptopBand();
  const columns = useHiddenColumns(`erp_ipas_columns_${user?.id ?? "anon"}`, {
    defaults: inLaptopBand ? LAPTOP_HIDDEN_COLUMNS : DEFAULT_HIDDEN_COLUMNS,
    known: KNOWN_COLUMN_KEYS,
  });
  // Clicking the sidebar count while already here picks the view too.
  const [seenLink, setSeenLink] = useState(linkedView);
  if (linkedView !== seenLink) {
    setSeenLink(linkedView);
    if (linkedView) {
      setView(linkedView);
      setState(viewState(linkedView));
    }
  }
  const visibleColumns = shownColumns(COLUMNS, columns.show);

  // isPending, not isLoading: while a retry is paused (tab in the background, or offline) the query is
  // neither loading nor failed, and the page must not fall through to "No IPAS yet" (#1235).
  const { data: listed = [], isPending: isLoading, isError, refetch } = useQuery({
    queryKey: ipasListKey,
    queryFn: () => ipasService.list(),
  });
  // Every money figure comes from the IPAS figures, never worked out in the row.
  const rows = useMemo(() => withIpasFigures(listed), [listed]);

  const entityOptions = useMemo(
    () => [
      { value: ALL, label: "Any entity" },
      ...[...new Set(rows.map((r) => r.entity).filter(Boolean))].sort().map((e) => ({ value: e, label: e })),
    ],
    [rows],
  );

  // Search, entity and Purpose narrow first; the state pills count within that.
  const viewed = useMemo(() => (view ? rows.filter((row) => inIpasView(row, view, user?.id)) : rows), [rows, view, user?.id]);
  const scoped = useMemo(
    () => filterIpas(viewed, { entity, purpose, computationStatus: costing, status, paymentStatus, search }),
    [viewed, entity, purpose, costing, status, paymentStatus, search],
  );
  const filtered = useMemo(() => filterIpas(scoped, { state }), [scoped, state]);
  // The Payment Forecast reads Very High first, then the oldest ask, until a column header is clicked.
  const forecastOrdered = useMemo(
    () => (view === IPAS_VIEW.PAYMENT_FORECAST ? [...filtered].sort(comparePaymentForecast) : filtered),
    [filtered, view],
  );
  const { sorted: visible, sort, toggle } = useTableSort(forecastOrdered, IPAS_SORT);
  const paging = usePaging(visible);

  const count = (s) => filterIpas(scoped, { state: s }).length;
  const hasActiveFilters = view !== null || search !== "" || entity !== null || purpose !== null || costing !== null || status !== null || paymentStatus !== null;

  // Totals of the rows shown (every page), one line per currency: currencies are never added together.
  const totals = useMemo(() => ipasTotalsByCurrency(visible), [visible]);

  // The rows shown, in the order shown, as the sheet's columns. Only what the list itself shows.
  const exportRows = useMemo(() => ipasExportRows(visible), [visible]);

  const belowLaptop = useMediaQuery(BELOW_LAPTOP_QUERY);

  // A view sets the state tab it needs: the first three are about open IPAS, Raised by me spans them all.
  const pickView = (next) => {
    setView(next);
    if (next) setState(viewState(next));
  };

  const toolbar = (
    <>
      <TabGroup
        variant="pill"
        size="sm"
        activeTab={state}
        onChange={setState}
        tabs={[
          { value: IPAS_STATE.OPEN, label: "Open", badge: count(IPAS_STATE.OPEN) },
          { value: IPAS_STATE.FILED, label: "Filed", badge: count(IPAS_STATE.FILED) },
          { value: IPAS_STATE.CANCELLED, label: "Cancelled", badge: count(IPAS_STATE.CANCELLED) },
          { value: IPAS_STATE_FILTER_ALL, label: "All", badge: scoped.length },
        ]}
      />
      {/* Its own full row under the tabs, on one line; below the laptop band the two status chips fold into Filters. */}
      {/* The wrapper keeps that row at every width: FilterBar's own sm:flex-1 and PageShell's laptop stretch had put the bar beside the tabs and off the right edge. */}
      <div data-toolbar-no-stretch className="flex min-w-0 basis-full">
        <FilterBar
          className="sm:flex-nowrap"
          inlineChips={belowLaptop ? 0 : undefined}
          search={{ value: search, onChange: setSearch, placeholder: "Search IPAS, PO, supplier, SO, SOR or project" }}
          chips={
            <>
              <FilterSelect
                icon={CircleDot}
                label="IPAS Status"
                options={STATUS_OPTIONS}
                value={status ?? ALL}
                onChange={(v) => setStatus(v === ALL ? null : v)}
                allValue={ALL}
                className={CHIP}
                wrapperClassName={CHIP_WRAPPER}
              />
              <FilterSelect
                icon={CircleDot}
                label="Payment status"
                options={PAYMENT_STATUS_OPTIONS}
                value={paymentStatus ?? ALL}
                onChange={(v) => setPaymentStatus(v === ALL ? null : v)}
                allValue={ALL}
                className={CHIP}
                wrapperClassName={CHIP_WRAPPER}
              />
            </>
          }
          // The rest sit behind one Filters button, so the bar stays on one line.
          filters={
            <div className="grid gap-2 sm:grid-cols-2">
              <FilterSelect
                icon={Eye}
                label="View"
                options={VIEW_OPTIONS}
                value={view ?? ALL}
                onChange={(v) => pickView(v === ALL ? null : v)}
                allValue={ALL}
              />
              <FilterSelect
                icon={Building2}
                label="Entity"
                options={entityOptions}
                value={entity ?? ALL}
                onChange={(v) => setEntity(v === ALL ? null : v)}
                allValue={ALL}
              />
              <FilterSelect
                icon={Layers}
                label="Purpose"
                options={PURPOSE_OPTIONS}
                value={purpose ?? ALL}
                onChange={(v) => setPurpose(v === ALL ? null : v)}
                allValue={ALL}
              />
              <FilterSelect
                icon={Calculator}
                label="Costing"
                options={COSTING_OPTIONS}
                value={costing ?? ALL}
                onChange={(v) => setCosting(v === ALL ? null : v)}
                allValue={ALL}
              />
            </div>
          }
          activeCount={[view, entity, purpose, costing].filter((value) => value !== null).length}
          actions={
            <>
              <ColumnsMenu className="max-sm:hidden" columns={COLUMNS} hidden={columns.hidden} onToggle={columns.toggle} />
              <ExportButton name="ipas" sheetName="IPAS" header={IPAS_EXPORT_HEADER} rows={exportRows} />
            </>
          }
          hasActiveFilters={hasActiveFilters}
          onClearAll={() => {
            setView(null);
            setSearch("");
            setEntity(null);
            setPurpose(null);
            setCosting(null);
            setStatus(null);
            setPaymentStatus(null);
          }}
        />
      </div>
    </>
  );

  return (
    <>
      <PageShell
        title="IPAS"
        description="One per Odoo purchase order that needs one: its Odoo copy, payments and sign-offs."
        action={
          <>
            {canEditSettings && (
              <Button
                variant="outline"
                className="gap-1.5"
                onClick={() => navigate("/settings?tab=purchasing")}
              >
                <Settings2 size={14} />
                IPAS settings
              </Button>
            )}
            {hasPurchasingFlow && (
              <Button onClick={() => setCreating(true)} className="gap-1.5">
                <Plus size={14} />
                Raise IPAS
              </Button>
            )}
          </>
        }
        toolbar={toolbar}
      >
        {isLoading && <PageLoading label="IPAS" />}

        {isError && <QueryError title="IPAS could not be loaded." onRetry={refetch} />}

        {!isLoading && !isError && visible.length === 0 && (
          <EmptyState
            icon={ReceiptText}
            title={rows.length === 0 ? (mayRead ? "No IPAS yet" : "You don't have access to IPAS") : "No matching IPAS"}
            description={
              rows.length === 0
                ? !mayRead
                  ? "IPAS is for Purchasing, Finance, Logistics and the people on its sign-off lists. Ask HR or a Super Admin if you need it."
                  : "An IPAS is raised from an Odoo purchase order. Purchasing raises one when a purchase needs it."
                : "Nothing in this slice. Try another tab or clear the filters."
            }
          />
        )}

        {!isLoading && !isError && visible.length > 0 && (
          // No overflow-hidden here: the table's "Reset columns" sits just above this card.
          <div className="rounded-xl border border-border bg-card [&_thead_tr]:rounded-t-xl [&_th:first-child]:rounded-tl-xl [&_th:last-child]:rounded-tr-xl">
            <div>
              <Table tableId="ipas" resetAbove stackOnPhone className="lg:min-w-[60rem]">
                <TableHeader>
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    {visibleColumns.map(({ key, label }) => (
                      <SortHead
                        key={key}
                        id={key}
                        phone={PHONE_ROLE[label] ?? "hide"}
                        sortKey={key}
                        sort={sort}
                        onSort={toggle}
                        className={`${HEAD} ${MONEY_RIGHT.has(label) ? "text-right" : ""} ${NARROW_HIDDEN.has(label) ? "hidden lg:table-cell" : ""} ${TABLET_HIDDEN.has(label) ? TABLET_HIDE : ""}`}
                      >
                        {label}
                      </SortHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paging.rows.map((row) => (
                    <IpasRow
                      key={row.id}
                      row={row}
                      search={search}
                      columns={visibleColumns}
                      onOpen={(id) => navigate(`/purchasing/ipas/${id}`)}
                    />
                  ))}
                </TableBody>
              </Table>
            </div>
            <div
              className="flex flex-wrap items-baseline gap-x-6 gap-y-1 border-t border-border bg-muted/30 px-4 py-2.5 text-xs"
              data-testid="ipas-totals"
            >
              <span className="font-bold uppercase tracking-wider text-muted-foreground">Totals for {visible.length} shown</span>
              {totals.map((total) => (
                <span key={total.currency ?? "none"} className="tabular-nums text-foreground" data-testid="ipas-total">
                  <span className="font-semibold">{total.currency ?? "No currency"}</span>
                  {" · Amount "}
                  <span data-testid="ipas-total-amount">{formatAmount(total.amount, total.currency)}</span>
                  {" · Remaining balance "}
                  <span data-testid="ipas-total-remaining">{formatAmount(total.remainingBalance, total.currency)}</span>
                </span>
              ))}
            </div>
            <TablePager {...paging} noun="IPAS" />
          </div>
        )}
      </PageShell>

      <NewIpasDialog
        open={creating}
        onOpenChange={setCreating}
        onCreated={(row) => navigate(`/purchasing/ipas/${row.id}`)}
      />
    </>
  );
}

// Every employee reaches the route; what they see is the database's decision
// (ipas_can_read), and the navigation only offers it to the readers.
export default function IpasListPage() {
  return (
    <ProtectedRoute>
      <IpasList />
    </ProtectedRoute>
  );
}
