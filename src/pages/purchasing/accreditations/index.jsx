import { Fragment, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { BadgeCheck, CircleDot, Layers, Plus } from "lucide-react";

import ProtectedRoute from "@/components/ProtectedRoute";
import AccreditationRow from "@/components/accreditation/AccreditationRow";
import BatchInviteDialog from "@/components/accreditation/BatchInviteDialog";
import NewInviteDialog from "@/components/accreditation/NewInviteDialog";
import { accreditationKeys } from "@/components/accreditation/accreditationKeys";
import ExportButton from "@/components/purchasing/list/ExportButton";
import { Button } from "@/components/ui/button";
import EmptyState from "@/components/ui/EmptyState";
import FilterBar from "@/components/ui/FilterBar";
import { FilterSelect } from "@/components/ui/FilterDropdown";
import PageLoading from "@/components/ui/PageLoading";
import PageShell from "@/components/ui/PageShell";
import QueryError from "@/components/ui/QueryError";
import TabGroup from "@/components/ui/TabGroup";
import { SortHead, Table, TableBody, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TablePager } from "@/components/ui/TablePager";
import {
  ACCREDITATION_CLOSED_STATUSES,
  ACCREDITATION_STATUSES,
  ACCREDITATION_STATUS_LABELS,
  APPLICANT_KINDS,
  APPLICANT_KIND_LABELS,
  accreditationState,
} from "@/constants/accreditation";
import { useAuth } from "@/context/AuthContext";
import { usePaging } from "@/hooks/usePaging";
import { useTableSort } from "@/hooks/useTableSort";
import { accreditationService } from "@/services/accreditationService";
import { listDate } from "@/utils/listDates";
import { getPermissionContext } from "@/utils/permissions";

const HEAD = "text-label font-bold uppercase tracking-wider";
const CHIP = "h-9 w-auto gap-2 px-2.5";
const CHIP_WRAPPER = "w-auto shrink-0";
const ALL = "__all__";

const isClosed = (row) => Boolean(row.invite?.cancelled_at) || ACCREDITATION_CLOSED_STATUSES.includes(row.status);
const inTab = (row, tab) => tab === "all" || (tab === "closed") === isClosed(row);

const SORT = {
  application: (r) => r.invite?.company_name,
  email: (r) => r.invite?.email,
  "invited-by": (r) => r.invite?.creator?.name,
  submitted: (r) => (r.submitted_at ? new Date(r.submitted_at).getTime() : null),
  opened: (r) => (r.invite?.first_opened_at ? new Date(r.invite.first_opened_at).getTime() : null),
  state: (r) => ACCREDITATION_STATUSES.indexOf(r.status),
};
const HEADINGS = [
  { key: "application", label: "Application", phone: "title" },
  { key: "email", label: "Email", phone: "hide", className: "hidden lg:table-cell" },
  { key: "invited-by", label: "Invited by", phone: "hide", className: "hidden lg:table-cell" },
  { key: "submitted", label: "Submitted", phone: "meta" },
  { key: "opened", label: "First opened", phone: "meta" },
  { key: "state", label: "State", phone: "badge" },
];

const STATUS_OPTIONS = [
  { value: ALL, label: "Any status" },
  ...ACCREDITATION_STATUSES.map((value) => ({ value, label: ACCREDITATION_STATUS_LABELS[value] })),
];
const KIND_OPTIONS = [
  { value: ALL, label: "Any kind" },
  ...APPLICANT_KINDS.map((value) => ({ value, label: APPLICANT_KIND_LABELS[value] })),
];
const EXPORT_HEADER = ["Company", "Kind", "Email", "Invited by", "Submitted", "First opened", "Status"];

/**
 * Purchasing > Accreditations (#1548, spec #1547): every application, by state, status and kind. Read by
 * the roles that open at least one paper group; the database returns nothing to anyone else.
 */
function AccreditationList() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const context = getPermissionContext(user);
  const mayRead = context.isSuperAdmin || context.hasPurchasingFlow || context.hasFinanceFlow;
  const [tab, setTab] = useState("open");
  const [status, setStatus] = useState(null);
  const [kind, setKind] = useState(null);
  const [search, setSearch] = useState("");
  const [inviting, setInviting] = useState(false);
  const [batching, setBatching] = useState(false);

  const { data: access } = useQuery({ queryKey: accreditationKeys.access, queryFn: accreditationService.myAccess });
  const { data: rows = [], isPending, isError, refetch } = useQuery({
    queryKey: accreditationKeys.list,
    queryFn: accreditationService.list,
  });

  const scoped = useMemo(() => {
    const text = search.trim().toLowerCase();
    return rows.filter(
      (r) =>
        (!status || r.status === status) &&
        (!kind || r.kind === kind) &&
        (!text || `${r.invite?.company_name} ${r.invite?.email}`.toLowerCase().includes(text)),
    );
  }, [rows, status, kind, search]);
  const filtered = useMemo(() => scoped.filter((r) => inTab(r, tab)), [scoped, tab]);
  const { sorted, sort, toggle } = useTableSort(filtered, SORT);
  const paging = usePaging(sorted);
  const exportRows = useMemo(
    () =>
      sorted.map((r) => [
        r.invite?.company_name,
        APPLICANT_KIND_LABELS[r.kind],
        r.invite?.email,
        r.invite?.creator?.name ?? "",
        r.submitted_at ? listDate(r.submitted_at) : "",
        r.invite?.first_opened_at ? listDate(r.invite.first_opened_at) : "Never opened",
        accreditationState(r).label,
      ]),
    [sorted],
  );
  const count = (value) => scoped.filter((r) => inTab(r, value)).length;

  const toolbar = (
    <>
      <TabGroup
        variant="pill"
        size="sm"
        activeTab={tab}
        onChange={setTab}
        tabs={[
          { value: "open", label: "Open", badge: count("open") },
          { value: "closed", label: "Closed", badge: count("closed") },
          { value: "all", label: "All", badge: scoped.length },
        ]}
      />
      <FilterBar
        search={{ value: search, onChange: setSearch, placeholder: "Search company or email" }}
        chips={
          <>
            <FilterSelect
              icon={CircleDot}
              label="Status"
              options={STATUS_OPTIONS}
              value={status ?? ALL}
              onChange={(v) => setStatus(v === ALL ? null : v)}
              allValue={ALL}
              className={CHIP}
              wrapperClassName={CHIP_WRAPPER}
            />
            <FilterSelect
              icon={Layers}
              label="Kind"
              options={KIND_OPTIONS}
              value={kind ?? ALL}
              onChange={(v) => setKind(v === ALL ? null : v)}
              allValue={ALL}
              className={CHIP}
              wrapperClassName={CHIP_WRAPPER}
            />
          </>
        }
        actions={<ExportButton name="accreditations" sheetName="Accreditations" header={EXPORT_HEADER} rows={exportRows} />}
        hasActiveFilters={search !== "" || status !== null || kind !== null}
        onClearAll={() => {
          setSearch("");
          setStatus(null);
          setKind(null);
        }}
      />
    </>
  );

  return (
    <>
      <PageShell
        title="Accreditations"
        description="Suppliers who were invited to send their papers, and where each one stands."
        action={
          access?.invite && (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setBatching(true)}>
                Batch invite
              </Button>
              <Button onClick={() => setInviting(true)} className="gap-1.5">
                <Plus size={14} />
                Invite supplier
              </Button>
            </div>
          )
        }
        toolbar={toolbar}
      >
        {isPending && <PageLoading label="accreditations" />}
        {isError && <QueryError title="Accreditations could not be loaded." onRetry={refetch} />}
        {!isPending && !isError && sorted.length === 0 && (
          <EmptyState
            icon={BadgeCheck}
            title={rows.length > 0 ? "No matching applications" : mayRead ? "No applications yet" : "You don't have access to Accreditations"}
            description={
              rows.length > 0
                ? "Nothing in this slice. Try another tab or clear the filters."
                : mayRead
                  ? "Purchasing starts one by inviting a supplier."
                  : "Accreditations are for Purchasing and Finance. Ask HR or a Super Admin if you need it."
            }
          />
        )}
        {!isError && sorted.length > 0 && (
          // No overflow-hidden here: the table's "Reset columns" sits just above this card (as on the IPAS list).
          <div className="rounded-xl border border-border bg-card [&_thead_tr]:rounded-t-xl [&_th:first-child]:rounded-tl-xl [&_th:last-child]:rounded-tr-xl">
            <Table tableId="accreditations" resetAbove stackOnPhone>
              <TableHeader>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  {HEADINGS.map((h) => (
                    <Fragment key={h.key}>
                      {/* State ends every Purchasing list, so the link sits before it. */}
                      {h.key === "state" && access?.invite && (
                        <TableHead phone="meta" className={HEAD}>
                          Supplier link
                        </TableHead>
                      )}
                      <SortHead phone={h.phone} sortKey={h.key} sort={sort} onSort={toggle} className={`${HEAD} ${h.className ?? ""}`}>
                        {h.label}
                      </SortHead>
                    </Fragment>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {paging.rows.map((row) => (
                  <AccreditationRow key={row.id} row={row} search={search} reviewer={(access?.review?.length ?? 0) > 0} inviter={Boolean(access?.invite)} onOpen={(id) => navigate(`/purchasing/accreditations/${id}`)} />
                ))}
              </TableBody>
            </Table>
            <TablePager {...paging} noun="applications" />
          </div>
        )}
      </PageShell>
      <NewInviteDialog open={inviting} onOpenChange={setInviting} />
      <BatchInviteDialog open={batching} onOpenChange={setBatching} />
    </>
  );
}

export default function AccreditationsPage() {
  return (
    <ProtectedRoute>
      <AccreditationList />
    </ProtectedRoute>
  );
}
