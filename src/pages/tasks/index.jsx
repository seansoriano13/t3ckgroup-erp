import { scrollIntoViewGently } from "@/utils/scroll";
import { useState, useEffect, useMemo } from "react";
import QueryError from "@/components/ui/QueryError";
import { useSearchParams } from "react-router";
import { LayoutGrid, ListChecks, Table as TableIcon } from "lucide-react";
import { TASK_STATUS } from "../../constants/status.js";
import TaskCard from "../../components/TaskCard";
import TaskTableView from "../../components/TaskTableView.jsx";
import TaskFilterBar from "../../components/TaskFilterBar.jsx";
import { useAuth } from "../../context/AuthContext";
import { taskService } from "../../services/taskService.js";
import { useInfiniteQuery, keepPreviousData, useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/button";

// --- DATE PICKER IMPORTS ---
import DatePicker from "react-datepicker";
import "react-datepicker/dist/react-datepicker.css";
import { useTaskFilters } from "../../hooks/useTaskFilters.jsx";
import { useSavedFilters } from "../../hooks/useSavedFilters.js";
import { useTableRealtime } from "../../hooks/useTableRealtime.js";
import { employeeService } from "../../services/employeeService.js";
import PageShell from "../../components/ui/PageShell";
import { getMonthBoundaries, getYearBoundaries } from "../../utils/dateUtils";
import EmptyState from "../../components/ui/EmptyState";
import TabGroup from "../../components/ui/TabGroup";
import PageLoading from "@/components/ui/PageLoading";
import Dot from "../../components/ui/Dot";
import { openRecordWindow } from "@/utils/recordLink";
import { getPermissionContext } from "../../utils/permissions";
import { isSuperAdminRow } from "../../utils/personAccess";
import { isDepartmentWideHead } from "../../utils/departmentReach";
import { NO_TEAM, reportTasks } from "../../utils/whatToChase";

// Every mutation and the realtime hook below need the page's own list and the
// dashboard's shared task list to agree on freshness after any change.
const TASK_QUERY_KEYS = [["tasks"], ["dashboardTasks"]];

const TASKS_PAGE_SIZE = 100;

/**
 * The created_at window a timeframe filter covers, as ISO bounds, so the
 * server only sends that period. Mirrors useTaskFilters' client-side match;
 * an empty or unparseable filter means no window.
 */
function createdWindow(timeframe, value) {
  if (!value) return {};
  const parts = value.split("-").map(Number);
  if (parts.some(Number.isNaN)) return {};
  const [y, m = 1, d = 1] = parts;
  let start;
  let end;
  if (timeframe === "YEARLY") {
    start = new Date(y, 0, 1);
    end = new Date(y + 1, 0, 1);
  } else if (timeframe === "MONTHLY") {
    start = new Date(y, m - 1, 1);
    end = new Date(y, m, 1);
  } else if (timeframe === "DAILY") {
    start = new Date(y, m - 1, d);
    end = new Date(y, m - 1, d + 1);
  } else if (timeframe === "WEEKLY") {
    const picked = new Date(y, m - 1, d);
    const day = picked.getDay();
    start = new Date(y, m - 1, d - day + (day === 0 ? -6 : 1));
    end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
  } else {
    return {};
  }
  return {
    createdFrom: start.toISOString(),
    createdTo: new Date(end.getTime() - 1).toISOString(),
  };
}

// The Period filter's keys: a saved default on today's period follows the calendar.
const TASK_PERIOD_KEYS = { timeframe: "timeframe", value: "selectedDateFilter" };

/** Whose tasks a person sees when looking at only their own. */
const ownScope = (user) => ({
  deptFilter: user?.department || "ALL",
  subDeptFilter: user?.sub_department || user?.subDepartment || "ALL",
  employeeFilter: user?.id,
});

const COMPANY_SCOPE = { deptFilter: "ALL", subDeptFilter: "ALL", employeeFilter: "ALL" };

/**
 * The Tasks page's saved-default filter set: its keys and where each starts.
 * Whose tasks to show starts on real values, never a null placeholder: HR
 * and staff on their own tasks (the sidebar says "My Tasks"), heads their own
 * department.
 */
function taskFilterDefaults(user, { isHr, isManagement }) {
  const own = ownScope(user);
  return {
    statusFilter: "ALL",
    priorityFilter: "ALL",
    sortBy: "NEWEST",
    timeframe: "YEARLY",
    selectedDateFilter: `${new Date().getFullYear()}`,
    ...own,
    ...(isManagement && !isHr && { employeeFilter: "ALL" }),
    reportedToFilter: "ALL",
    crmOnly: false,
  };
}

/** `?report=<from>_<to>`: a list opened from the Accomplishment Report, for the range it showed. */
function reportRange(param) {
  const [from, to] = (param ?? "").split("_");
  // A cut-off or edited address opens the usual list.
  const isDay = (day) => /^\d{4}-\d{2}-\d{2}$/.test(day ?? "") && !Number.isNaN(new Date(`${day}T00:00:00`).getTime());
  return isDay(from) && isDay(to) ? { from, to } : null;
}

/** The Period filter that shows a report's range; a quarter or custom range has none. */
function reportPeriod({ from, to }) {
  const [year, month, day] = from.split("-").map(Number);
  if (day !== 1) return { selectedDateFilter: "" };
  if (to === getMonthBoundaries(`${year}-${month}`).endDate) {
    return { timeframe: "MONTHLY", selectedDateFilter: from.slice(0, 7) };
  }
  if (to === getYearBoundaries(year).endDate && month === 1) {
    return { timeframe: "YEARLY", selectedDateFilter: `${year}` };
  }
  return { selectedDateFilter: "" };
}

// One way to open a task: the global manager reads `?open=task:<id>`.
const openTask = (id, searchTerm) => openRecordWindow({ id, type: "TASK", searchTerm: searchTerm || undefined });

export default function TasksPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();

  // --- ROLE CHECKS ---
  const access = getPermissionContext(user);
  const isSA = access.isSuperAdmin;
  const isHr = access.isHr || isSA;
  const isHead = access.isHead;
  const isManagement = isHr || isHead;
  const userSubDept = user?.sub_department || user?.subDepartment;

  const isDeptWideHead = isHead && isDepartmentWideHead(userSubDept);

  // Pagination
  const ITEMS_PER_GROUP = 6; // tasks shown per status group per page
  const [groupPages, setGroupPages] = useState({});

  const setGroupPage = (key, page) =>
    setGroupPages((prev) => ({ ...prev, [key]: page }));

  // View Switcher Mode (Table vs Grid). Table is the Register default; the grid
  // stays as a display toggle because a card carries progress a row cannot.
  const [viewMode, setViewMode] = useState(() => {
    try {
      return localStorage.getItem("tasks_view_mode") || "table";
    } catch {
      return "table";
    }
  });

  const handleViewModeChange = (nextMode) => {
    setViewMode(nextMode);
    try {
      localStorage.setItem("tasks_view_mode", nextMode);
    } catch {
      /* ignore */
    }
  };

  // 1. Filter State — the saved-default filter set lives in one object, so its
  // defaults, first render and "current filters" can never disagree.
  const filterDefaults = taskFilterDefaults(user, { isHr, isManagement });
  const { initial: saved, hasSavedDefault, saveDefault, clearDefault, isDirty } =
    useSavedFilters("tasks", user?.id, filterDefaults, { period: TASK_PERIOD_KEYS });
  // A list opened from the Accomplishment Report holds what was counted there, so
  // the saved default does not narrow it.
  const [report, setReport] = useState(() => (isManagement ? reportRange(searchParams.get("report")) : null));
  const [filters, setFilters] = useState(() => {
    if (report) {
      return {
        ...filterDefaults,
        ...COMPANY_SCOPE,
        ...reportPeriod(report),
        statusFilter: searchParams.get("status") || "ALL",
        employeeFilter: searchParams.get("employee") || "ALL",
        deptFilter: searchParams.get("department") || "ALL",
        subDeptFilter: searchParams.get("subDepartment") || "ALL",
      };
    }
    const deepLinkEmployee = searchParams.get("employee");
    return {
      ...saved,
      // Staff are locked to their own tasks whatever was saved.
      ...(!isManagement && ownScope(user)),
      // A deep link to one person opens company-wide on them.
      ...(deepLinkEmployee && { ...COMPANY_SCOPE, employeeFilter: deepLinkEmployee }),
      // `?status=` from a Dashboard card
      statusFilter: searchParams.get("status") || saved.statusFilter,
    };
  });
  const { deptFilter, subDeptFilter } = filters;
  // HR Specific Toggle: opens on "My Tasks" to match the sidebar label; the
  // company view is one click away. "ALL" or "PERSONAL".
  const [hrViewMode, setHrViewMode] = useState(() =>
    !report && (filters.employeeFilter || user?.id) === user?.id ? "PERSONAL" : "ALL",
  );
  const [searchTerm, setSearchTerm] = useState("");
  // For non-management users, lock filters to their own account once user is loaded.
  // This effect intentionally only reacts to user?.id becoming available — it does
  // NOT include isManagement so management users are never affected.
  useEffect(() => {
    if (!user?.id) return; // wait until auth resolves
    if (!isManagement) {
      setFilters((prev) => ({ ...prev, ...ownScope(user) }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]); // deliberately exclude isManagement — roles don't change mid-session

  // Explicit handler for HR tab toggle — this is the ONLY place management
  // filters should be auto-reset; avoids any effect-based race condition.
  const handleHrViewModeChange = (newMode) => {
    setHrViewMode(newMode);
    setReport(null);
    const scope = newMode === "PERSONAL" ? ownScope(user) : COMPANY_SCOPE;
    setFilters((prev) => ({ ...prev, ...scope, reportedToFilter: "ALL" }));
  };

  // --- DB DATA STATES FOR DROPDOWNS ---
  const [allEmployees, setAllEmployees] = useState([]);
  const [allCategories, setAllCategories] = useState([]);

  // 3. UI State (Pop-ups)

  useTableRealtime("tasks", { invalidateKeys: TASK_QUERY_KEYS });

  // Fetch all employees and categories
  useEffect(() => {
    const fetchTopology = async () => {
      if (isManagement) {
        const employees = await employeeService.getAllEmployees();
        if (employees) setAllEmployees(employees);
      }

      const categories = await employeeService.getAllCategories();
      if (categories) setAllCategories(categories);
    };

    fetchTopology();
  }, [isManagement]);

  // Fetch all tasks
  const fetchStrategy = isHr
    ? hrViewMode === "ALL"
      ? "all"
      : "personal"
    : isManagement
      ? "all"
      : "personal";

  // Only the selected period is fetched, and in pages, so a wide filter (a
  // whole year) doesn't pull every task up front. Older pages load on demand.
  const range =
    report?.from && !filters.selectedDateFilter
      ? {
          createdFrom: new Date(`${report.from}T00:00:00`).toISOString(),
          createdTo: new Date(new Date(`${report.to}T00:00:00`).getTime() - 1).toISOString(),
        }
      : createdWindow(filters.timeframe, filters.selectedDateFilter);
  // "No sub-department" has no server filter: it is narrowed on screen.
  const serverTeam = (value) => (value !== "ALL" && value !== NO_TEAM ? value : null);
  // Whose tasks the company view shows is narrowed on the server, so a page of
  // 100 is 100 of that department's or person's tasks, not the company's newest
  // 100 with most of them filtered out on screen.
  const scope =
    fetchStrategy === "all"
      ? {
          loggedBy: filters.employeeFilter !== "ALL" ? filters.employeeFilter : null,
          department: serverTeam(filters.deptFilter),
          subDepartment: serverTeam(filters.subDeptFilter),
        }
      : {};
  // A search, a status, priority or "reported to" filter, or a sort other than
  // newest first checks every task in the period, not just the pages loaded so
  // far: otherwise a match older than the first 100 tasks never shows.
  const needsWholePeriod =
    searchTerm.trim() !== "" ||
    Boolean(report) ||
    filters.deptFilter === NO_TEAM ||
    filters.subDeptFilter === NO_TEAM ||
    filters.statusFilter !== "ALL" ||
    filters.priorityFilter !== "ALL" ||
    filters.reportedToFilter !== "ALL" ||
    Boolean(filters.crmOnly) ||
    filters.sortBy !== "NEWEST";
  const {
    data,
    isLoading,
    isError,
    refetch,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    queryKey: [
      "tasks",
      user?.id,
      fetchStrategy,
      range.createdFrom,
      range.createdTo,
      scope.loggedBy ?? null,
      scope.department ?? null,
      scope.subDepartment ?? null,
      needsWholePeriod,
    ],
    // A page starts after the oldest task already loaded (its time and id), not at a row number,
    // so a task logged meanwhile neither repeats a task nor pushes one out of reach.
    initialPageParam: null,
    queryFn: ({ pageParam }) => {
      const page = needsWholePeriod
        ? { ...range, ...scope }
        : { ...range, ...scope, from: 0, to: TASKS_PAGE_SIZE - 1, before: pageParam };
      return fetchStrategy === "all"
        ? taskService.getAllTasks(page)
        : taskService.getMyTasks(user?.id, page);
    },
    getNextPageParam: (lastPage) =>
      !needsWholePeriod && lastPage.length === TASKS_PAGE_SIZE
        ? { at: lastPage[lastPage.length - 1].createdAt, id: lastPage[lastPage.length - 1].id }
        : undefined,
    enabled: !!user?.id,
    placeholderData: keepPreviousData,
  });
  const rawTasks = useMemo(() => data?.pages.flat() ?? [], [data]);

  const editTaskMutation = useMutation({
    mutationFn: (updatedData) =>
      taskService.updateTask(updatedData.id, updatedData),
    onSuccess: () => {
      TASK_QUERY_KEYS.forEach((queryKey) => queryClient.invalidateQueries({ queryKey }));
    },
    onError: (error) => {
      console.error("Failed to update task:", error);
      toast.error("Could not update the task. Check your connection and try again.");
    },
  });

  // --- BUILD DYNAMIC DROPDOWNS ---
  const uniqueDepts = useMemo(() => {
    const fromCats = allCategories.map((c) => c.department);
    const fromEmps = allEmployees.map((e) => e.department);
    return [...new Set([...fromCats, ...fromEmps].filter(Boolean))].sort();
  }, [allCategories, allEmployees]);

  const uniqueSubDepts = useMemo(() => {
    const filteredCats =
      deptFilter === "ALL"
        ? allCategories
        : allCategories.filter((c) => c.department === deptFilter);
    const filteredEmps =
      deptFilter === "ALL"
        ? allEmployees
        : allEmployees.filter((e) => e.department === deptFilter);

    const fromCats = filteredCats.map((c) => c.subDepartment);
    const fromEmps = filteredEmps.map(
      (e) => e.subDepartment || e.sub_department,
    );

    return [...new Set([...fromCats, ...fromEmps].filter(Boolean))].sort();
  }, [allCategories, allEmployees, deptFilter]);

  const uniqueEmployees = useMemo(() => {
    if (!isManagement) {
      return user ? [{ id: user.id, name: user.name }] : [];
    }
    let pool = allEmployees.filter((e) => !isSuperAdminRow(e));
    if (deptFilter !== "ALL")
      pool = pool.filter((e) => e.department === deptFilter);
    if (subDeptFilter !== "ALL")
      pool = pool.filter((e) => e.subDepartment === subDeptFilter);
    return pool.sort((a, b) => a.name.localeCompare(b.name));
  }, [allEmployees, deptFilter, subDeptFilter, isManagement, user]);

  // --- THE MASTER FILTER ENGINE ---
  // The report's own rules (whose tasks count, and its range) before the filters.
  const listedTasks = useMemo(
    () => (report ? reportTasks(rawTasks, user, report) : rawTasks),
    [report, rawTasks, user],
  );
  const filteredEmployeesForFilters =
    isHr && hrViewMode === "PERSONAL" ? [] : allEmployees;

  const { filteredTasks: sortedAndFilteredTasks } = useTaskFilters(
    listedTasks,
    {
      ...filters,
      searchTerm,
      hrFilter: "ALL", // Default to ALL since standard tasks view doesn't use it yet
    },
    {
      isManagement: isHr && hrViewMode === "PERSONAL" ? false : isManagement,
      allEmployees: filteredEmployeesForFilters,
    },
  );

  // --- HANDLERS TO RESET PAGINATION ---
  const wrapFilter = (setter) => (val) => {
    setter(val);
    setGroupPages({});
  };

  const changeFilter = (key) => (val) => {
    // Another period leaves the report's range behind, but not whose tasks it counted.
    if (key === "timeframe" || key === "selectedDateFilter") setReport((prev) => prev && {});
    setFilters((prev) => ({ ...prev, [key]: val }));
    setGroupPages({});
  };

  // One name per screen: the page title is the nav word (#1365, D1).
  const title = "My Tasks";

  const description = isHr
    ? hrViewMode === "ALL"
      ? "Monitor and filter all task logs."
      : "Manage and filter your own personal tasks."
    : isManagement
      ? "Monitor and filter employee task logs."
      : "Manage and filter your logged tasks.";

  // --- LOADING / ERROR STATES ---
  // The header stays on screen; only the body waits or shows the error.
  if (isLoading) {
    return (
      <PageShell title={title} description={description}>
        <PageLoading label="tasks" className="min-h-[40svh]" />
      </PageShell>
    );
  }

  if (isError)
    return (
      <PageShell title={title} description={description}>
        <QueryError title="Tasks could not be loaded." onRetry={refetch} />
      </PageShell>
    );

  const isPersonalView = isHr && hrViewMode === "PERSONAL";
  // A staff member, or HR looking at their own tasks, is locked to their own
  // tasks; only a wider view lets the people/department filters move.
  const canPickPeople = isManagement && !isPersonalView;
  const canPickDepartment = isHr ? !isPersonalView : isDeptWideHead;

  const clearAllFilters = () => {
    setSearchTerm("");
    setReport(null);
    setGroupPages({});
    setFilters((prev) => ({
      ...prev,
      statusFilter: "ALL",
      priorityFilter: "ALL",
      selectedDateFilter: "",
      reportedToFilter: "ALL",
      crmOnly: false,
      // A head who cannot pick a department goes back to their own.
      ...(report && { deptFilter: filterDefaults.deptFilter, subDeptFilter: filterDefaults.subDeptFilter }),
      ...(canPickPeople && {
        ...(canPickDepartment && { deptFilter: "ALL" }),
        subDeptFilter: "ALL",
        employeeFilter: "ALL",
      }),
    }));
  };

  const loadOlder = hasNextPage ? (
    <Button variant="outline" size="sm" disabled={isFetchingNextPage} onClick={() => fetchNextPage()}>
      {isFetchingNextPage ? "Loading…" : "Load older tasks"}
    </Button>
  ) : null;

  return (
    <PageShell
      title={title}
      description={report ? "The tasks counted in the Accomplishment Report. Clear all shows the usual list." : description}
      action={
        <TabGroup
          variant="pill"
          size="sm"
          tabs={[
            { value: "table", label: "Table", icon: TableIcon },
            { value: "grid", label: "Grid", icon: LayoutGrid },
          ]}
          activeTab={viewMode}
          onChange={handleViewModeChange}
          className="shrink-0"
        />
      }
      toolbar={
        <>
          {isHr && (
            // Below laptop width the switch takes its own line, so the filter bar has the full width and
            // Clear all stays on the same line as the search instead of wrapping under it.
            <div className="max-lg:basis-full">
              <TabGroup
                variant="pill"
                size="sm"
                tabs={[
                  { value: "ALL", label: "Company" },
                  { value: "PERSONAL", label: "My Tasks" },
                ]}
                activeTab={hrViewMode}
                onChange={handleHrViewModeChange}
              />
            </div>
          )}
          <TaskFilterBar
            searchTerm={searchTerm}
            onSearchChange={wrapFilter(setSearchTerm)}
            filters={filters}
            onChange={(key, value) => changeFilter(key)(value)}
            onClearAll={clearAllFilters}
            saveDefault={{
              hasSavedDefault,
              isDirty: isDirty(filters),
              onSave: () => saveDefault(filters),
              onClear: clearDefault,
            }}
            scope={{ canPickPeople, canPickDepartment }}
            departments={uniqueDepts}
            subDepartments={uniqueSubDepts}
            people={uniqueEmployees}
          />
        </>
      }
    >
      {viewMode === "table" ? (
        <div className="pb-10">
          <TaskTableView
            tasks={sortedAndFilteredTasks}
            searchTerm={searchTerm}
            filtered={rawTasks.length > 0}
            onClearFilters={clearAllFilters}
            onView={(task) => openTask(task.id, searchTerm)}
            onSilentUpdate={(payload) => editTaskMutation.mutateAsync(payload)}
            footerEnd={loadOlder}
          />
        </div>
      ) : (
        /* THE CATEGORIZED GRID — each group has its own pagination */
        <div className="space-y-12 pb-10">
        {[
          "INCOMPLETE",
          "AWAITING_APPROVAL",
          "COMPLETE_UNVERIFIED",
          "COMPLETE_VERIFIED",
          "NOT APPROVED",
        ].map((statusKey) => {
          // All tasks that belong to this group
          const allGroupTasks = sortedAndFilteredTasks.filter((t) => {
            if (statusKey === "COMPLETE_UNVERIFIED")
              return t.status === TASK_STATUS.COMPLETE && !t.hrVerified;
            if (statusKey === "COMPLETE_VERIFIED")
              return t.status === TASK_STATUS.COMPLETE && t.hrVerified;
            if (statusKey === "AWAITING_APPROVAL")
              return t.status === TASK_STATUS.AWAITING_APPROVAL;
            if (statusKey === "INCOMPLETE")
              return t.status === TASK_STATUS.INCOMPLETE;
            if (statusKey === "NOT APPROVED")
              return t.status === TASK_STATUS.NOT_APPROVED;

            return t.status === statusKey;
          });
          if (allGroupTasks.length === 0) return null;

          const totalGroupPages = Math.ceil(
            allGroupTasks.length / ITEMS_PER_GROUP,
          );
          // A task finished or deleted on the group's last page can leave that
          // page empty; show the last page that still has tasks.
          const currentGroupPage = Math.min(groupPages[statusKey] || 1, totalGroupPages);
          const groupTasks = allGroupTasks.slice(
            (currentGroupPage - 1) * ITEMS_PER_GROUP,
            currentGroupPage * ITEMS_PER_GROUP,
          );

          return (
            <div
              key={statusKey}
              className="space-y-4 group-container scroll-mt-24"
            >
              {/* Group Header */}
              <div className="flex items-center gap-3 border-b border-border pb-2 px-1">
                <Dot
                  size="w-2 h-2"
                  className="shadow-[0_0_8px_rgba(0,0,0,0.2)]"
                  color={
                    statusKey === "COMPLETE_VERIFIED"
                      ? "bg-green-9"
                      : statusKey === "COMPLETE_UNVERIFIED"
                        ? "bg-green-8"
                        : statusKey === "AWAITING_APPROVAL"
                          ? "bg-blue-9"
                          : statusKey === "NOT APPROVED"
                            ? "bg-destructive"
                            : "bg-amber-9"
                  }
                />
                <h3 className="text-label font-black text-muted-foreground uppercase tracking-[0.2em]">
                  {statusKey === "COMPLETE_VERIFIED"
                    ? "Verified"
                    : statusKey === "COMPLETE_UNVERIFIED"
                      ? "Completed (Unverified)"
                      : statusKey === "AWAITING_APPROVAL"
                        ? "Awaiting Approval"
                        : statusKey === "NOT APPROVED"
                          ? "Not Approved"
                          : "Pending / In Progress"}
                </h3>
                <span className="text-label font-bold text-muted-foreground bg-card px-2 py-0.5 rounded-full border border-border ml-auto">
                  {allGroupTasks.length} Total
                </span>
              </div>

              {/* Task Cards */}
              <div
                className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4 md:gap-5 items-stretch"
                style={{ minHeight: totalGroupPages > 1 ? "420px" : "auto" }}
              >
                {groupTasks.map((task) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    searchTerm={searchTerm}
                    onView={() => openTask(task.id, searchTerm)}
                    onSilentUpdate={(payload) =>
                      editTaskMutation.mutateAsync(payload)
                    }
                  />
                ))}
              </div>

              {/* Per-Group Mini Pagination */}
              {totalGroupPages > 1 && (
                <div className="flex items-center justify-end gap-3 pt-1">
                  <span className="text-label font-bold text-muted-foreground uppercase tracking-widest">
                    Page {currentGroupPage} / {totalGroupPages}
                  </span>
                  <div className="flex gap-1">
                    <Button
                      variant="outline"
                      disabled={currentGroupPage === 1}
                      onClick={(e) => {
                        setGroupPage(statusKey, currentGroupPage - 1);
                        scrollIntoViewGently(e.target.closest(".group-container"), "nearest");
                      }}
                      aria-label="Previous page"
                      className="h-auto rounded bg-muted/50 px-3 py-1 text-xs font-bold disabled:opacity-30 active:scale-95"
                    >
                      ←
                    </Button>
                    {/* Page number pills */}
                    {(() => {
                      let startPage = Math.max(1, currentGroupPage - 2);
                      let endPage = Math.min(
                        totalGroupPages,
                        currentGroupPage + 2,
                      );

                      if (currentGroupPage <= 3) {
                        endPage = Math.min(totalGroupPages, 5);
                      } else if (currentGroupPage >= totalGroupPages - 2) {
                        startPage = Math.max(1, totalGroupPages - 4);
                      }

                      const pages = [];
                      if (startPage > 1) {
                        pages.push(1);
                        if (startPage > 2) pages.push("...");
                      }

                      for (let i = startPage; i <= endPage; i++) {
                        pages.push(i);
                      }

                      if (endPage < totalGroupPages) {
                        if (endPage < totalGroupPages - 1) pages.push("...");
                        pages.push(totalGroupPages);
                      }

                      return pages.map((p, idx) =>
                        p === "..." ? (
                          <span
                            key={idx}
                            aria-hidden="true"
                            className="inline-flex h-7 w-7 items-center justify-center text-xs font-bold text-muted-foreground/80 opacity-50"
                          >
                            ...
                          </span>
                        ) : (
                        <Button
                          key={idx}
                          variant="outline"
                          size="icon"
                          aria-label={`Page ${p}`}
                          aria-current={p === currentGroupPage ? "page" : undefined}
                          onClick={(e) => {
                            setGroupPage(statusKey, p);
                            scrollIntoViewGently(e.target.closest(".group-container"), "nearest");
                          }}
                          className={`h-7 w-7 text-xs font-bold ${p === currentGroupPage
                            ? "bg-primary text-primary-foreground border-primary hover:bg-primary"
                            : "bg-muted/50 text-muted-foreground/80 border-border hover:border-mauve-5"
                            }`}
                        >
                          {p}
                        </Button>
                        ),
                      );
                    })()}
                    <Button
                      variant="outline"
                      disabled={currentGroupPage === totalGroupPages}
                      onClick={(e) => {
                        setGroupPage(statusKey, currentGroupPage + 1);
                        scrollIntoViewGently(e.target.closest(".group-container"), "nearest");
                      }}
                      aria-label="Next page"
                      className="h-auto rounded bg-muted/50 px-3 py-1 text-xs font-bold disabled:opacity-30 active:scale-95"
                    >
                      →
                    </Button>
                  </div>
                </div>
              )}
            </div>
          );
        })}

        {sortedAndFilteredTasks.length === 0 && (
          <EmptyState
            icon={ListChecks}
            title="No tasks found"
            description={rawTasks.length > 0 ? "No tasks match these filters." : undefined}
            action={
              rawTasks.length > 0 ? (
                <Button variant="outline" size="sm" className="mt-2" onClick={clearAllFilters}>
                  Clear filters
                </Button>
              ) : undefined
            }
          />
        )}
      </div>
      )}

      {/* In the table, "Load older tasks" sits in the table's pager; the grid keeps it below. */}
      {viewMode !== "table" && hasNextPage && (
        <div className="flex justify-center pb-10">{loadOlder}</div>
      )}

    </PageShell>
  );
}
