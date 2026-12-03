import { useEffect, useMemo, useRef, useState } from "react";
import { usePaging } from "@/hooks/usePaging";
import { TablePager } from "@/components/ui/TablePager";
import { pluralize } from "@/utils/plural";
import QueryError from "@/components/ui/QueryError";
import { listDate } from "../../utils/listDates";
import { formatDateWith } from "../../utils/formatDate";
import { STICKY_HEAD_CLASS, STICKY_HEAD_CONTAINER, STICKY_HEAD_FRAME } from "../../components/ui/stickyTableHead";
import { useSearchParams } from "react-router";
import { RECORD_LINK_PARAM, RECORD_VIEW_PARAM, itemToRecordKey, openRecordWindow, withRecord } from "@/utils/recordLink";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import {
  Plus,
  Search,
  Target,
  LayoutDashboard,
  X,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  AlertTriangle,
  Clock,
  SlidersHorizontal,
} from "lucide-react";
import ProtectedRoute from "../../components/ProtectedRoute";
import Spinner from "../../components/ui/Spinner";
import PageShell from "../../components/ui/PageShell";
import { Button } from "@/components/ui/button";
import StatusBadge from "../../components/StatusBadge";
import Avatar from "../../components/Avatar";
import Dropdown from "../../components/ui/Dropdown";
import { FilterTrigger, FilterOptionList } from "../../components/ui/FilterDropdown";
import OpportunityFormModal from "../../components/sor/OpportunityFormModal";
import OpportunityBoard from "../../components/sor/OpportunityBoard";
import SorsViewTabs from "../../components/sor/SorsViewTabs";
import SorsTotals from "../../components/sor/SorsTotals";
import SaleTypeFilter from "../../components/sor/SaleTypeFilter";
import EmployeeOpportunityMatrix from "../../components/sor/EmployeeOpportunityMatrix";
import PersonalOpportunityOverview from "../../components/sor/PersonalOpportunityOverview";
import { isArchivedSor } from "../../utils/archivedSors";
import ArchivedOpportunitiesView from "../../components/sor/ArchivedOpportunitiesView";
import DeletedOpportunitiesView from "../../components/sor/DeletedOpportunitiesView";
import { useMySorWork } from "../../components/sor/useMySorWork";
import { canReadSorRegister, getPermissionContext } from "../../utils/permissions";
import { opportunityService } from "../../services/opportunityService";
import { employeeService } from "../../services/employeeService";
import { useAuth } from "../../context/AuthContext";
import {
  isOpenPipelineOpportunity,
  isLostOpportunity,
  formatLostReason,
  isStillMovingOpportunity,
  isOnTerminalStage,
  isRealizedOpportunity,
  PROJECT_TYPE_SHORT,
  matchesSaleType,
  formatLeadSource,
  formatPHP,
  PROJECT_TYPES,
} from "../../constants/sor";
import { leadSourceService } from "../../services/leadSourceService";
import { salesFlowService } from "../../services/salesFlowService";
import { flowStageTone } from "../../constants/salesFlow";
import { usePipelineStages } from "../../hooks/usePipelineStages";
import { useTableRealtime } from "../../hooks/useTableRealtime";
import { useHiddenColumns } from "../../hooks/useHiddenColumns";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import ColumnsMenu from "../../components/purchasing/list/ColumnsMenu";
import HighlightText from "../../components/HighlightText";
import { sorCodeOf, matchesSorSearch } from "../../utils/sorCode";
import { cellsInOrder, shownColumns } from "../../utils/columnOrder";
import { Building2, Users, Layers, Tag } from "lucide-react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Input } from "@/components/ui/input";

// Alignment classes are written out in full rather than interpolated —
// Tailwind scans source for literal class names, so a `text-${align}` would
// compile to nothing.
const TH_ALIGN = {
  left: { cell: "text-left", inner: "" },
  right: { cell: "text-right", inner: "justify-end" },
  center: { cell: "text-center", inner: "justify-center" },
};

/**
 * A clickable register column header. Same interaction styling as
 * `TaskTableView` — cursor-pointer, hover:text-foreground, transition-colors —
 * but this table keeps its own px-2.5/py-2.5 padding: ten columns already
 * overflow the fixed layout, and wider gutters would push the last ones out of view.
 *
 * Lives at module scope, not inside the page component. A component declared
 * during render is a new type on every render, so React unmounts and remounts
 * every header on each keystroke in the search box.
 */
function SortableTh({ field, sortField, sortOrder, onSort, align = "left", phone = "hide", className = "", children }) {
  const active = sortField === field;
  const { cell, inner } = TH_ALIGN[align] ?? TH_ALIGN.left;

  const icon = !active ? (
    <ArrowUpDown size={11} className="size-[11px] opacity-40 ml-1 inline-block shrink-0" />
  ) : sortOrder === "asc" ? (
    <ArrowUp size={11} className="size-[11px] text-primary ml-1 inline-block shrink-0" />
  ) : (
    <ArrowDown size={11} className="size-[11px] text-primary ml-1 inline-block shrink-0" />
  );

  return (
    <TableHead
      id={field}
      scope="col"
      phone={phone}
      aria-sort={active ? (sortOrder === "asc" ? "ascending" : "descending") : "none"}
      className={`${cell} px-2.5 py-2.5 whitespace-nowrap overflow-hidden hover:text-foreground transition-colors ${className}`}
    >
      <Button
        type="button"
        variant="ghost"
        onClick={() => onSort(field)}
        className={`h-auto p-0 font-[inherit] text-[length:inherit] [text-transform:inherit] [letter-spacing:inherit] hover:bg-transparent aria-expanded:bg-transparent w-full gap-0 ${inner || "justify-start"}`}
      >
        <span className="min-w-0 truncate">{children}</span>
        {icon}
      </Button>
    </TableHead>
  );
}

// The list's columns, in order: the headings and each row's cells are both
// drawn from this list, so moving a line here moves the column. SOR and Status
// are always shown; the others can be hidden with the Columns picker. `w` is the
// column's width (px) in the fixed layout and `width` the same as a class
// (written out in full so Tailwind sees it); `phone` is its place on a phone card.
const REGISTER_COLUMNS = [
  { key: "serial_no", label: "SOR", w: 76, width: "w-[76px]", phone: "meta", locked: true },
  { key: "sales_reference", label: "Sales Ref.", w: 92, width: "w-[92px]", phone: "hide" },
  { key: "status", label: "Status", w: 160, width: "w-[160px]", phone: "badge", locked: true },
  { key: "registration_date", label: "Date", w: 84, width: "w-[84px]", phone: "hide" },
  { key: "lead_source", label: "Lead Source", w: 112, width: "w-[112px]", phone: "hide" },
  { key: "client_name", label: "Company", w: 168, width: "w-[168px]", phone: "title" },
  { key: "project_title", label: "Project", w: 176, width: "w-[176px]", phone: "meta" },
  { key: "expected_value", label: "Expected Value", w: 128, width: "w-[128px]", phone: "meta", align: "right" },
  { key: "project_type", label: "Div.", w: 56, width: "px-2 w-[56px]", phone: "hide", align: "center" },
  { key: "deal_owner", label: "Deal Owner", w: 120, width: "w-[120px]", phone: "meta" },
];
const REGISTER_COLUMN_KEYS = REGISTER_COLUMNS.map((c) => c.key);
// Below 1440px wide, someone who never chose columns starts without these two.
const NARROW_HIDDEN_COLUMNS = ["lead_source", "project_type"];
const NARROW_QUERY = "(max-width: 1439.98px)";
const LOST_REASON_WIDTH = 220;

