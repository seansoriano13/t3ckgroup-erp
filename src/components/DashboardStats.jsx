import { tasksHref } from "@/utils/listLinks";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "../context/AuthContext.jsx";
import { taskService } from "../services/taskService.js";
import { TASK_STATUS } from "../constants/status.js";
import { selectTasksWaitingOn } from "../utils/approvalQueue.js";
import { useNavigate } from "react-router";
import ReportFigure from "./ui/ReportFigure.jsx";
import TaskStatusBreakdown from "./TaskStatusBreakdown.jsx";
import { getPermissionContext } from "../utils/permissions";
import { isSuperAdminRow } from "../utils/personAccess";
import { inHeadsTeam } from "../utils/departmentReach";

export default function DashboardStats({ selectedRange }) {
  const { user } = useAuth();
  const navigate = useNavigate();

  const { isHr } = getPermissionContext(user);
  const isHead = user?.is_head || user?.isHead;
  const isManagement = isHr || isHead;
  const userSubDept = user?.sub_department || user?.subDepartment;
  const userDept = user?.department;

  // Used cached data
  const { data: rawTasks = [], isLoading: isTasksLoading } = useQuery({
    queryKey: ["dashboardTasks", user?.id, isManagement ? "all" : "personal"],
    queryFn: () =>
      isManagement
        ? taskService.getAllTasks()
        : taskService.getMyTasks(user?.id),
    enabled: !!user?.id,
  });

  // The headline counts every task waiting on this person, from any month, off
  // the same list and rule as the sidebar badge and the Needs me today strip
  // (same query key, so it is read once). It used to count only the picked
  // month and only the head's own department, so it disagreed with the strip.
  const { data: approvalCandidates = [], isLoading: isWaitingLoading } = useQuery({
    queryKey: ["dashboardTasks", user?.id, "approvalCandidates"],
    queryFn: () => taskService.getApprovalCandidates(),
    enabled: !!user?.id && isManagement,
  });
  const waitingOnMe = useMemo(
    () => selectTasksWaitingOn(approvalCandidates, user).length,
    [approvalCandidates, user],
  );

  const isLoading = isTasksLoading || isWaitingLoading;

  const stats = useMemo(() => {
    // 1. Filter tasks for ONLY this date range, EXCLUDING Super Admin
    const rangeStart = selectedRange?.startDate
      ? new Date(`${selectedRange.startDate}T00:00:00`)
      : new Date(0);
    const rangeEnd = selectedRange?.endDate
      ? new Date(`${selectedRange.endDate}T00:00:00`)
      : new Date();

    const thisMonthTasks = rawTasks.filter((t) => {
      const taskDate = new Date(t.createdAt);

      const roleStr = (t.creator?.role || "").toLowerCase();
      const deptStr = (t.creator?.department || "").toLowerCase();
      if (
        t.status === TASK_STATUS.DELETED ||
        isSuperAdminRow(t.creator) ||
        roleStr.includes("admin") ||
        deptStr.includes("management")
      ) {
        return false;
      }

      return taskDate >= rangeStart && taskDate < rangeEnd;
    });

    // 2. Calculate Personal Stats
    const myTasks = thisMonthTasks.filter((t) => t.loggedById === user?.id);
    const myPending = myTasks.filter(
      (t) => t.status === TASK_STATUS.INCOMPLETE && !t.endAt,
    ).length;
    const myPendingApproval = myTasks.filter(
      (t) =>
        (t.status === TASK_STATUS.INCOMPLETE && !!t.endAt) ||
        t.status === TASK_STATUS.AWAITING_APPROVAL,
    ).length;
    const myPendingHr = myTasks.filter(
      (t) => t.status === TASK_STATUS.COMPLETE && !t.hrVerified,
    ).length;
    // For My Completed, it's tasks that are FULLY completed and verified
    const myCompleted = myTasks.filter(
      (t) => t.status === TASK_STATUS.COMPLETE && t.hrVerified,
    ).length;

    // 3. Calculate Management Stats (Only if Head or HR)
    let teamInProgress = 0;
    let teamCompleted = 0;
    let teamPendingHr = 0;
    let teamRejected = 0;
    let teamAwaitingApproval = 0;
    let teamAllTasks = 0;

    let hrInProgress = 0;
    let hrOverdueUnsubmitted = 0;
    let hrAwaitingHead = 0;
    let hrPendingVerification = 0;
    let hrRejected = 0;
    let hrVerified = 0;
    let hrAllTasks = 0;
    let teamOverdue = 0;
    let teamAwaitingOthers = 0;

    const now = new Date();

    if (isHr) {
      // Every task once, so the counts add up to All tasks. Overdue: still
      // INCOMPLETE with its end time passed (not submitted). Incomplete: every
      // other INCOMPLETE task, still being logged.
      const overdue = (t) =>
        t.status === TASK_STATUS.INCOMPLETE && t.endAt && new Date(t.endAt) < now;
      hrInProgress = thisMonthTasks.filter(
        (t) => t.status === TASK_STATUS.INCOMPLETE && !overdue(t),
      ).length;
      hrOverdueUnsubmitted = thisMonthTasks.filter(overdue).length;
      // AWAITING APPROVAL → employee submitted, Head hasn't reviewed
      hrAwaitingHead = thisMonthTasks.filter(
        (t) => t.status === TASK_STATUS.AWAITING_APPROVAL,
      ).length;
      hrPendingVerification = thisMonthTasks.filter(
        (t) => t.status === TASK_STATUS.COMPLETE && !t.hrVerified,
      ).length;
      hrVerified = thisMonthTasks.filter(
        (t) => t.status === TASK_STATUS.COMPLETE && t.hrVerified,
      ).length;
      hrRejected = thisMonthTasks.filter(
        (t) => t.status === TASK_STATUS.NOT_APPROVED,
      ).length;
      hrAllTasks = thisMonthTasks.length;
    } else if (isHead) {
      let teamTasks = thisMonthTasks.filter((t) => t.loggedById !== user?.id);

      // Head only tracks their sub-department, or entire department if no sub-dept
      teamTasks = teamTasks.filter((t) => {
        const taskSubDept =
          t.sub_department ||
          t.creator?.sub_department ||
          t.employees?.sub_department;
        const taskDept = t.creator?.department || t.employees?.department;
        return inHeadsTeam(
          { department: userDept, subDepartment: userSubDept },
          { department: taskDept, subDepartment: taskSubDept },
        );
      });

      const teamOverdueTask = (t) =>
        t.status === TASK_STATUS.INCOMPLETE && t.endAt && new Date(t.endAt) < now;
      teamOverdue = teamTasks.filter(teamOverdueTask).length;
      teamInProgress = teamTasks.filter(
        (t) => t.status === TASK_STATUS.INCOMPLETE && !teamOverdueTask(t),
      ).length;
      // Mirror approvals/tasks/index.jsx: reportedTo takes priority over dept matching
      const isMine = (t) => (t.reportedTo ? t.reportedTo === user?.id : true);
      teamAwaitingApproval = teamTasks.filter(
        (t) => t.status === TASK_STATUS.AWAITING_APPROVAL && isMine(t),
      ).length;
      // Team tasks waiting on another head (reported to someone else).
      teamAwaitingOthers = teamTasks.filter(
        (t) => t.status === TASK_STATUS.AWAITING_APPROVAL && !isMine(t),
      ).length;
      // HR verified is the completed tasks HR has verified. It used to count
      // every completed task, so a task still pending HR showed in both.
      teamCompleted = teamTasks.filter(
        (t) => t.status === TASK_STATUS.COMPLETE && t.hrVerified,
      ).length;
      teamRejected = teamTasks.filter(
        (t) => t.status === TASK_STATUS.NOT_APPROVED,
      ).length;
      teamPendingHr = teamTasks.filter(
        (t) => t.status === TASK_STATUS.COMPLETE && !t.hrVerified,
      ).length;
      teamAllTasks = teamTasks.length;
    }

    return {
      myPending,
      myPendingApproval,
      myPendingHr,
      myCompleted,
      teamInProgress,
      teamAwaitingApproval,
      teamCompleted,
      teamRejected,
      teamPendingHr,
      teamAllTasks,
      teamOverdue,
      teamAwaitingOthers,
      hrInProgress,
      hrVerified,
      hrOverdueUnsubmitted,
      hrAwaitingHead,
      hrPendingVerification,
      hrRejected,
      hrAllTasks,
    };
  }, [
    rawTasks,
    user?.id,
    isHead,
    isHr,
    userSubDept,
    userDept,
    selectedRange,
  ]);

  if (isLoading) {
    return <div className="h-40 rounded-xl bg-muted animate-pulse" />;
  }

  const toTasks = (status) => () =>
    navigate(tasksHref({ status }));

  // One headline (what waits on this person), then every task in the period
  // once: a bar and one count per status, which add up to the total. The old
  // layout showed a bar of some statuses beside a row of others, so the bar's
  // total and "All tasks" disagreed and three counts appeared twice.
  const period = selectedRange?.label;
  const toAll = () => navigate("/tasks");
  const layout = (headline, segments) => (
    <section className="grid gap-6 border-b border-border pb-6 lg:grid-cols-[minmax(0,220px)_minmax(0,1fr)] lg:gap-10">
      {headline}
      <TaskStatusBreakdown segments={segments} caption={period} onAll={toAll} />
    </section>
  );

  if (isHr) {
    return layout(
      <ReportFigure
        label={isHead ? "Waiting on you" : "Waiting on HR"}
        figure={waitingOnMe}
        note={
          isHead
            ? "Tasks waiting for your grade or HR's check, from any month"
            : "Graded tasks waiting for HR to verify, from any month"
        }
      />,
      [
        { label: "Incomplete", value: stats.hrInProgress, sub: "Still being logged", className: "bg-mauve-a7", onClick: toTasks(TASK_STATUS.INCOMPLETE) },
        { label: "Overdue", value: stats.hrOverdueUnsubmitted, sub: "Not submitted", tone: "attention", className: "bg-amber-a8", onClick: toTasks(TASK_STATUS.INCOMPLETE) },
        { label: "Awaiting approval", value: stats.hrAwaitingHead, sub: "Waiting on Heads", className: "bg-violet-a7", onClick: toTasks(TASK_STATUS.AWAITING_APPROVAL) },
        { label: "Returned", value: stats.hrRejected, sub: "Needs fixing", className: "bg-red-a7", onClick: toTasks(TASK_STATUS.NOT_APPROVED) },
        { label: "Pending HR", value: stats.hrPendingVerification, sub: "To verify", className: "bg-blue-a7", onClick: toTasks(TASK_STATUS.COMPLETE) },
        { label: "HR verified", value: stats.hrVerified, sub: "Done", className: "bg-green-a7", onClick: toTasks(TASK_STATUS.COMPLETE) },
      ],
    );
  }

  if (isHead) {
    return layout(
      <ReportFigure
        label="Waiting on you"
        figure={waitingOnMe}
        note="Tasks waiting for your grade, from any month"
      />,
      [
        { label: "Incomplete", value: stats.teamInProgress, sub: "Still being logged", className: "bg-mauve-a7", onClick: toTasks(TASK_STATUS.INCOMPLETE) },
        { label: "Overdue", value: stats.teamOverdue, sub: "Not submitted", tone: "attention", className: "bg-amber-a8", onClick: toTasks(TASK_STATUS.INCOMPLETE) },
        { label: "Awaiting approval", value: stats.teamAwaitingApproval + stats.teamAwaitingOthers, sub: stats.teamAwaitingOthers ? `${stats.teamAwaitingApproval} on you` : "Waiting on you", className: "bg-violet-a7", onClick: toTasks(TASK_STATUS.AWAITING_APPROVAL) },
        { label: "Returned", value: stats.teamRejected, sub: "Needs fixing", className: "bg-red-a7", onClick: toTasks(TASK_STATUS.NOT_APPROVED) },
        { label: "Pending HR", value: stats.teamPendingHr, sub: "Waiting on HR", className: "bg-blue-a7", onClick: toTasks(TASK_STATUS.COMPLETE) },
        { label: "HR verified", value: stats.teamCompleted, sub: "Done", className: "bg-green-a7", onClick: toTasks(TASK_STATUS.COMPLETE) },
      ],
    );
  }

  const items = [
      { label: "Incomplete", value: stats.myPending, sub: "Still being logged" },
      { label: "Awaiting approval", value: stats.myPendingApproval, sub: "Waiting on review", onClick: toTasks(TASK_STATUS.AWAITING_APPROVAL) },
      { label: "Completed", value: stats.myPendingHr, sub: "Pending HR", onClick: toTasks(TASK_STATUS.COMPLETE) },
      { label: "HR verified", value: stats.myCompleted, sub: "HR approved", onClick: toTasks(TASK_STATUS.COMPLETE) },
  ];

  return <ReportFigure stats={items} />;
}
