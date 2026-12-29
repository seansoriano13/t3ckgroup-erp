import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Tags,
  Timer,
  TimerOff,
  CalendarClock,
  CalendarHeart,
  ShieldCheck,
  Users,
  UserCog,
  Settings,
} from "lucide-react";
import { systemAuditLogService, HR_ENTITY_TYPES, ENTITY_TYPE_LABELS } from "../../services/systemAuditLogService";
import { employeeService } from "../../services/employeeService";
import { useEmployeeAvatarMap } from "../../hooks/useEmployeeAvatarMap";
import Avatar from "../Avatar";
import HighlightText from "../HighlightText";
import EmptyState from "../ui/EmptyState";
import FilterBar from "../ui/FilterBar";
import { FilterSelect } from "../ui/FilterDropdown";
import Spinner from "../ui/Spinner";
import { SortHead, Table, TableBody, TableCell, TableHeader, TableRow } from "../ui/table";
import {
  LiveIndicator,
  LogLoadError,
  LogPager,
  LOG_TABLE_CLASS,
  LOG_TABLE_CONTAINER,
  LOG_TABLE_FRAME,
} from "../ActivityLogParts";
import { formatWhen, formatWhenShort } from "../../lib/activityLog";
import { useTableSort } from "@/hooks/useTableSort";
import StatusBadge from "../StatusBadge";

const PAGE_SIZE = 30;

const ENTITY_CONFIG = {
  EMPLOYEE: { label: "Employee", icon: UserCog, theme: "blue" },
  CATEGORY: { label: "Category", icon: Tags, theme: "orange" },
  OVERTIME: { label: "Overtime", icon: Timer, theme: "mauve" },
  OFFSET_LEAVE: { label: "Offset", icon: CalendarClock, theme: "blue" },
  SIL_LEAVE: { label: "SIL", icon: CalendarHeart, theme: "green" },
  LWOP_LEAVE: { label: "LWOP", icon: CalendarHeart, theme: "amber" },
  UNDERTIME: { label: "Undertime", icon: TimerOff, theme: "orange" },
  MEETING_REQUEST: { label: ENTITY_TYPE_LABELS.MEETING_REQUEST, icon: Users, theme: "teal" },
  HR_SETTINGS: { label: "Settings", icon: Settings, theme: "violet" },
};

const ACTION_OPTIONS = [
  { value: "ALL", label: "All actions" },
  { value: "APPROVAL", label: "Decisions (Approve/Decline)" },
  { value: "SYSTEM", label: "Updates (Apply/Undo/Withdraw)" },
];

const DEFAULT_FILTERS = { entityType: "ALL", type: "ALL", authorId: "ALL", employeeId: "ALL", search: "" };

const chip = "h-9 w-auto gap-2 px-2.5";

const categoryLabel = (e) => ENTITY_CONFIG[e.entityType]?.label || e.entityType;

