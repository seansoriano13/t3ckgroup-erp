import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Navigate, useSearchParams } from "react-router";
import { CircleCheck, Plus, Wrench } from "lucide-react";

import ProtectedRoute from "../../components/ProtectedRoute";
import StatusBadge from "../../components/StatusBadge";
import HighlightText from "../../components/HighlightText";
import AddRepairDialog from "../../components/repairs/AddRepairDialog";
import RepairDetail from "../../components/repairs/RepairDetail";
import { repairKeys } from "../../components/repairs/repairKeys";
import { IdentityCell } from "../../components/purchasing/list/IdentityCell";
import { StateCell, STATE_HEAD_CLASS } from "../../components/purchasing/list/StateCell";
import PageShell from "../../components/ui/PageShell";
import EmptyState from "../../components/ui/EmptyState";
import QueryError from "../../components/ui/QueryError";
import PageLoading from "../../components/ui/PageLoading";
import TabGroup from "../../components/ui/TabGroup";
import SlideOver from "../../components/ui/SlideOver";
import FilterBar from "../../components/ui/FilterBar";
import { FilterSelect } from "../../components/ui/FilterDropdown";
import { TablePager } from "../../components/ui/TablePager";
import { Button } from "../../components/ui/button";
import { SortHead, Table, TableBody, TableCell, TableHeader, TableRow } from "../../components/ui/table";
import { usePaging } from "../../hooks/usePaging";
import { useTableSort } from "../../hooks/useTableSort";
import { useAuth } from "../../context/AuthContext";
import { canReadRepairs, canWriteRepairs, getPermissionContext } from "../../utils/permissions";
import { repairService } from "../../services/repairService";
import { listDate } from "../../utils/listDates";
import { daysLabel, daysWaiting, forLabel, matchesRepair, repairStateLabel } from "../../utils/repairs";
import { REPAIR_CLOSE_STATES, REPAIR_STATE, REPAIR_STATE_LABELS, REPAIR_STATE_TONES } from "../../constants/repairs";

/**
 * The Repair list (#2011): every item rated NA on a Transmittal, or added by hand, until it is fixed,
 * replaced, returned to the supplier or written off. Longest wait on top. `?item=<id>` opens one item.
 */

const TAB = { OPEN: "open", CLOSED: "closed" };
const ANY = "any";
const OUTCOME_OPTIONS = [
  { value: ANY, label: "Any outcome" },
  ...REPAIR_CLOSE_STATES.map((value) => ({ value, label: REPAIR_STATE_LABELS[value] })),
];

const COLUMNS = [
  { id: "item", label: "Item", phone: "title" },
  { id: "fault", label: "What is wrong", phone: "meta" },
  // A phone card holds three lines: what is wrong, who has it and the wait. The rest is on the item.
  { id: "for", label: "For", phone: "hide" },
  { id: "holder", label: "With", phone: "meta" },
  { id: "next", label: "Next step", phone: "hide" },
  { id: "days", label: "Waiting", phone: "meta" },
  { id: "state", label: "State", phone: "badge" },
];

const SORT = {
  item: (r) => r.product,
  fault: (r) => r.fault,
  for: forLabel,
  holder: (r) => r.holderName,
  next: (r) => r.nextDate,
  days: (r) => daysWaiting(r),
  state: (r) => repairStateLabel(r.state),
};

const HEAD = "text-label font-bold uppercase tracking-wider";
// What is wrong and Next step are long; on a tablet Next step is left to the item.
const TABLET_HIDE = "md:max-lg:hidden";