// The view a person last used, kept across visits so Sales staff who live in
// the List are not sent back to My work every time. Storage can be missing or
// refuse (private windows), so every touch is guarded.
const VIEW_KEY = "opportunitiesView";
function readSavedView() {
  try {
    return localStorage.getItem(VIEW_KEY);
  } catch {
    return null;
  }
}
function saveView(view) {
  try {
    localStorage.setItem(VIEW_KEY, view);
  } catch {
    // Not remembered; the page still works.
  }
}

// The register's own view, as `?scope=mine`. (`?view=` is the open SOR's tab.)
const SCOPE_PARAM = "scope";
const isLegacyMineLink = (params) => params.get(RECORD_VIEW_PARAM) === "mine" && !params.get(RECORD_LINK_PARAM);
const openRecord = (id) => openRecordWindow({ id, type: "OPPORTUNITY" });

// "Proposal Submitted", "ProposalSubmitted" and "proposal submitted" are the
// same Stage: flow Stages and the pipeline list were typed separately.
const stageNameKey = (name) => String(name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const sameStageName = (a, b) => stageNameKey(a) === stageNameKey(b);

function shownStage(o, flowStagesIndex, pipelineStages) {
  if (o.sale_type_id) {
    const stage = flowStagesIndex?.stagesById?.[o.flow_stage_id];
    if (!stage) return { label: null, tone: "mauve" };
    const flow = flowStagesIndex.flowsById[stage.flow_id];
    const stagesOfFlow = flowStagesIndex.stagesByFlow[stage.flow_id] || [];
    return { label: stage.name, tone: flowStageTone(stage, flow, stagesOfFlow) };
  }
  const pipelineStage = pipelineStages.find((s) => s.code === o.status);
  return { label: pipelineStage?.label || o.status, tone: null, code: o.status };
}

// The Stage filter's options are the pipeline's Stage codes, but a flow SOR's
// `status` never moves off "LEAD" — its real Stage is the flow Stage it sits
// on. So match on the Stage the row shows (same name as the option's label),
// and fall back to `status` only when the row shows no Stage.
function isOnStageCode(o, code, flowStagesIndex, pipelineStages) {
  const target = pipelineStages.find((s) => s.code === code);
  const shown = shownStage(o, flowStagesIndex, pipelineStages).label;
  if (!target || !shown) return o.status === code;
  return sameStageName(shown, target.label);
}

export default function OpportunitiesPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const isPrivileged =
    user?.is_head || user?.isHead || user?.is_hr || user?.isHr || user?.isSuperAdmin;

  const [search, setSearch] = useState("");
  // The Dashboard drill-downs link here as `/sors?employee=<id>&status=<stage>` (or `?scope=mine`), so the filter
  // survives a refresh and a shared link.
  const [searchParams, setSearchParams] = useSearchParams();
  const [stageFilter, setStageFilter] = useState(
    () => searchParams.get("status") || "ALL",
  );
  const [leadSourceFilter, setLeadSourceFilter] = useState("ALL");
  const [projectTypeFilter, setProjectTypeFilter] = useState("ALL");
  const [saleTypeFilter, setSaleTypeFilter] = useState("ALL");
  const [departmentFilter, setDepartmentFilter] = useState("ALL");
  const [subDeptFilter, setSubDeptFilter] = useState("ALL");
  const [ownershipRole, setOwnershipRole] = useState("ALL");
  const [mineOnly, setMineOnly] = useState(false);
  const [blockedOnly, setBlockedOnly] = useState(false);
  const [employeeFilter, setEmployeeFilter] = useState(
    () => searchParams.get("employee") || "ALL",
  );
  const narrowScreen = useMediaQuery(NARROW_QUERY);
  const columns = useHiddenColumns(`erp_sor_register_columns_${user?.id ?? "anon"}`, {
    defaults: narrowScreen ? NARROW_HIDDEN_COLUMNS : [],
    known: REGISTER_COLUMN_KEYS,
  });
  const visibleColumns = shownColumns(REGISTER_COLUMNS, columns.show);
  // Who can read the register itself (`sor_read`). Everyone else, someone
  // called into an SOR from another team, gets only My work: the register's
  // list would come back empty for them.
  const hasRegister = canReadSorRegister(getPermissionContext(user));
  const [chosenView, setView] = useState(() => {
    if (searchParams.get(SCOPE_PARAM) === "mine" || isLegacyMineLink(searchParams)) return "mine";
    if (searchParams.get("employee")) return "list";
    const saved = readSavedView();
    // "retailQueue" and "retail" moved to /retail. A saved view that still
    // names one of them would otherwise restore a tab that no longer exists,
    // leaving the strip with nothing selected.
    if (saved === "retailQueue" || saved === "retail") return "list";
    // First visit opens on My work: what this person owes leads.
    return saved || "mine";
  });
  const view = hasRegister ? chosenView : "mine";
  const mySorWork = useMySorWork();
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  // One way to open an SOR: the global window reads `?open=sor:<id>`, so a row
  // click, a refresh and a shared link all land on the same window (#1020).
  // An old `?record=<id>&view=<tab>` link is rewritten once (a replace, so Back
  // does not return to it) to `?open=sor:<id>&view=<tab>`.
  const [linkedRecord] = useState(() => searchParams.get("record"));
  useEffect(() => {
    if (!linkedRecord) return;
    setSearchParams(
      (prev) => {
        const next = withRecord(prev, itemToRecordKey({ id: linkedRecord, type: "OPPORTUNITY" }), prev.get(RECORD_VIEW_PARAM));
        next.delete("record");
        return next;
      },
      { replace: true },
    );
  }, [linkedRecord, setSearchParams]);

  // `?view=mine` once meant the register's My work tab, but `view` is the open
  // SOR's tab. A bare one (no `open=`) is rewritten once to `?scope=mine`.
  useEffect(() => {
    if (!isLegacyMineLink(searchParams)) return;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete(RECORD_VIEW_PARAM);
        next.set(SCOPE_PARAM, "mine");
        return next;
      },
      { replace: true },
    );
  }, [searchParams, setSearchParams]);

  // A link that arrives while this page is already open (another Dashboard card) re-applies its filter.
  const employeeParam = searchParams.get("employee");
  const statusParam = searchParams.get("status");
  const scopeParam = searchParams.get(SCOPE_PARAM);
  useEffect(() => {
    if (employeeParam) {
      // The address is the external system this effect follows.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setEmployeeFilter(employeeParam);
      setView("list");
      // The drill-down leaves Overview for good, so List is the view to
      // remember: otherwise a reload restores the "overview" that was saved
      // before the click and the register jumps back to a screen the user
      // already left.
      saveView("list");
    } else if (scopeParam === "mine") {
      setView("mine");
    }
    if (statusParam) setStageFilter(statusParam);
  }, [employeeParam, statusParam, scopeParam]);

  const changeView = (next) => {
    setView(next);
    saveView(next);
  };

  const { data: opportunities = [], isLoading, isError, refetch } = useQuery({
    queryKey: ["opportunities"],
    queryFn: () => opportunityService.getOpportunities(),
    enabled: hasRegister,
  });

  // Someone else moving or editing an SOR redraws the Board and the list here
  // without a refresh. The signal carries only a row id; the refetch goes
  // through the same RLS-filtered query as any other load. Debounced because
  // that refetch is the whole register, and one move can touch the row twice.
  useTableRealtime("sales_opportunities", {
    invalidateKeys: [["opportunities"]],
    debounceMs: 800,
  });

  const { data: employees = [] } = useQuery({
    queryKey: ["employees"],
    queryFn: () => employeeService.getAllEmployees(),
  });

  const isSuperAdmin = !!(user?.is_super_admin || user?.isSuperAdmin);

  const { data: activeLeadSources = [] } = useQuery({
    queryKey: ["leadSources", "active"],
    queryFn: () => leadSourceService.getActiveLeadSources(),
  });

  const createMutation = useMutation({
    mutationFn: (payload) =>
      opportunityService.createOpportunity(payload, user?.id),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ["opportunities"] });
      setFormOpen(false);
      // #888: the human number is sor_code (the legacy opportunity_no is null
      // now). The new SOR opens so the user lands on the deal they just made.
      toast.success(`${created.sor_code} registered.`);
      openRecord(created.id);
    },
    onError: (err) => toast.error(err.message),
  });

  const updateMutation = useMutation({
    mutationFn: (payload) =>
      opportunityService.updateOpportunity(editing.id, payload, user?.id),
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ["opportunities"] });
      queryClient.invalidateQueries({ queryKey: ["opportunityItems", updated.id] });
      setEditing(null);
      toast.success("SOR updated.");
    },
    onError: (err) => toast.error(err.message),
  });

  const { stages: pipelineStages } = usePipelineStages();

  // A flow deal's `status` is stale (opportunityService's moveAlongFlow never
  // touches it — see that comment). Its real current Stage lives in
  // `flow_stage_id` against its own flow, so the register needs every flow's
  // Stages to show it — one bulk index rather than a query per Sale Type.
  const { data: flowStagesIndex } = useQuery({
    queryKey: ["allFlowStagesIndex"],
    queryFn: () => salesFlowService.getAllStagesIndex(),
  });

  // Issue #206 — the Board's Sale Type switcher: one flow at a time, plus
  // "Legacy pipeline" for SORs with no Sale Type.
  const { data: saleTypes = [] } = useQuery({
    queryKey: ["saleTypes"],
    queryFn: () => salesFlowService.getSaleTypes(),
  });

  // The filter lists every Sale Type, archived ones included: an SOR registered
  // against a since-archived Sale Type is still in the register and must stay
  // findable by it. The Board's switcher above keeps to the live ones.
  const { data: allSaleTypes = [] } = useQuery({
    queryKey: ["saleTypes", "all"],
    queryFn: () => salesFlowService.getSaleTypes({ includeArchived: true }),
  });

  const stageDisplay = (o) => shownStage(o, flowStagesIndex, pipelineStages);

  // Issue #199 — each flow SOR is judged against its OWN Flow Snapshot, so
  // the register reads every distinct snapshot among its SORs once, in bulk,
  // like the Stage index above.
  const snapshotIds = useMemo(
    () => [...new Set(opportunities.map((o) => o.flow_snapshot_id).filter(Boolean))].sort(),
    [opportunities],
  );
  const { data: snapshotsById = {} } = useQuery({
    queryKey: ["flowSnapshotsById", snapshotIds.join(",")],
    queryFn: () => salesFlowService.getSnapshotsByIds(snapshotIds),
    enabled: snapshotIds.length > 0,
  });
  const stageContext = useMemo(
    () => ({ snapshotsById, stages: pipelineStages }),
    [snapshotsById, pipelineStages],
  );

  // Stage Gate Engine, tickets 6 & 7 — deals still moving only: not on a
  // Terminal Stage. A won SOR on a post-award Stage (PO, delivery,
  // collection) is still in scope, since conditions and deadlines on those
  // Stages still need to show. This is deliberately wider than Open
  // Pipeline, which also leaves out anything with a Contract Date. Keyed by
  // id + Stage so a move (not just a new/removed deal) refetches both;
  // content-level changes (e.g. an attachment satisfying a condition)
  // freshen the next time this key changes or the page is revisited, which
  // is enough for a register-level indicator.
  const movingOpportunities = useMemo(
    () => opportunities.filter((o) => isStillMovingOpportunity(o, stageContext)),
    [opportunities, stageContext],
  );
  const movingOpportunitiesKey = useMemo(
    () => movingOpportunities.map((o) => `${o.id}:${o.flow_stage_id || o.status}`).join(","),
    [movingOpportunities],
  );

  // Ticket 6 (Sales Director visibility, story 25) — every still-moving deal blocked
  // on its own current Stage, and what it's missing. One bulk read for the
  // whole register rather than a checklist call per row.
  const { data: blockedDeals = {} } = useQuery({
    queryKey: ["blockedDeals", movingOpportunitiesKey],
    queryFn: () => opportunityService.getBlockedDeals(movingOpportunities),
    enabled: movingOpportunities.length > 0,
  });

  // Ticket 7 (deadline countdown, story 16/26) — the same bulk shape as
  // blockedDeals, for the board card countdown and the register's "past a
  // deadline" read.
  const { data: deadlineStatuses = {} } = useQuery({
    queryKey: ["deadlineStatuses", movingOpportunitiesKey],
    queryFn: () => opportunityService.getDeadlineStatuses(movingOpportunities),
    enabled: movingOpportunities.length > 0,
  });

  // There's no server-side cron in this app (see opportunityService's own
  // comment on checkDeadlineNotifications), so the approach/breach
  // notification D42 asks for is triggered here instead: once per mount,
  // opportunistically, whenever someone has the open register loaded. The
  // check is idempotent per milestone, so a second visit — or another user's
  // — is always safe, just a no-op for whatever already fired.
  const hasCheckedDeadlines = useRef(false);
  useEffect(() => {
    if (hasCheckedDeadlines.current || movingOpportunities.length === 0) return;
    hasCheckedDeadlines.current = true;
    opportunityService.checkDeadlineNotifications(movingOpportunities).catch(console.error);
  }, [movingOpportunities]);

  const employeeFilterName = useMemo(
    () => opportunities.find((o) => o.deal_owner_id === employeeFilter)?.deal_owner?.name,
    [opportunities, employeeFilter],
  );

  // The Board has its own Sale Type switcher — it is not a filter, it picks
  // which flow's Stages are drawn as columns — so a Sale Type chosen here for
  // the list must not silently empty the Board behind it.
  const effectiveSaleTypeFilter = view === "board" ? "ALL" : saleTypeFilter;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return opportunities.filter((o) => {
      // #1193: an archived SOR is out of the List and the Board. Overview still reads it.
      if (isArchivedSor(o)) return false;
      // Open Pipeline (CONTEXT.md): the same rule the Open pipeline value
      // adds up, so the filter lists exactly the rows behind the figure.
      if (stageFilter === "OPEN" && !isOpenPipelineOpportunity(o, stageContext)) return false;
      // #814: Lost deals stay in reports but out of the working list, for both
      // kinds of deal (a flow deal's status never changes, so a status Stage
      // filter cannot be trusted to leave it out). Only the Lost filter brings
      // them back; the Board keeps them, since Lost is one of its columns.
      if (stageFilter === "LOST") {
        if (!isLostOpportunity(o, stageContext)) return false;
      } else if (view !== "board" && isLostOpportunity(o, stageContext)) {
        return false;
      }
      if (stageFilter !== "ALL" && stageFilter !== "OPEN" && stageFilter !== "LOST" && !isOnStageCode(o, stageFilter, flowStagesIndex, pipelineStages)) return false;
      if (leadSourceFilter !== "ALL" && o.lead_source !== leadSourceFilter) return false;
      if (projectTypeFilter !== "ALL" && o.project_type !== projectTypeFilter) return false;
      if (!matchesSaleType(o, effectiveSaleTypeFilter)) return false;

      const dealOwner = employees.find(e => e.id === o.deal_owner_id);
      if (departmentFilter !== "ALL" && dealOwner?.department !== departmentFilter) return false;
      if (subDeptFilter !== "ALL" && dealOwner?.subDepartment !== subDeptFilter) return false;

      if (ownershipRole !== "ALL" && employeeFilter !== "ALL") {
        if (o[ownershipRole] !== employeeFilter) return false;
      } else if (employeeFilter !== "ALL" && employeeFilter !== null) {
        if (
          o.deal_owner_id !== employeeFilter &&
          o.support_sales_1_id !== employeeFilter &&
          o.support_sales_2_id !== employeeFilter &&
          o.sales_director_id !== employeeFilter
        ) {
          return false;
        }
      }

      if (mineOnly && employeeFilter === "ALL") {
        const mine =
          o.deal_owner_id === user?.id ||
          o.support_sales_1_id === user?.id ||
          o.support_sales_2_id === user?.id ||
          o.sales_director_id === user?.id;
        if (!mine) return false;
      }
      if (blockedOnly && !blockedDeals[o.id]?.length) return false;
      if (!q) return true;
      return matchesSorSearch(o, q);
    });
  }, [
    opportunities,
    employees,
    search,
    stageFilter,
    view,
    leadSourceFilter,
    projectTypeFilter,
    effectiveSaleTypeFilter,
    departmentFilter,
    subDeptFilter,
    ownershipRole,
    mineOnly,
    blockedOnly,
    blockedDeals,
    employeeFilter,
    user?.id,
    stageContext,
    flowStagesIndex,
    pipelineStages,
  ]);

  // ── Register sorting ────────────────────────────────────────────────────
  // `serial_no` descending is what the register showed before it was
  // sortable, so it stays the default — turning sorting on must not silently
  // reorder everyone's list on first load.
  const [sortField, setSortField] = useState("serial_no");
  const [sortOrder, setSortOrder] = useState("desc"); // 'asc' | 'desc'
  // Issue #206: distinguishes the untouched default order (which sinks
  // Terminal Stage SORs to the bottom) from a column sort the user actually
  // chose (which overrides that, even a click back onto "SOR").
  const [hasExplicitSort, setHasExplicitSort] = useState(false);

  const handleSort = (field) => {
    setHasExplicitSort(true);
    if (sortField === field) {
      setSortOrder((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      setSortOrder("asc");
    }
  };

  // Stage sorts by pipeline position, never alphabetically — "Awarded" before
  // "Bid Submitted" is meaningless, and the whole point of a stage column is
  // where the deal is in the funnel.
  const stageRank = useMemo(() => {
    const rank = {};
    pipelineStages.forEach((s) => {
      rank[s.code] = s.sort_order;
    });
    return rank;
  }, [pipelineStages]);

  const sorted = useMemo(() => {
    const dir = sortOrder === "asc" ? 1 : -1;
    const text = (v) => (v || "").toString().toLowerCase();

    const key = (o) => {
      switch (sortField) {
        case "serial_no":
          return Number(o.serial_no) || 0;
        case "sales_reference":
          return text(o.sales_reference);
        case "registration_date":
          return o.registration_date ? new Date(o.registration_date).getTime() : 0;
        case "lead_source":
          return text(formatLeadSource(o.lead_source, o.lead_source_detail, activeLeadSources));
        case "client_name":
          return text(o.client_name);
        case "project_title":
          return text(o.project_title);
        case "expected_value":
          return Number(o.expected_value) || 0;
        case "project_type":
          return text(PROJECT_TYPE_SHORT[o.project_type] || o.project_type);
        case "deal_owner":
          return text(o.deal_owner?.name);
        case "status":
          return stageRank[o.status] ?? Number.MAX_SAFE_INTEGER;
        default:
          return 0;
      }
    };

    // Sort a copy: `filtered` is a memo other consumers read, and Array.sort
    // mutates in place.
    return [...filtered].sort((a, b) => {
      // Issue #206: in the default order (no explicit column sort chosen),
      // a Terminal Stage SOR sinks below everything still moving. Choosing a
      // column sort overrides this — it applies only to the untouched default.
      if (!hasExplicitSort) {
        const aTerminal = isOnTerminalStage(a, stageContext);
        const bTerminal = isOnTerminalStage(b, stageContext);
        if (aTerminal !== bTerminal) return aTerminal ? 1 : -1;
      }

      const av = key(a);
      const bv = key(b);
      if (av < bv) return -1 * dir;
      if (av > bv) return 1 * dir;
      // Stable tiebreak so equal keys never shuffle between renders.
      return (Number(b.serial_no) || 0) - (Number(a.serial_no) || 0);
    });
  }, [filtered, sortField, sortOrder, stageRank, activeLeadSources, stageContext, hasExplicitSort]);
  const paging = usePaging(sorted);

  const totals = useMemo(() => {
    const open = filtered.filter((o) => isOpenPipelineOpportunity(o, stageContext));
    const won = filtered.filter((o) => isRealizedOpportunity(o, stageContext));
    // #1047 S10: the List leaves Lost SORs out and the Board keeps them as a
    // column, so counting `filtered` gave two numbers for the same filters.
    // One count for both views: Lost SORs are not counted (and say so) unless
    // the Lost filter is on.
    const lost = stageFilter === "LOST" ? [] : filtered.filter((o) => isLostOpportunity(o, stageContext));
    return {
      count: filtered.length - lost.length,
      leftOut: lost.length,
      openValue: open.reduce((sum, o) => sum + Number(o.expected_value || 0), 0),
      wonValue: won.reduce((sum, o) => sum + Number(o.expected_value || 0), 0),
    };
  }, [filtered, stageContext, pipelineStages, stageFilter]);

  const stageOptions = [
    { value: "ALL", label: "All Stages" },
    { value: "OPEN", label: "Open Only" },
    { value: "LOST", label: "Lost" },
    ...pipelineStages.map((s) => ({ value: s.code, label: s.label })),
  ];

  const showLostReason = stageFilter === "LOST";
  const tableMinWidth =
    visibleColumns.reduce((sum, c) => sum + c.w, 0) +
    (showLostReason ? LOST_REASON_WIDTH : 0);

  const currentStageLabel =
    stageOptions.find((o) => o.value === stageFilter)?.label || "All Stages";

  const leadSourceOptions = [
    { value: "ALL", label: "All Lead Sources" },
    ...activeLeadSources.map((s) => ({ value: s.value, label: s.label })),
  ];

  const currentLeadSourceLabel =
    leadSourceOptions.find((o) => o.value === leadSourceFilter)?.label || "All Lead Sources";

  const projectTypeOptions = [
    { value: "ALL", label: "All Types" },
    ...PROJECT_TYPES.map((s) => ({ value: s.value, label: s.label })),
  ];

  const currentProjectTypeLabel =
    projectTypeOptions.find((o) => o.value === projectTypeFilter)?.label || "All Types";

  const departments = [...new Set(employees.map(e => e.department).filter(Boolean))];
  const subDepartments = [...new Set(employees.map(e => e.subDepartment).filter(Boolean))];

  const departmentOptions = [
    { value: "ALL", label: "All Departments" },
    ...departments.map(d => ({ value: d, label: d })),
  ];

  const subDepartmentOptions = [
    { value: "ALL", label: "All Sub-Departments" },
    ...subDepartments.map(d => ({ value: d, label: d })),
  ];

  const ownershipRoleOptions = [
    { value: "ALL", label: "Any Role" },
    { value: "deal_owner_id", label: "Deal Owner" },
    { value: "sales_director_id", label: "Sales Director" },
    { value: "support_sales_1_id", label: "Supporting Salesperson 1" },
    { value: "support_sales_2_id", label: "Supporting Salesperson 2" },
  ];

  const employeeOptions = [
    { value: "ALL", label: "All Employees" },
    ...employees.map((e) => ({ value: e.id, label: e.name })),
  ];

  const currentDepartmentLabel = departmentOptions.find(o => o.value === departmentFilter)?.label || "All Departments";
  const currentSubDeptLabel = subDepartmentOptions.find(o => o.value === subDeptFilter)?.label || "All Sub-Departments";
  const currentRoleLabel = ownershipRoleOptions.find(o => o.value === ownershipRole)?.label || "Any Role";
  const currentEmployeeLabel = employeeOptions.find(o => o.value === employeeFilter)?.label || "All Employees";

  const hasActiveFilters =
    search !== "" ||
    stageFilter !== "ALL" ||
    leadSourceFilter !== "ALL" ||
    projectTypeFilter !== "ALL" ||
    saleTypeFilter !== "ALL" ||
    departmentFilter !== "ALL" ||
    subDeptFilter !== "ALL" ||
    ownershipRole !== "ALL" ||
    employeeFilter !== "ALL" ||
    mineOnly ||
    blockedOnly;

  // The tab picks WHICH records; search and Filters narrow within them. Only
  // List and Board read `filtered` — Overview draws straight from
  // `opportunities` and Deleted runs its own query — so on those two tabs the
  // control row would offer a search that does nothing and read out figures
  // for a set the user is not looking at.
  const supportsFiltering = view === "list" || view === "board";

  // What the Filters badge counts. `search` is deliberately left out: it has
  // its own box beside the button now, and counting it lit the button up
  // merely because someone was typing.
  const activeFilterCount = [
    stageFilter !== "ALL",
    leadSourceFilter !== "ALL",
    projectTypeFilter !== "ALL",
    saleTypeFilter !== "ALL",
    departmentFilter !== "ALL",
    subDeptFilter !== "ALL",
    ownershipRole !== "ALL",
    employeeFilter !== "ALL",
    mineOnly,
    blockedOnly,
  ].filter(Boolean).length;

  const handleClearAll = () => {
    setSearch("");
    setStageFilter("ALL");
    setLeadSourceFilter("ALL");
    setProjectTypeFilter("ALL");
    setSaleTypeFilter("ALL");
    setDepartmentFilter("ALL");
    setSubDeptFilter("ALL");
    setOwnershipRole("ALL");
    setMineOnly(false);
    setBlockedOnly(false);
    setEmployeeFilter("ALL");
  };

  // The toolbar, in reading order: what you are looking for, what it came
  // to, how it is narrowed. Search, the figures and Filters speak only for List
  // and Board — Overview draws straight from `opportunities` and Deleted runs
  // its own query — so on those the toolbar slot is left empty and the space
  // goes to the content. It is the one-line filter form: search, the result
  // readout, and a Filters popover carrying every other filter with a count.
  const toolbar = supportsFiltering && (
    <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap sm:gap-3">
      <div className="flex h-9 w-full min-w-[7rem] basis-full items-center gap-2 sm:w-auto rounded-xl border border-border bg-muted/30 px-2.5 focus-within:border-mauve-7 sm:max-w-[360px] sm:flex-1 sm:basis-auto sm:px-3 2xl:max-w-[520px]">
        <Search size={15} className="shrink-0 text-muted-foreground" />
        <Input
          value={search}
          aria-label="Search register"
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search number, client, project, deal owner…"
          containerClassName="w-full"
          className="h-auto rounded-none border-0 bg-transparent px-0 py-0 text-sm font-medium text-foreground shadow-none outline-none placeholder:text-muted-foreground/50 focus-visible:ring-0"
        />
      </div>

      <span aria-hidden="true" className="hidden h-5 w-px shrink-0 bg-border lg:block" />

      <SorsTotals
        className="hidden lg:flex"
        count={totals.count}
        leftOut={totals.leftOut}
        openValue={totals.openValue}
        wonValue={totals.wonValue}
      />

      {/* The drill-down arriving from Overview or a notification. It is counted
          in the Filters badge like any other filter, but it is the one a
          visitor lands on without having set it, so it keeps a one-click way
          back out. */}
      {employeeFilter && employeeFilter !== "ALL" && (
        <Button
          variant="outline"
          onClick={() => setEmployeeFilter("ALL")}
          title={`Filtered to ${employeeFilterName || "employee"} — click to clear`}
          className="hidden h-9 max-w-[120px] shrink-0 gap-1.5 rounded-xl border-mauve-6 bg-muted px-3 text-xs font-bold text-foreground ring-1 ring-mauve-4 hover:bg-muted sm:inline-flex xl:max-w-[170px]"
        >
          <span className="truncate">{employeeFilterName || "employee"}</span>
          <X size={12} className="shrink-0" />
        </Button>
      )}

      <div className="flex-1" />

          {view === "list" && (
            <ColumnsMenu
              columns={REGISTER_COLUMNS}
              hidden={columns.hidden}
              onToggle={columns.toggle}
            />
          )}

          {/* Filters popover — every filter the register offers lives here, so
              the row stays one line regardless of how many are active, and the
              badge says how many that is. */}
            <Dropdown
              usePortal={true}
              placement="bottom-end"
              className="shrink-0"
              trigger={({ isOpen }) => (
                <FilterTrigger
                  className="h-9 w-auto gap-2 px-2.5 sm:px-3"
                  labelClassName="hidden sm:block"
                  icon={SlidersHorizontal}
                  label="Filters"
                  count={activeFilterCount}
                  isActive={activeFilterCount > 0}
                  isOpen={isOpen}
                />
              )}
            >
            {({ close }) => (
              <div className="flex w-[min(90vw,560px)] flex-col gap-2.5 p-1">
                {/* Row 1: Departments */}
                <div className="flex gap-2.5">
                  <Dropdown
                    usePortal={true}
                    className="min-w-0 flex-1"
                    trigger={({ isOpen }) => (
                      <FilterTrigger
                        icon={Building2}
                        label={currentDepartmentLabel}
                        isActive={departmentFilter !== "ALL"}
                        isOpen={isOpen}
                      />
                    )}
                  >
                    {({ close: closeInner }) => (
                      <FilterOptionList
                        options={departmentOptions}
                        value={departmentFilter}
                        onChange={setDepartmentFilter}
                        close={closeInner}
                      />
                    )}
                  </Dropdown>

                  <Dropdown
                    usePortal={true}
                    className="min-w-0 flex-1"
                    trigger={({ isOpen }) => (
                      <FilterTrigger
                        icon={Building2}
                        label={currentSubDeptLabel}
                        isActive={subDeptFilter !== "ALL"}
                        isOpen={isOpen}
                        disabled={departmentFilter === "ALL"}
                      />
                    )}
                  >
                    {({ close: closeInner }) => (
                      <FilterOptionList
                        options={subDepartmentOptions}
                        value={subDeptFilter}
                        onChange={setSubDeptFilter}
                        close={closeInner}
                      />
                    )}
                  </Dropdown>
                </div>

                {/* Row 2: Role / Employee & Project Type */}
                <div className="flex gap-2.5">
                  <div className="flex min-w-0 flex-[2] rounded-lg border border-border bg-card">
                    <Dropdown
                      usePortal={true}
                      className="w-1/2"
                      trigger={({ isOpen }) => (
                        <FilterTrigger
                          className="rounded-none rounded-l-lg border-0 border-r border-border hover:border-border/80"
                          icon={Users}
                          label={currentRoleLabel}
                          isActive={ownershipRole !== "ALL"}
                          isOpen={isOpen}
                        />
                      )}
                    >
                      {({ close: closeInner }) => (
                        <FilterOptionList
                          options={ownershipRoleOptions}
                          value={ownershipRole}
                          onChange={setOwnershipRole}
                          close={closeInner}
                        />
                      )}
                    </Dropdown>
                    <Dropdown
                      usePortal={true}
                      className="w-1/2"
                      trigger={({ isOpen }) => (
                        <FilterTrigger
                          className="rounded-none rounded-r-lg border-0 hover:border-border/80"
                          label={currentEmployeeLabel}
                          isActive={employeeFilter !== "ALL"}
                          isOpen={isOpen}
                        />
                      )}
                    >
                      {({ close: closeInner }) => (
                        <FilterOptionList
                          options={employeeOptions}
                          value={employeeFilter}
                          onChange={setEmployeeFilter}
                          close={closeInner}
                        />
                      )}
                    </Dropdown>
                  </div>

                  <Dropdown
                    usePortal={true}
                    className="min-w-0 flex-1"
                    trigger={({ isOpen }) => (
                      <FilterTrigger
                        icon={Layers}
                        label={currentProjectTypeLabel}
                        isActive={projectTypeFilter !== "ALL"}
                        isOpen={isOpen}
                      />
                    )}
                  >
                    {({ close: closeInner }) => (
                      <FilterOptionList
                        options={projectTypeOptions}
                        value={projectTypeFilter}
                        onChange={setProjectTypeFilter}
                        close={closeInner}
                      />
                    )}
                  </Dropdown>
                </div>

                {/* Row 3: Sale Type (All SORs), Stages, Lead Sources */}
                <div className="flex gap-2.5">
                  <SaleTypeFilter saleTypes={allSaleTypes} value={saleTypeFilter} onChange={setSaleTypeFilter} />

                  <Dropdown
                    usePortal={true}
                    className="min-w-0 flex-1"
                    trigger={({ isOpen }) => (
                      <FilterTrigger
                        icon={Tag}
                        label={currentStageLabel}
                        isActive={stageFilter !== "ALL"}
                        isOpen={isOpen}
                      />
                    )}
                  >
                    {({ close: closeInner }) => (
                      <FilterOptionList
                        options={stageOptions}
                        value={stageFilter}
                        onChange={setStageFilter}
                        close={closeInner}
                      />
                    )}
                  </Dropdown>

                  <Dropdown
                    usePortal={true}
                    className="min-w-0 flex-1"
                    trigger={({ isOpen }) => (
                      <FilterTrigger
                        label={currentLeadSourceLabel}
                        isActive={leadSourceFilter !== "ALL"}
                        isOpen={isOpen}
                      />
                    )}
                  >
                    {({ close: closeInner }) => (
                      <FilterOptionList
                        options={leadSourceOptions}
                        value={leadSourceFilter}
                        onChange={setLeadSourceFilter}
                        close={closeInner}
                      />
                    )}
                  </Dropdown>
                </div>

                {/* Row 4: Toggles and Clear All */}
                <div className="flex items-center justify-between pt-1">
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      onClick={() => setMineOnly((v) => !v)}
                      className={`h-9 shrink-0 rounded-xl px-3.5 text-sm font-bold ${mineOnly
                        ? "border-mauve-6 bg-muted font-bold text-foreground ring-1 ring-mauve-4"
                        : "border-border bg-muted/30 text-muted-foreground hover:text-foreground"
                        }`}
                    >
                      My Deals
                    </Button>
                    {/* Sales Director visibility (Stage Gate Engine ticket 6,
                        story 25) — which deals are stuck on their own Stage,
                        without hunting for it deal by deal. */}
                    <Button
                      variant="outline"
                      onClick={() => setBlockedOnly((v) => !v)}
                      className={`h-9 shrink-0 gap-1.5 rounded-xl px-3.5 text-sm font-bold ${blockedOnly
                        ? "border-amber-500/40 bg-amber-500/10 text-amber-600 hover:bg-amber-500/10 dark:text-amber-400"
                        : "border-border bg-muted/30 text-muted-foreground hover:text-foreground"
                        }`}
                    >
                      <AlertTriangle size={13} />
                      Blocked
                    </Button>
                  </div>

                  {hasActiveFilters && (
                    <Button
                      variant="link"
                      onClick={() => {
                        handleClearAll();
                        close();
                      }}
                      className="h-auto p-0 text-sm font-semibold text-muted-foreground hover:text-foreground hover:no-underline"
                    >
                      Clear filters
                    </Button>
                  )}
                </div>
              </div>
            )}
      </Dropdown>
    </div>
  );

  return (
    <ProtectedRoute>
      {/* Issue #206: the register is something you pan or scan across, so it
          fills the app frame (frame="full") instead of sitting in the centred
          page column. Register type (ADR 0029): the view strip is the display
          toggle and Register SOR the one main action, both in the header's
          action slot; the one-line filter row is the toolbar slot. */}
      <PageShell
        title="SOR Register"
        frame="full"
        action={
          hasRegister && (
            <>
              <SorsViewTabs view={view} onChange={changeView} />
              <Button onClick={() => setFormOpen(true)}>
                <Plus size={16} strokeWidth={2.5} />
                Register SOR
              </Button>
            </>
          )
        }
        toolbar={view === "mine" ? mySorWork.toolbar : toolbar}
      >
        {view === "mine" ? (
          mySorWork.body
        ) : view === "archived" ? (
          <ArchivedOpportunitiesView isSuperAdmin={isSuperAdmin} />
        ) : view === "deleted" ? (
          <DeletedOpportunitiesView currentUserId={user?.id} isSuperAdmin={isSuperAdmin} />
        ) : isError ? (
          <QueryError title="The SOR register could not be loaded." onRetry={refetch} />
        ) : view === "overview" ? (
          <div>
            {isLoading ? (
              <div className="border border-border rounded-2xl overflow-hidden bg-card">
                <div className="flex items-center justify-center gap-2 py-16 text-muted-foreground">
                  <Spinner size="sm" />
                  <span className="text-sm font-bold uppercase tracking-widest">
                    Loading overview…
                  </span>
                </div>
              </div>
            ) : isPrivileged ? (
              opportunities.some((o) => o.deal_owner) ? (
                <EmployeeOpportunityMatrix opportunities={opportunities} />
              ) : (
                <OverviewEmptyState />
              )
            ) : opportunities.some((o) => o.deal_owner_id === user?.id) ? (
              <PersonalOpportunityOverview opportunities={opportunities} />
            ) : (
              <OverviewEmptyState />
            )}
          </div>
        ) : isLoading ? (
          <div className="border border-border rounded-2xl overflow-hidden bg-card">
            <div className="flex items-center justify-center gap-2 py-16 text-muted-foreground">
              <Spinner size="sm" />
              <span className="text-sm font-bold uppercase tracking-widest">
                Loading register…
              </span>
            </div>
          </div>
        ) : view === "board" && opportunities.length > 0 ? (
          <OpportunityBoard
            opportunities={filtered}
            search={search}
            deadlineStatuses={deadlineStatuses}
            flowStagesIndex={flowStagesIndex}
            snapshotsById={snapshotsById}
            blockedDeals={blockedDeals}
            saleTypes={saleTypes}
            stages={pipelineStages}
            onCardClick={(o) => openRecord(o.id)}
            onMoved={() => queryClient.invalidateQueries({ queryKey: ["opportunities"] })}
            currentUserId={user?.id}
            saleTypeFilter={saleTypeFilter}
            onSaleTypeChange={setSaleTypeFilter}
            onSwitchToList={() => changeView("list")}
          />
        ) : filtered.length === 0 ? (
          <div className="border border-border rounded-2xl overflow-hidden bg-card">
            <div className="flex flex-col items-center justify-center py-16 text-center px-6">
              <div className="w-10 h-10 rounded-2xl bg-muted flex items-center justify-center text-muted-foreground mb-3">
                <Target size={18} />
              </div>
              <p className="text-sm font-bold text-foreground">
                {opportunities.length === 0
                  ? "No SORs registered yet"
                  : "No SORs match these filters"}
              </p>
              <p className="text-xs text-muted-foreground mt-1 max-w-sm">
                {opportunities.length === 0
                  ? "Register a lead to claim ownership of it."
                  : "A search or filter is hiding every opportunity."}
              </p>
              {opportunities.length > 0 && (
                <Button variant="outline" size="sm" className="mt-3" onClick={handleClearAll}>
                  Clear filters
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div className={STICKY_HEAD_FRAME}>
              <Table
                tableId="sor-register"
                stackOnPhone
                containerClassName={STICKY_HEAD_CONTAINER}
                className={`md:table-fixed md:min-w-[var(--sor-min-w)] ${STICKY_HEAD_CLASS}`}
                style={{ "--sor-min-w": `${tableMinWidth}px` }}
              >
                <TableHeader>
                  {/* Sortable headers. The interaction styling is
                      TaskTableView's — cursor-pointer hover:text-foreground
                      transition-colors — but the padding stays at this
                      table's own px-2.5/py-2.5: ten columns fill the 1120px the
                      content gets at 1440 px, and px-4 gutters would push the
                      last ones out of view. */}
                  <TableRow>
                    {visibleColumns.map((c) => (
                      <SortableTh
                        key={c.key}
                        field={c.key}
                        phone={c.phone}
                        align={c.align}
                        sortField={sortField}
                        sortOrder={sortOrder}
                        onSort={handleSort}
                        className={c.width}
                      >
                        {c.label}
                      </SortableTh>
                    ))}
                    {showLostReason && <TableHead className="w-[220px] px-2.5 py-2.5">Reason</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paging.rows.map((o) => {
                    const deadline = deadlineStatuses[o.id];
                    const leadSourceText = formatLeadSource(
                      o.lead_source,
                      o.lead_source_detail,
                      activeLeadSources,
                    );
                    const dateFormatted = o.registration_date ? listDate(o.registration_date) : "—";

                    return (
                      <TableRow
                        key={o.id}
                        tabIndex={0}
                        onClick={() => openRecord(o.id)}
                        onKeyDown={(e) => {
          if (e.key === "Enter" && e.target === e.currentTarget) {
            e.preventDefault();
            openRecord(o.id);
          }
        }}
                        className="cursor-pointer outline-none focus-visible:bg-muted"
                      >
                        {cellsInOrder(visibleColumns, {
                          serial_no: () => (
                            <TableCell className="px-2.5 py-2.5 font-mono text-xs font-bold text-primary whitespace-nowrap">
                              <HighlightText text={sorCodeOf(o)} search={search} />
                            </TableCell>
                          ),
                          sales_reference: () => (
                            <TableCell
                              className="px-2.5 py-2.5 font-mono text-xs whitespace-nowrap truncate"
                              title={o.sales_reference || ""}
                            >
                              {o.sales_reference ? (
                                <HighlightText text={o.sales_reference} search={search} />
                              ) : (
                                <span className="text-muted-foreground/50">—</span>
                              )}
                            </TableCell>
                          ),
                          status: () => (
                            <TableCell className="px-2.5 py-2.5 whitespace-nowrap overflow-hidden">
                              <div className="flex items-center gap-1.5 min-w-0">
                                {(() => {
                                  const display = stageDisplay(o);
                                  return display.label ? (
                                    <span className="min-w-0 shrink overflow-hidden">
                                    <StatusBadge
                                      label={display.label}
                                      status={display.code}
                                      theme={display.tone}
                                      className="min-w-0"
                                      title={display.label}
                                    />
                                    </span>
                                  ) : (
                                    <span className="text-muted-foreground/50 text-xs">—</span>
                                  );
                                })()}
                                {blockedDeals[o.id]?.length > 0 && (
                                  <span
                                    title={`Blocked on: ${blockedDeals[o.id].map((r) => r.label).join(", ")}`}
                                    className="inline-flex shrink-0 items-center gap-1 rounded-full bg-red-500/10 px-1.5 py-0.5 text-[10px] font-bold text-red-600 dark:text-red-400"
                                  >
                                    <AlertTriangle size={10} aria-hidden="true" />
                                    <span className="sr-only">{`Blocked on: ${blockedDeals[o.id].map((r) => r.label).join(", ")}`}</span>
                                  </span>
                                )}
                                {/* Deadline kind (ticket 7, story 26) — deadlines
                                    never block, so this is informational only,
                                    separate from the "Blocked" badge above. */}
                                {deadline?.isBreached && (
                                  <span
                                    title={`Deadline passed: “${deadline.condition.label}”`}
                                    className="inline-flex items-center gap-1 rounded-full bg-red-500/10 px-1.5 py-0.5 text-[10px] font-bold text-red-600 dark:text-red-400"
                                  >
                                    <Clock size={10} />
                                  </span>
                                )}
                                {deadline && !deadline.isBreached && deadline.isApproaching && (
                                  <span
                                    title={`“${deadline.condition.label}” — ${pluralize(deadline.daysRemaining, "day")} left`}
                                    className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-bold text-amber-600 dark:text-amber-400"
                                  >
                                    <Clock size={10} />
                                  </span>
                                )}
                              </div>
                            </TableCell>
                          ),
                          registration_date: () => (
                            <TableCell
                              className="px-2.5 py-2.5 text-muted-foreground whitespace-nowrap text-xs"
                              title={o.registration_date ? formatDateWith(new Date(o.registration_date), { dateStyle: "medium" }) : undefined}
                            >
                              {dateFormatted}
                            </TableCell>
                          ),
                          lead_source: () => (
                            <TableCell
                              className="px-2.5 py-2.5 text-xs truncate whitespace-nowrap"
                              title={leadSourceText}
                            >
                              <HighlightText text={leadSourceText} search={search} />
                            </TableCell>
                          ),
                          client_name: () => (
                            <TableCell
                              className="px-2.5 py-2.5 font-semibold text-xs truncate whitespace-nowrap"
                              title={o.client_name}
                            >
                              <HighlightText text={o.client_name} search={search} />
                            </TableCell>
                          ),
                          project_title: () => (
                            <TableCell
                              className="px-2.5 py-2.5 text-xs truncate whitespace-nowrap"
                              title={o.project_title}
                            >
                              <HighlightText text={o.project_title} search={search} />
                            </TableCell>
                          ),
                          expected_value: () => (
                            <TableCell className="px-2.5 py-2.5 text-right font-bold text-xs whitespace-nowrap">
                              {formatPHP(o.expected_value)}
                            </TableCell>
                          ),
                          project_type: () => (
                            <TableCell className="px-2 py-2.5 text-center text-xs font-bold text-muted-foreground whitespace-nowrap">
                              {PROJECT_TYPE_SHORT[o.project_type] || o.project_type}
                            </TableCell>
                          ),
                          deal_owner: () => (
                            <TableCell
                              className="px-2.5 py-2.5 whitespace-nowrap"
                              title={o.deal_owner?.name || ""}
                            >
                              {o.deal_owner ? (
                                <span className="inline-flex items-center gap-1.5 max-w-full overflow-hidden">
                                  <Avatar
                                    name={o.deal_owner.name}
                                    src={o.deal_owner.avatar_path}
                                    size="xs"
                                  />
                                  <span className="text-xs font-semibold truncate">
                                    <HighlightText text={o.deal_owner.name} search={search} />
                                  </span>
                                </span>
                              ) : (
                                <span className="text-muted-foreground/60">—</span>
                              )}
                            </TableCell>
                          ),
                        })}
                        {showLostReason && (
                          <TableCell className="px-2.5 py-2.5 text-xs truncate whitespace-nowrap" title={formatLostReason(o)}>
                            {formatLostReason(o) || <span className="text-muted-foreground/50">—</span>}
                          </TableCell>
                        )}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            <TablePager {...paging} noun="SORs" />
          </div>
        )}
      </PageShell>

      <OpportunityFormModal
        isOpen={formOpen}
        onClose={() => setFormOpen(false)}
        onSubmit={(payload) => createMutation.mutate(payload)}
        isPending={createMutation.isPending}
      />

      <OpportunityFormModal
        isOpen={!!editing}
        onClose={() => setEditing(null)}
        onSubmit={(payload) => updateMutation.mutate(payload)}
        isPending={updateMutation.isPending}
        opportunity={editing}
      />

    </ProtectedRoute>
  );
}

function OverviewEmptyState() {
  return (
    <div className="border border-border rounded-2xl overflow-hidden bg-card">
      <div className="flex flex-col items-center justify-center py-16 text-center px-6">
        <div className="w-10 h-10 rounded-2xl bg-muted flex items-center justify-center text-muted-foreground mb-3">
          <LayoutDashboard size={18} />
        </div>
        <p className="text-sm font-bold text-foreground">Nothing to show yet</p>
        <p className="text-xs text-muted-foreground mt-1 max-w-sm">
          The overview fills in once opportunities have a deal owner assigned.
        </p>
      </div>
    </div>
  );
}
