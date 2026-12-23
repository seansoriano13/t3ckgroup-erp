/** Any release's own Approval (approvalRecordKey), which a change to one of its lines clears or asks again. */
const RELEASE_APPROVAL = ["approval-engine", "commission_release"];

/** Who on the Draft is not Regular (#1902): it moves with the Draft's lines. */
const NOT_REGULAR = "commissionNotRegular";

/** The won projects (#1905): each row is a summary of its SOR's Commission view, so it moves whenever that does. */
const WON_PROJECTS = "commissionWonProjects";

/** The commission queries each kind of change can move: the one list, so no screen keeps its own. */
// A holder moves the figures of every Draft line and person's page too: they are worked out live.
const HOLDERS = ["commissionHolders", "commissionChanges", "commissionDashboard", "commissionSorView", WON_PROJECTS, "commissionRelease", "commissionPerson", "commissionReleaseCard", NOT_REGULAR];

/** Everything that shows a cut (#1908): a Draft's cuts are live, and a change can clear a Final Approver's yes. */
const CUTS = ["commissionRelease", "commissionSorView", WON_PROJECTS, "commissionPerson", RELEASE_APPROVAL];

const MOVED_BY = {
  // A Release Condition, or a line's approval (which is its Management Approval).
  conditions: ["commissionConditions", "commissionSorView", WON_PROJECTS, "commissionReadiness", "commissionReleases", "commissionRelease", NOT_REGULAR, RELEASE_APPROVAL],
  // A release made, approved or marked Released, or its cut-off moved. The SORs still waiting move with it.
  release: ["commissionRelease", "commissionReleases", "commissionFollowUp", "commissionReadiness", "commissionConditions", "commissionSorView", WON_PROJECTS, NOT_REGULAR, RELEASE_APPROVAL],
  confirmation: ["commissionReleaseCard", "commissionConfirmations"],
  // Position Holders, or one SOR's own Department Allocation.
  holders: HOLDERS,
  positions: ["commissionPositions", ...HOLDERS],
  // What each grade is worth moves every score that is not fixed.
  gradePoints: ["commissionGradePoints", "commissionKpi", "commissionKpiScores", "commissionChanges"],
  // A Negligence Case filed, answered, withdrawn or decided (#1909), and its Approval. It holds up a release, and a decided one is a cut (#1910).
  negligence: ["negligenceCases", "negligenceCase", ["approval-engine", "negligence_case"], ...CUTS],
  negligenceRates: ["commissionNegligenceRates", "negligenceCase", "commissionChanges", ...CUTS],
  // A score questioned, answered, typed or changed (#1907).
  kpiScore: ["commissionKpi", "commissionKpiScores", ...CUTS],
  // The KPI table, or the day cuts start (#1908).
  kpiTable: ["commissionKpiBands", "commissionCutStart", "commissionSalesTarget", "commissionKpi", "commissionKpiScores", "commissionChanges", ...CUTS],
  // The sales target of a year, or its deduction table (#1911).
  salesTarget: ["commissionSalesTarget", "commissionSalesTargetBands", "commissionChanges", ...CUTS],
  departments: ["commissionDepartments", "commissionDashboard", "commissionSorView", WON_PROJECTS],
};

export function refreshCommission(queryClient, change) {
  for (const key of MOVED_BY[change]) queryClient.invalidateQueries({ queryKey: [key].flat() });
}
