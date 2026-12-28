/**
 * What each sidebar count means, said as the thing to do. A count with no line
 * here is not shown on the Dashboard's card (it stays a sidebar number only).
 */
const WHAT_WAITS = {
  taskApprovals: "Tasks to grade or verify",
  leaveApprovals: "Time off and overtime to approve",
  meetingApprovals: "Activities to approve",
  ipasSignoffs: "IPAS to sign",
  purchaseRequestApprovals: "Purchase Requests to approve",
  ipasForPayment: "IPAS waiting for payment",
  mySors: "SORs waiting on you",
  memos: "Memos to sign",
  allApprovals: "Approvals waiting on you",
};

/** Counts with no sidebar link of their own: listed after the sidebar's, each with its own page. */
const OWN_PAGES = {
  sorsToTryAgain: { group: "sales", label: "Lost SORs to try again", href: "/sors?tryAgain=due" },
};

/**
 * The sidebar's counts as one list of what waits on this person, in sidebar
 * order. Built from the sidebar's own entries and permission rules, so the
 * card never shows a count the sidebar hides, and each item opens the page the
 * sidebar badge opens. "All" approvals adds up the approval pages, so it is
 * shown only when no single approval page has a count (it then holds what has
 * no page of its own, such as a Group Task evaluation).
 */
export function selectNeedsMe(groups, badges) {
  const items = [];
  for (const group of groups) {
    for (const link of group.links) {
      const count = (link.badgeKey && badges?.[link.badgeKey]) || 0;
      if (!count || !WHAT_WAITS[link.badgeKey]) continue;
      items.push({
        key: link.key || link.link,
        badgeKey: link.badgeKey,
        group: group.key,
        label: WHAT_WAITS[link.badgeKey],
        count,
        href: link.badgeLink || link.link,
      });
    }
  }
  for (const [badgeKey, page] of Object.entries(OWN_PAGES)) {
    const count = badges?.[badgeKey] || 0;
    if (count) items.push({ key: badgeKey, badgeKey, count, ...page });
  }
  const hasApprovalPage = items.some((i) => i.group === "approvals" && i.badgeKey !== "allApprovals");
  return hasApprovalPage ? items.filter((i) => i.badgeKey !== "allApprovals") : items;
}
