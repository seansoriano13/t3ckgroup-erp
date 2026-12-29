import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { opportunityService } from "../services/opportunityService";
import { ipasService } from "../services/ipasService";
import { ipasListKey } from "../components/ipas/ipasKeys";
import { IPAS_VIEW, countIpasView } from "../utils/ipasListViews";
import { canReadIpas, getPermissionContext, userIsRequestApprover } from "../utils/permissions";
import { selectTasksWaitingOn } from "../utils/approvalQueue.js";
import { taskService } from "../services/taskService";
import { IPAS_APPROVAL_TYPE_OF_SECTION } from "../constants/ipas";
import { isAskedOfMe, useApprovalWaiting } from "../components/approval/useApprovalEngine";
import { LEAVE_APPROVAL_TYPE_KEYS } from "../services/leaveApprovalEngine";
import { TIME_OFF_ROW_APPROVAL_TYPE_KEYS } from "../services/timeOffRowApprovalEngine";

/**
 * How long a badge count is trusted before a tab return reads it again. The
 * counts were re-read on every tab return after 30 s (the Activities one every
 * time), a burst of about fifteen requests that helped run prod out of memory
 * on 2026-12-09. Acting on an item still refreshes its count at once (the
 * pages invalidate these keys), and Activities stay live through realtime; only
 * a change someone else makes can take up to five minutes to show.
 */
export const NAV_BADGE_STALE_MS = 5 * 60 * 1000;

/**
 * Custom hook that fetches live pending badge counts for navigation links.
 */
export function useNavBadges(user) {
  const { isSuperAdmin, isHr, isHead } = getPermissionContext(user);
  const canSeeTaskApprovals = isSuperAdmin || isHead;
  const canSeeHr = isSuperAdmin || isHr;

  // Task Approvals lists from the tasks themselves (#1521), so its count does too: the page's own default
  // view (My team), built with the same selectors, so the badge equals All Pending on open.
  const { data: allTasks = [], isSuccess: tasksRead } = useQuery({
    queryKey: ["dashboardTasks", user?.id, "approvalCandidates"],
    queryFn: () => taskService.getApprovalCandidates(),
    enabled: !!user?.id && (canSeeTaskApprovals || canSeeHr),
  });
  const taskApprovals = useMemo(
    () => selectTasksWaitingOn(allTasks, user).length,
    [allTasks, user],
  );

  // My SORs — deals this person was called into and still has an open
  // window on. Every employee can hold one, so this is not gated on a role.
  const { data: mySors = 0, isSuccess: sorsRead } = useQuery({
    queryKey: ["navMySors", user?.id],
    queryFn: () => opportunityService.countMyOpenSors(user.id),
    enabled: !!user?.id,
    staleTime: NAV_BADGE_STALE_MS,
  });

  // Lost SORs to try again (#1985): the database says which are due for this person.
  const { data: tryAgainDue = [], isSuccess: tryAgainRead } = useQuery({
    queryKey: ["navTryAgain", user?.id],
    queryFn: () => opportunityService.getTryAgainDue(),
    enabled: !!user?.id,
    staleTime: NAV_BADGE_STALE_MS,
  });

  // IPAS For payment (#1190): the Payment Forecast view's rows, counted from the same cached
  // list and the same view rule, so the number equals the rows on open.
  // Only Payers see the count (#1223); every other reader still opens the view from the list page.
  const ipasCtx = getPermissionContext(user);
  const mayReadIpas = canReadIpas(ipasCtx) && ipasCtx.isIpasPayer;
  const { data: ipasList = [], isSuccess: ipasRead } = useQuery({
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

  // The approval engine (#1513, #1529): everything waiting for me, the All page's own list. Each page's chip is
  // the number that page opens on, and All's is its My team view, so a record is counted on both (#1654).
  const isRequestApprover = userIsRequestApprover(user);
  const engine = useApprovalWaiting(user);
  const waitingOf = (...keys) => engine.rows.filter((r) => keys.includes(r.type_key)).length;

  // Every count above reads zero until its list arrives. True once each list this person reads has.
  const isCounted =
    !user?.id ||
    (sorsRead &&
      tryAgainRead &&
      (tasksRead || !(canSeeTaskApprovals || canSeeHr)) &&
      (ipasRead || !mayReadIpas) &&
      (engine.query.isSuccess || engine.mine.length === 0));

  return {
    isCounted,
    taskApprovals,
    allApprovals: engine.rows.filter(isAskedOfMe).length,
    // Someone who can be asked sees All: on an approver list, or with a record waiting (a Group Task Evaluator is on no list).
    allApprovalsVisible: engine.mine.length > 0 && (engine.rows.length > 0 || isRequestApprover || !!(user?.is_on_evaluation_list ?? user?.isOnEvaluationList)),
    purchaseRequestApprovals: isRequestApprover ? waitingOf("request_approval") : 0,
    leaveApprovals: waitingOf(...LEAVE_APPROVAL_TYPE_KEYS, ...TIME_OFF_ROW_APPROVAL_TYPE_KEYS),
    meetingApprovals: waitingOf("activity"),
    ipasSignoffs: waitingOf(...Object.values(IPAS_APPROVAL_TYPE_OF_SECTION)),
    ipasForPayment,
    mySors,
    sorsToTryAgain: tryAgainDue.length,
  };
}
