import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { ClipboardCheck, ShieldCheck } from "lucide-react";
import { useAuth } from "../../../context/AuthContext";
import { taskService } from "../../../services/taskService.js";
import {
  selectHrPending,
  selectHrVerified,
  selectManagerDecided,
  selectManagerPending,
} from "../../../utils/approvalQueue.js";

/** The one cached task list the dashboard, the Approval Center and the profile page share. */
export const dashboardTasksKey = (userId) => ["dashboardTasks", userId, "all"];

/**
 * The Task Approvals page's two steps: the head's grade and HR's verification. Every other Approval type
 * has its page built on the engine's waiting list (EngineQueue, #1513); tasks keep this page for bulk work.
 */
export const APPROVAL_QUEUES = [
  {
    key: "tasks",
    path: "/approvals/tasks",
    label: "Task Approvals",
    icon: ClipboardCheck,
    can: (r) => r.isSuperAdmin || r.isHead,
  },
  {
    // HR's step of a task, shown on Task Approvals; no page of its own.
    key: "hr",
    path: "/approvals/tasks",
    label: "HR Verifications",
    icon: ShieldCheck,
    can: (r) => r.isSuperAdmin || r.isHr,
  },
];

export function useApprovalRoles() {
  const { user } = useAuth();
  return {
    user,
    isSuperAdmin: user?.is_super_admin === true || user?.isSuperAdmin === true,
    isHead: user?.is_head === true || user?.isHead === true,
    // DB-driven only: super admins do not inherit HR.
    isHr: user?.is_hr === true || user?.isHr === true,
  };
}

/**
 * The task queues the signed-in reviewer can act on, from the task list the rest of the app already
 * caches (`dashboardTasks`), so the page and the dashboard agree.
 *
 * `reportedToMeOnly` is the manager queue's scope toggle (My team / System-wide).
 */
export function useApprovalQueues({ reportedToMeOnly = true } = {}) {
  const roles = useApprovalRoles();
  const { user, isSuperAdmin, isHead } = roles;
  const tasksQuery = useQuery({
    queryKey: dashboardTasksKey(user?.id),
    queryFn: () => taskService.getAllTasks(),
    enabled: !!user?.id,
  });

  const rawTasks = tasksQuery.data;
  const queues = useMemo(() => {
    const tasks = rawTasks || [];
    const ctx = {
      userId: user?.id,
      userDept: user?.department,
      userSubDept: user?.sub_department || user?.subDepartment,
      isHead,
      isSuperAdmin,
      reportedToMeOnly,
    };
    return {
      managerPending: selectManagerPending(tasks, ctx),
      managerDecided: selectManagerDecided(tasks, ctx),
      hrPending: selectHrPending(tasks, user?.id),
      hrVerified: selectHrVerified(tasks, user?.id),
    };
  }, [rawTasks, user, isHead, isSuperAdmin, reportedToMeOnly]);

  return {
    roles,
    rawTasks: rawTasks || [],
    ...queues,
    isLoadingTasks: tasksQuery.isLoading,
    isErrorTasks: tasksQuery.isError,
    refetchTasks: tasksQuery.refetch,
  };
}