export default function HrLogsPanel() {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(0);
  const [liveAnim, setLiveAnim] = useState(false);
  const avatarMap = useEmployeeAvatarMap();

  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const set = (key) => (value) => setFilters((p) => ({ ...p, [key]: value }));

  const [debouncedSearch, setDebouncedSearch] = useState(filters.search);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(filters.search), 300);
    return () => clearTimeout(timer);
  }, [filters.search]);

  const queryFilters = useMemo(
    () => ({ ...filters, search: debouncedSearch }),
    [filters, debouncedSearch],
  );

  const offset = useMemo(() => page * PAGE_SIZE, [page]);

  useEffect(() => {
    queueMicrotask(() => setPage(0));
  }, [filters.entityType, filters.type, filters.authorId, filters.employeeId, debouncedSearch]);

  useEffect(() => {
    const handleNewEntry = (entry) => {
      if (!HR_ENTITY_TYPES.includes(entry?.entity_type)) return;
      setLiveAnim(true);
      setTimeout(() => setLiveAnim(false), 2000);
      queryClient.invalidateQueries({ queryKey: ["hrActivityLog"] });
    };

    const sub = systemAuditLogService.subscribeToAllActivity(handleNewEntry);
    return () => systemAuditLogService.unsubscribeFromActivity(sub);
  }, [queryClient]);

  const { data: employees = [] } = useQuery({
    queryKey: ["allEmployees"],
    queryFn: () => employeeService.getAllEmployees(),
  });

  const {
    data: entries = [],
    isLoading,
    isError,
    error,
  } = useQuery({
    queryKey: ["hrActivityLog", offset, queryFilters],
    queryFn: () =>
      systemAuditLogService.getRecentHrActivity({
        limit: PAGE_SIZE,
        offset,
        entityType: queryFilters.entityType,
        type: queryFilters.type,
        authorId: queryFilters.authorId,
        employeeId: queryFilters.employeeId,
        search: queryFilters.search,
      }),
    staleTime: 15_000,
  });

  const involvedOf = (e) => (e.metadata?.employeeId ? employees.find((emp) => emp.id === e.metadata.employeeId) : null);
  const HR_SORT = {
    when: (e) => new Date(e.createdAt).getTime(),
    category: categoryLabel,
    activity: (e) => e.content,
    by: (e) => e.authorName,
    for: (e) => {
      const who = involvedOf(e);
      return who && who.id !== e.authorId ? who.name : null;
    },
  };
  const { sorted, sort, toggle } = useTableSort(entries, HR_SORT);

  const hasActiveFilters = Object.keys(DEFAULT_FILTERS).some((k) => filters[k] !== DEFAULT_FILTERS[k]);
  const people = (label) => [{ value: "ALL", label }, ...employees.map((emp) => ({ value: emp.id, label: emp.name }))];

  return (
    <div className="space-y-4">
      <FilterBar
        search={{ value: filters.search, onChange: set("search"), placeholder: "Search log content" }}
        chips={
          <>
            <FilterSelect
              icon={Activity}
              label="Category"
              options={[
                { value: "ALL", label: "All categories" },
                ...HR_ENTITY_TYPES.map((t) => ({ value: t, label: ENTITY_CONFIG[t]?.label || t })),
              ]}
              value={filters.entityType}
              onChange={set("entityType")}
              className={chip}
              wrapperClassName="w-auto shrink-0"
            />
            <FilterSelect
              icon={ShieldCheck}
              label="Action"
              options={ACTION_OPTIONS}
              value={filters.type}
              onChange={set("type")}
              className={chip}
              wrapperClassName="w-auto shrink-0"
            />
            <FilterSelect
              icon={ShieldCheck}
              label="Actor"
              options={people("All actors")}
              value={filters.authorId}
              onChange={set("authorId")}
              className={chip}
              wrapperClassName="w-auto shrink-0"
            />
          </>
        }
        filters={
          <FilterSelect
            icon={Users}
            label="Employee involved"
            options={people("All employees")}
            value={filters.employeeId}
            onChange={set("employeeId")}
          />
        }
        activeCount={filters.employeeId !== "ALL" ? 1 : 0}
        hasActiveFilters={hasActiveFilters}
        onClearAll={() => setFilters(DEFAULT_FILTERS)}
        actions={<LiveIndicator active={liveAnim} />}
      />

      {isLoading ? (
        <div className="flex justify-center py-20">
          <Spinner size="md" />
        </div>
      ) : isError ? (
        <LogLoadError title="Failed to load HR logs" message={error?.message} />
      ) : entries.length === 0 ? (
        <>
          <EmptyState
            icon={Activity}
            title="No HR activity found"
            description={
              hasActiveFilters
                ? "Try adjusting your filters."
                : "Employee, category, and leave/OT actions will show up here."
            }
          />
          {page > 0 && <LogPager page={page} setPage={setPage} hasMore={false} />}
        </>
      ) : (
        <>
          <div className={LOG_TABLE_FRAME}>
            <Table
              scrollCue
              stackOnPhone
              tableId="hr-activity-log"
              className={LOG_TABLE_CLASS}
              containerClassName={LOG_TABLE_CONTAINER}
            >
              <TableHeader>
                <TableRow>
                  <SortHead id="when" phone="meta" sortKey="when" sort={sort} onSort={toggle}>When</SortHead>
                  <SortHead id="category" phone="badge" sortKey="category" sort={sort} onSort={toggle}>Category</SortHead>
                  <SortHead id="activity" phone="title" sortKey="activity" sort={sort} onSort={toggle}>Activity</SortHead>
                  <SortHead id="by" phone="meta" sortKey="by" sort={sort} onSort={toggle}>By</SortHead>
                  <SortHead id="for" phone="meta" sortKey="for" sort={sort} onSort={toggle}>For</SortHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sorted.map((e) => {
                  const cfg = ENTITY_CONFIG[e.entityType] || { label: e.entityType, icon: Activity, theme: "mauve" };
                  const involvedEmployee = involvedOf(e);

                  return (
                    <TableRow key={e.id} className="align-top">
                      <TableCell className="whitespace-nowrap text-xs font-semibold text-muted-foreground">
                        <span className="hidden md:inline laptop:hidden">{formatWhen(e.createdAt)}</span>
                        <span className="md:hidden laptop:inline">{formatWhenShort(e.createdAt)}</span>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusBadge theme={cfg.theme} label={cfg.label} />
                          {e.type === "APPROVAL" && <StatusBadge theme="violet" label="Decision" />}
                        </div>
                      </TableCell>
                      <TableCell className="max-w-lg whitespace-normal text-sm font-semibold leading-relaxed text-foreground max-md:whitespace-normal! max-md:break-words">
                        <HighlightText text={e.content} search={filters.search} />
                      </TableCell>
                      {/* Phone cards: the label is centred on the avatar row (see the next cell too). */}
                      <TableCell className="max-md:items-center!">
                        <div className="flex items-center gap-1.5 whitespace-nowrap">
                          <Avatar employeeId={e.authorId}
                            name={e.authorName || "System"}
                            src={avatarMap.get(e.authorId)}
                            size="xxs"
                            className="bg-mauve-4 text-mauve-12 shadow-sm"
                          />
                          <span className="text-[11px] font-semibold text-muted-foreground">
                            {e.authorName || "System"}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className="max-md:items-center!">
                        {involvedEmployee && involvedEmployee.id !== e.authorId ? (
                          <div className="flex items-center gap-1.5 whitespace-nowrap">
                            <Avatar employeeId={involvedEmployee.id}
                              name={involvedEmployee.name}
                              src={avatarMap.get(involvedEmployee.id)}
                              size="xxs"
                              className="bg-mauve-4 text-mauve-12 shadow-sm"
                            />
                            <span className="text-[11px] font-semibold text-muted-foreground">
                              {involvedEmployee.name}
                            </span>
                          </div>
                        ) : (
                          <span className="text-xs text-muted-foreground/50">-</span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          <LogPager page={page} setPage={setPage} hasMore={entries.length >= PAGE_SIZE} />
        </>
      )}
    </div>
  );
}
