import { tasksHref } from "@/utils/listLinks";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "../context/AuthContext.jsx";
import { taskService } from "../services/taskService.js";
import { TASK_STATUS } from "../constants/status.js";
import { useNavigate } from "react-router";
import ReportFigure from "./ui/ReportFigure.jsx";
import QueryError from "./ui/QueryError.jsx";
import TaskStatusBreakdown from "./TaskStatusBreakdown.jsx";
import ChaseList from "./dashboard/ChaseList.jsx";
import { getPermissionContext } from "../utils/permissions";
import { chase, REPORT_STATUSES, reportTasks } from "../utils/whatToChase";

// The bar and dot colour of each status.
const STATUS_COLORS = {
  incomplete: "bg-mauve-a7",
  overdue: "bg-amber-a8",
  awaiting: "bg-violet-a7",
  returned: "bg-red-a7",
  pendingHr: "bg-blue-a7",
  verified: "bg-green-a7",
};

/**
 * The Accomplishment Report's summary. HR and Heads get "What to chase" over
 * the month's six totals; everyone else gets their own counts.
 */
export default function DashboardStats({ selectedRange }) {
  const { user } = useAuth();
  const navigate = useNavigate();

  const { isHr, isHead } = getPermissionContext(user);
  const isManagement = isHr || isHead;

  // Used cached data
  const { data: rawTasks = [], isLoading, isError, refetch } = useQuery({
    queryKey: ["dashboardTasks", user?.id, isManagement ? "all" : "personal"],
    queryFn: () =>
      isManagement
        ? taskService.getAllTasks()
        : taskService.getMyTasks(user?.id),
    enabled: !!user?.id,
  });

  const tasks = useMemo(
    () => reportTasks(rawTasks, user, { from: selectedRange?.startDate, to: selectedRange?.endDate }),
    [rawTasks, user, selectedRange],
  );

  if (isLoading) {
    return <div className="h-40 rounded-xl bg-muted animate-pulse" />;
  }
  if (isError) return <QueryError title="Tasks could not be loaded." onRetry={refetch} />;

  const period = selectedRange?.label;

  if (isManagement) {
    // One line per team for HR, one per person for a Head.
    const by = isHr ? "team" : "person";
    const { lines, more, totals } = chase(tasks, { by });
    const open = (params) => navigate(tasksHref({ report: selectedRange, ...params }));
    const statusFilter = (key) => REPORT_STATUSES.find((s) => s.key === key).filter;
    return (
      <section className="grid gap-5 border-b border-border pb-6">
        <ChaseList
          lines={lines}
          more={more}
          by={by}
          caption={period}
          onOpen={(line) => open({ ...line.filter, status: statusFilter(line.status) })}
        />
        <TaskStatusBreakdown
          caption={period}
          onAll={() => open({})}
          segments={REPORT_STATUSES.map((s) => ({
            label: s.label,
            value: totals[s.key],
            tone: s.key === "overdue" ? "attention" : undefined,
            className: STATUS_COLORS[s.key],
            onClick: () => open({ status: s.filter }),
          }))}
        />
      </section>
    );
  }

  const mine = tasks.filter((t) => t.loggedById === user?.id);
  const count = (matches) => mine.filter(matches).length;
  const toTasks = (status) => () => navigate(tasksHref({ status }));

  const items = [
    { label: "Incomplete", value: count((t) => t.status === TASK_STATUS.INCOMPLETE && !t.endAt), sub: "Still being logged" },
    { label: "Awaiting approval", value: count((t) => (t.status === TASK_STATUS.INCOMPLETE && !!t.endAt) || t.status === TASK_STATUS.AWAITING_APPROVAL), sub: "Waiting on review", onClick: toTasks(TASK_STATUS.AWAITING_APPROVAL) },
    { label: "Completed", value: count((t) => t.status === TASK_STATUS.COMPLETE && !t.hrVerified), sub: "Pending HR", onClick: toTasks(TASK_STATUS.COMPLETE) },
    // For My Completed, it's tasks that are FULLY completed and verified
    { label: "HR verified", value: count((t) => t.status === TASK_STATUS.COMPLETE && t.hrVerified), sub: "HR approved", onClick: toTasks(TASK_STATUS.COMPLETE) },
  ];

  return <ReportFigure stats={items} />;
}
