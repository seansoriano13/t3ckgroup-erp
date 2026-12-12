import { tasksHref } from "@/utils/listLinks";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useAuth } from "../context/AuthContext";
import { taskService } from "../services/taskService.js";
import { Activity } from "lucide-react";
import { TASK_STATUS } from "../constants/status";
import TaskStatusBar from "./TaskStatusBar";
import ReportFigure from "./ui/ReportFigure";
import EmptyState from "./ui/EmptyState";
import { useNavigate } from "react-router";

export default function PersonalPipelineRadar({ selectedRange }) {
  const { user } = useAuth();
  const navigate = useNavigate();

  // Fetch the user's tasks (reusing dashboard query)
  const { data: rawTasks = [], isLoading: loadingTasks } = useQuery({
    queryKey: ["dashboardTasks", user?.id, "personal"],
    queryFn: () => taskService.getMyTasks(user?.id),
    enabled: !!user?.id,
  });

  const isLoading = loadingTasks;

  const stats = useMemo(() => {
    if (!rawTasks.length) return null;

    const rangeStart = selectedRange?.startDate
      ? new Date(`${selectedRange.startDate}T00:00:00`)
      : new Date(0);
    const rangeEnd = selectedRange?.endDate
      ? new Date(`${selectedRange.endDate}T00:00:00`)
      : new Date();

    let total = 0, draft = 0, rejected = 0, pendingHead = 0, pendingHr = 0, verified = 0;
    let totalGrade = 0, gradedCount = 0;

    rawTasks.forEach((task) => {
      const taskDate = new Date(task.createdAt);
      if (taskDate < rangeStart || taskDate >= rangeEnd) return;
      if (task.status === TASK_STATUS.DELETED) return;

      let matched = false;
      if (task.status === TASK_STATUS.INCOMPLETE) {
        draft++; matched = true;
      } else if (task.status === TASK_STATUS.AWAITING_APPROVAL) {
        pendingHead++; matched = true;
      } else if (task.status === TASK_STATUS.NOT_APPROVED) {
        rejected++; matched = true;
      } else if (task.status === TASK_STATUS.COMPLETE) {
        if (task.hrVerified) verified++; else pendingHr++;
        matched = true;
      }

      if (matched) total++;
      if (task.status === TASK_STATUS.COMPLETE && task.grade > 0) {
        totalGrade += task.grade;
        gradedCount++;
      }
    });

    return {
      total, draft, rejected, pendingHead, pendingHr, verified,
      avgGrade: gradedCount > 0 ? (totalGrade / gradedCount).toFixed(1) : "N/A",
      completionRate: Math.round(((pendingHead + pendingHr + verified) / total) * 100) || 0,
    };
  }, [rawTasks, selectedRange]);

  if (isLoading) {
    return <div className="h-40 rounded-xl bg-muted animate-pulse" />;
  }

  if (!stats || stats.total === 0) {
    return (
      <EmptyState icon={Activity} title="No tasks recorded for this period" />
    );
  }

  // The same flat headline heads get (DashboardStats): one figure, its stats, one status bar.
  return (
    <div className="grid gap-6">
      <ReportFigure
        label="Execution"
        figure={`${stats.completionRate}%`}
        note={`${stats.total} ${stats.total === 1 ? "task" : "tasks"} in ${selectedRange?.label || "this period"} · average grade ${stats.avgGrade}`}
        chart={
          <TaskStatusBar
            segments={[
              { label: "Incomplete", value: stats.draft, className: "bg-orange-a7" },
              { label: "Returned", value: stats.rejected, className: "bg-red-a7" },
              { label: "Awaiting approval", value: stats.pendingHead, className: "bg-violet-a7" },
              { label: "Completed", value: stats.pendingHr, className: "bg-blue-a7" },
              { label: "HR verified", value: stats.verified, className: "bg-green-a7" },
            ]}
          />
        }
      />
      <ReportFigure
        stats={[
          { label: "Incomplete", value: stats.draft, sub: "In progress", onClick: () => navigate(tasksHref({ status: TASK_STATUS.INCOMPLETE })) },
          { label: "Returned", value: stats.rejected, sub: "Needs fixing", tone: "attention", onClick: () => navigate(tasksHref({ status: TASK_STATUS.NOT_APPROVED })) },
          { label: "Awaiting approval", value: stats.pendingHead, sub: "Needs approval", onClick: () => navigate(tasksHref({ status: TASK_STATUS.AWAITING_APPROVAL })) },
          { label: "Completed", value: stats.pendingHr, sub: "Pending HR", onClick: () => navigate(tasksHref({ status: TASK_STATUS.COMPLETE })) },
          { label: "HR verified", value: stats.verified, sub: "HR approved", onClick: () => navigate(tasksHref({ status: TASK_STATUS.COMPLETE })) },
        ]}
      />
    </div>
  );
}
