/** The address of one client's page. */
export const clientHref = (companyId) => (companyId ? `/clients/${companyId}` : null);

const DAY_MS = 86_400_000;
const days = (n) => `${n} ${n === 1 ? "day" : "days"}`;

/**
 * How a delivery compares with its deadline: "3 days late", "2 days early", "On the deadline". Both are bare
 * dates. Empty when either is missing.
 */
export function deliveryTiming(deadline, deliveredOn) {
  if (!deadline || !deliveredOn) return "";
  const diff = Math.round((Date.parse(deliveredOn) - Date.parse(deadline)) / DAY_MS);
  if (diff === 0) return "On the deadline";
  return diff > 0 ? `${days(diff)} late` : `${days(-diff)} early`;
}
