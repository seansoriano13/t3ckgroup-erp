// A deal going Lost or coming back moves it between lists, counts, commission
// and its own window, so refresh the opportunity-related queries (the keys
// SorModal refreshes on a save) and leave the rest of the app's cache alone.
const OPPORTUNITY_QUERY_KEYS = [
  "opportunities",
  "opportunity",
  "globalOpportunity",
  "opportunityNotes",
  "sorModalTab",
  "sorCanEdit",
  "sorRetention",
  "superAdminActivityLog",
  "commissionSorView",
  "commissionWonProjects",
  // M3: a Lost deal leaves the Commission Dashboard's totals, a reopened one comes back.
  "commissionDashboard",
  "stageChecklist",
  "quickViewChecklist",
  "stageFieldValues",
  "revertVisits",
  "blockedDeals",
  "deadlineStatuses",
  // #1985: the Lost card and the Dashboard's "Lost SORs to try again".
  "sorTryAgain",
  "navTryAgain",
];

export function invalidateOpportunityQueries(queryClient) {
  OPPORTUNITY_QUERY_KEYS.forEach((key) => queryClient.invalidateQueries({ queryKey: [key] }));
}
