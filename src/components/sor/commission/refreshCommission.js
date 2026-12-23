/** Any release's own Approval (approvalRecordKey), which a change to one of its lines clears or asks again. */
const RELEASE_APPROVAL = ["approval-engine", "commission_release"];

/** Who on the Draft is not Regular (#1902): it moves with the Draft's lines. */
const NOT_REGULAR = "commissionNotRegular";

/** The commission queries each kind of change can move: the one list, so no screen keeps its own. */
// A holder moves the figures of every Draft line and person's page too: they are worked out live.
const HOLDERS = ["commissionHolders", "commissionChanges", "commissionDashboard", "commissionSorView", "commissionRelease", "commissionPerson", "commissionReleaseCard", NOT_REGULAR];

const MOVED_BY = {
  // A Release Condition, or a line's approval (which is its Management Approval).
  conditions: ["commissionConditions", "commissionSorView", "commissionReadiness", "commissionReleases", "commissionRelease", NOT_REGULAR, RELEASE_APPROVAL],
  // A release made, approved or marked Released, or its cut-off moved. The SORs still waiting move with it.
  release: ["commissionRelease", "commissionReleases", "commissionFollowUp", "commissionReadiness", "commissionConditions", "commissionSorView", NOT_REGULAR, RELEASE_APPROVAL],
  confirmation: ["commissionReleaseCard", "commissionConfirmations"],
  // Position Holders, or one SOR's own Department Allocation.
  holders: HOLDERS,
  positions: ["commissionPositions", ...HOLDERS],
  // What each grade is worth moves every score that is not fixed.
  gradePoints: ["commissionGradePoints", "commissionKpi", "commissionKpiScores", "commissionChanges"],
  // A Negligence Case filed, answered, withdrawn or decided (#1909), and its Approval.
  negligence: ["negligenceCases", "negligenceCase", ["approval-engine", "negligence_case"]],
  departments: ["commissionDepartments", "commissionDashboard", "commissionSorView"],
};

export function refreshCommission(queryClient, change) {
  for (const key of MOVED_BY[change]) queryClient.invalidateQueries({ queryKey: [key].flat() });
}
