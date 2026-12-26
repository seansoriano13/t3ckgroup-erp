import { useAuth } from "../context/AuthContext";
import ProtectedRoute from "../components/ProtectedRoute";

import TasksList from "../components/TasksList.jsx";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import DashboardStats from "../components/DashboardStats.jsx";
import EmployeePipelineMatrix from "../components/EmployeePipelineMatrix.jsx";
import PersonalPipelineRadar from "../components/PersonalPipelineRadar.jsx";
import EmployeeOpportunityMatrix from "../components/sor/EmployeeOpportunityMatrix.jsx";
import PersonalOpportunityOverview from "../components/sor/PersonalOpportunityOverview.jsx";
import { opportunityService } from "../services/opportunityService.js";
import FloatingMonthPicker from "../components/FloatingMonthPicker.jsx";
import SystemUpdateBanner from "../components/SystemUpdateBanner.jsx";
import PersonalizedHeroBanner from "../components/PersonalizedHeroBanner.jsx";
import GroupTasksList from "../components/GroupTasksList.jsx";
import NeedsMeToday from "../components/NeedsMeToday.jsx";
import ReelNudge from "../components/release-notes/reels/ReelNudge";
import PageShell from "../components/ui/PageShell";
import { dashboardHeading } from "../utils/dashboardHeading.js";
import { useTableRealtime } from "../hooks/useTableRealtime.js";
import { getPermissionContext } from "../utils/permissions";

export default function Dashboard() {
  const { user } = useAuth();

  useTableRealtime("tasks", { invalidateKeys: [["dashboardTasks"]] });

  const ctx = getPermissionContext(user);
  const isPrivileged = ctx.isHead || ctx.isHr || ctx.isSuperAdmin;

  // Skip the fetch entirely for employees who'll never touch opportunities
  // (no SOR access, not management) — avoids an org-wide read on every
  // dashboard load for staff who don't need it.
  const { data: opportunities = [] } = useQuery({
    queryKey: ["opportunities"],
    queryFn: () => opportunityService.getOpportunities(),
    enabled: ctx.canViewSales || isPrivileged,
  });

  // --- GLOBAL RANGE SELECTION ---
  const currentDate = new Date();
  const currentMonthYear = `${currentDate.getFullYear()}-${String(currentDate.getMonth() + 1).padStart(2, "0")}-01`;
  const [globalRange, setGlobalRange] = useState({
    mode: "MONTHLY",
    startDate: currentMonthYear,
    endDate: currentMonthYear, // Fallback, will be instantly overwritten by the TimeRangeSelector
    label: currentDate.toLocaleString("default", {
      month: "short",
      year: "numeric",
    }),
  });

  const heading = dashboardHeading(user);

  return (
    <ProtectedRoute>
      <PageShell
        banner={
          <div className="space-y-4">
            <SystemUpdateBanner />
            <PersonalizedHeroBanner />
            <ReelNudge />
          </div>
        }
        title={heading.title}
        description={heading.description}
        action={
          <FloatingMonthPicker
            inline
            selectedRange={globalRange}
            onChange={setGlobalRange}
          />
        }
      >
        {/* What waits on this person first, then one headline figure, Team, Group tasks and My tasks, 24px apart; no section scrolls inside the page. */}
        <div className="grid gap-6">
          <NeedsMeToday />
          {isPrivileged ? (
            <>
              <DashboardStats selectedRange={globalRange} />
              <EmployeePipelineMatrix selectedRange={globalRange} />
              <EmployeeOpportunityMatrix opportunities={opportunities} />
            </>
          ) : (
            <>
              <PersonalPipelineRadar selectedRange={globalRange} />
              <PersonalOpportunityOverview opportunities={opportunities} />
            </>
          )}

          <GroupTasksList selectedRange={globalRange} />
          <TasksList selectedRange={globalRange} />
        </div>
      </PageShell>
    </ProtectedRoute>
  );
}
