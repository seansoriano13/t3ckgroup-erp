import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { opportunityService } from "../services/opportunityService";
import { ipasService } from "../services/ipasService";
import { ipasListKey } from "../components/ipas/ipasKeys";
import { IPAS_VIEW, countIpasView } from "../utils/ipasListViews";
import { canReadIpas, getPermissionContext, userIsRequestApprover } from "../utils/permissions";
import { useApprovalWaiting } from "../components/approval/useApprovalEngine";

/**
 * How long a badge count is trusted before a tab return reads it again. The
 * counts were re-read on every tab return after 30 s (the Activities one every
 * time), a burst of about fifteen requests that helped run prod out of memory
 * on 2026-12-09. Acting on an item still refreshes its count at once (the
 * pages invalidate these keys); only a change someone else makes can take up
 * to five minutes to show.
 */
export const NAV_BADGE_STALE_MS = 5 * 60 * 1000;

/**
 * Custom hook that fetches live pending badge counts for navigation links.
 */
export function useNavBadges(user) {
  // 1. My SORs — deals this person was called into and still has an open
  // window on. Every employee can hold one, so this is not gated on a role.
  const { data: mySors = 0 } = useQuery({
    queryKey: ["navMySors", user?.id],
    queryFn: () => opportunityService.countMyOpenSors(user.id),
    enabled: !!user?.id,
    staleTime: NAV_BADGE_STALE_MS,
  });

  // 2. IPAS For payment (#1190): the Payment Forecast view's rows, counted from the same cached
  // list and the same view rule, so the number equals the rows on open.
  // Only Payers see the count (#1223); every other reader still opens the view from the list page.
  const ipasCtx = getPermissionContext(user);
  const mayReadIpas = canReadIpas(ipasCtx) && ipasCtx.isIpasPayer;
  const { data: ipasList = [] } = useQuery({
    queryKey: ipasListKey,
    queryFn: () => ipasService.list(),
    enabled: !!user?.id && mayReadIpas,
    staleTime: NAV_BADGE_STALE_MS,
  });
  const ipasForPayment = useMemo(
    () =>
      mayReadIpas ? countIpasView(ipasList, IPAS_VIEW.PAYMENT_FORECAST, user?.id) : 0,
    [ipasList, mayReadIpas, user?.id],
  );

  // 3. The approval engine (#1513, #1529): everything that waits for me, the All page's own list, so the
  // count equals the rows. Each type's own page is that list narrowed, so it carries no count of its own.
  const engine = useApprovalWaiting(user);
  const isRequestApprover = userIsRequestApprover(user);

  return {
    allApprovals: engine.rows.length,
    // Someone who can be asked sees All: on an approver list, or with a record waiting (a Group Task Evaluator is on no list).
    allApprovalsVisible: engine.mine.length > 0 && (engine.rows.length > 0 || isRequestApprover || !!(user?.is_on_evaluation_list ?? user?.isOnEvaluationList)),
    ipasForPayment,
    mySors,
  };
}
