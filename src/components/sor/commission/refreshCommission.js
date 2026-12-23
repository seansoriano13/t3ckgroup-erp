/** The commission queries each kind of change can move: the one list, so no screen keeps its own. */
const HOLDERS = ["commissionHolders", "commissionChanges", "commissionDashboard", "commissionBreakdown"];

const MOVED_BY = {
  // A Release Condition, or a line's approval (which is its Management Approval).
  conditions: ["commissionConditions", "commissionReadiness", "commissionReleases", "commissionRelease"],
  // A release made, approved or marked Released, or its cut-off moved. The SORs still waiting move with it.
  release: ["commissionRelease", "commissionReleases", "commissionFollowUp", "commissionReadiness", "commissionConditions"],
  confirmation: ["commissionReleaseCard", "commissionConfirmations"],
  // Position Holders, or one SOR's own Department Allocation.
  holders: HOLDERS,
  positions: ["commissionPositions", ...HOLDERS],
  departments: ["commissionDepartments", "commissionDashboard", "commissionBreakdown"],
};

export function refreshCommission(queryClient, change) {
  for (const key of MOVED_BY[change]) queryClient.invalidateQueries({ queryKey: [key] });
}