function RepairList({ canWrite }) {
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState(TAB.OPEN);
  const [outcome, setOutcome] = useState(ANY);
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);

  const { data: rows = [], isLoading, isError, refetch } = useQuery({
    queryKey: repairKeys.list,
    queryFn: () => repairService.list(),
  });

  const term = search.trim().toLowerCase();
  const matched = rows.filter((row) => !term || matchesRepair(row, term));
  const openRows = matched.filter((row) => row.state === REPAIR_STATE.OPEN);
  const closedRows = matched.filter((row) => row.state !== REPAIR_STATE.OPEN && (outcome === ANY || row.state === outcome));
  // Longest wait first, until a column is picked.
  const inTab = [...(tab === TAB.OPEN ? openRows : closedRows)].sort((a, b) => daysWaiting(b) - daysWaiting(a));
  const { sorted: visible, sort, toggle } = useTableSort(inTab, SORT);
  const paging = usePaging(visible);

  const openId = params.get("item");
  const openItem = rows.find((row) => row.id === openId) ?? null;
  const index = visible.findIndex((row) => row.id === openId);
  const show = (id) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (id) next.set("item", id);
        else next.delete("item");
        return next;
      },
      { replace: Boolean(openId) },
    );

  const toolbar = (
    <>
      <TabGroup
        variant="pill"
        size="sm"
        activeTab={tab}
        onChange={setTab}
        tabs={[
          { value: TAB.OPEN, label: "Open", badge: openRows.length },
          { value: TAB.CLOSED, label: "Closed", badge: closedRows.length },
        ]}
      />
      <FilterBar
        search={{ value: search, onChange: setSearch, placeholder: "Search repairs" }}
        chips={
          tab === TAB.CLOSED ? (
            <FilterSelect
              icon={CircleCheck}
              label="Outcome"
              options={OUTCOME_OPTIONS}
              value={outcome}
              onChange={setOutcome}
              allValue={ANY}
              className="h-9 w-auto gap-2 px-2.5"
              wrapperClassName="w-auto shrink-0"
            />
          ) : null
        }
        hasActiveFilters={search !== "" || outcome !== ANY}
        onClearAll={() => {
          setSearch("");
          setOutcome(ANY);
        }}
      />
    </>
  );

  return (
    <PageShell
      title="Repairs"
      description="Items that need work, until they are fixed, replaced or returned."
      action={
        canWrite && (
          <Button onClick={() => setAdding(true)} className="gap-1.5">
            <Plus size={14} />
            Add item
          </Button>
        )
      }
      toolbar={toolbar}
    >
      {isLoading && <PageLoading label="Repairs" />}
      {isError && <QueryError title="Repairs could not be loaded." onRetry={refetch} />}
      {!isLoading && !isError && openId && !openItem && (
        <p role="status" className="mb-3 text-sm text-muted-foreground">
          That item could not be found.
        </p>
      )}

      {!isLoading && !isError && visible.length === 0 && (
        <EmptyState
          icon={Wrench}
          title={rows.length === 0 ? "Nothing to repair" : "No matching items"}
          description={
            rows.length === 0
              ? "An item rated NA on a Transmittal shows here by itself."
              : "Try another tab or clear the filters."
          }
        />
      )}

      {!isLoading && !isError && visible.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <div className="overflow-x-auto">
            <Table tableId="repairs" stackOnPhone className="lg:min-w-[56rem]">
              <TableHeader>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  {COLUMNS.map(({ id, label, phone }) => (
                    <SortHead
                      key={id}
                      phone={phone}
                      id={id}
                      sortKey={id}
                      sort={sort}
                      onSort={toggle}
                      className={`${HEAD} ${id === "state" ? STATE_HEAD_CLASS : ""} ${id === "next" ? TABLET_HIDE : ""}`}
                    >
                      {label}
                    </SortHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {paging.rows.map((row) => (
                  <TableRow key={row.id} className="cursor-pointer" onClick={() => show(row.id)}>
                    <IdentityCell
                      reference={row.transmittalNumber}
                      word={row.transmittalNumber ? undefined : "Added by hand"}
                      name={row.product}
                      search={search}
                    >
                      {row.state === REPAIR_STATE.OPEN && row.ratedGoodAt && (
                        <StatusBadge label="Now rated good" theme="green" />
                      )}
                    </IdentityCell>
                    <TableCell className="max-w-[18rem] break-words">
                      <span className="line-clamp-2">
                        <HighlightText text={row.fault} search={search} />
                      </span>
                    </TableCell>
                    <TableCell className="max-w-[14rem] break-words">{forLabel(row)}</TableCell>
                    <TableCell>{row.holderName ?? "Nobody yet"}</TableCell>
                    <TableCell className={`max-w-[14rem] break-words ${TABLET_HIDE}`}>
                      {[row.nextStep, row.nextDate && listDate(row.nextDate)].filter(Boolean).join(" · ") || "—"}
                    </TableCell>
                    <TableCell className="whitespace-nowrap font-semibold tabular-nums">{daysLabel(daysWaiting(row))}</TableCell>
                    <StateCell state={row.state} label={repairStateLabel(row.state)} tones={REPAIR_STATE_TONES} />
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <TablePager {...paging} noun="items" />
        </div>
      )}

      <SlideOver
        record={openItem}
        icon={Wrench}
        crumb="Repairs"
        identity={(item) => ({
          ref: item.transmittalNumber ?? "By hand",
          monoRef: Boolean(item.transmittalNumber),
          title: item.product,
          badge: <StatusBadge label={repairStateLabel(item.state)} theme={REPAIR_STATE_TONES[item.state] ?? "mauve"} />,
        })}
        index={Math.max(index, 0)}
        total={index < 0 ? 1 : visible.length}
        onStep={(step) => visible[index + step] && show(visible[index + step].id)}
        onClose={() => show(null)}
      >
        {(item) => <RepairDetail item={item} canWrite={canWrite} />}
      </SlideOver>
      {adding && <AddRepairDialog onClose={() => setAdding(false)} />}
    </PageShell>
  );
}

function RepairsGate() {
  const { user } = useAuth();
  const ctx = getPermissionContext(user);
  if (!canReadRepairs(ctx)) return <Navigate to="/" replace />;
  return <RepairList canWrite={canWriteRepairs(ctx)} />;
}

export default function RepairsPage() {
  return (
    <ProtectedRoute>
      <RepairsGate />
    </ProtectedRoute>
  );
}
