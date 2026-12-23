/** Any release's own Approval (approvalRecordKey), which a change to one of its lines clears or asks again. */
const RELEASE_APPROVAL = ["approval-engine", "commission_release"];

/** The commission queries each kind of change can move: the one list, so no screen keeps its own. */
const HOLDERS = ["commissionHolders", "commissionChanges", "commissionDashboard", "commissionBreakdown"];

const MOVED_BY = {
  // A Release Condition, or a line's approval (which is its Management Approval).
  conditions: ["commissionConditions", "commissionReadiness", "commissionReleases", "commissionRelease", RELEASE_APPROVAL],
  // A release approved or marked Released.
  release: ["commissionRelease", "commissionReleases", "commissionFollowUp", RELEASE_APPROVAL],
  confirmation: ["commissionReleaseCard", "commissionConfirmations"],
  // Position Holders, or one SOR's own Department Allocation.
  holders: HOLDERS,
  positions: ["commissionPositions", ...HOLDERS],
  departments: ["commissionDepartments", "commissionDashboard", "commissionBreakdown"],
};

export function refreshCommission(queryClient, change) {
  for (const key of MOVED_BY[change]) queryClient.invalidateQueries({ queryKey: [key].flat() });
}
