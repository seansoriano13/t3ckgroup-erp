import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { selectHrPending, selectManagerPending } from "../utils/approvalQueue.js";
import { taskService } from "../services/taskService";
import { headApprovalService } from "../services/headApprovalService";
import { opportunityService } from "../services/opportunityService";
import { meetingRequestService } from "../services/meetingRequestService";
import { useMeetingRealtime } from "./useMeetingRealtime";
import { ipasService } from "../services/ipasService";
import { ipasPendingKey, ipasListKey } from "../components/ipas/ipasKeys";
import { IPAS_VIEW, countIpasView } from "../utils/ipasListViews";
import { canReadIpas, getPermissionContext, userIsRequestApprover } from "../utils/permissions";
import { purchaseRequestService } from "../services/purchaseRequestService";
import { approvalQueueFor } from "../components/purchase-request/queryKeys";
import { IPAS_APPROVAL_TYPE_OF_SECTION } from "../constants/ipas";
import { isAskedOfMe, useApprovalWaiting } from "../components/approval/useApprovalEngine";

/** The engine type of each leave request type the head queue returns (#1523, #1524). */
const LEAVE_APPROVAL_TYPE_OF_REQUEST = { SIL: "sil_leave", LWOP: "lwop_leave", OFFSET: "offset_leave", OVERTIME: "overtime", UNDERTIME: "undertime" };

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
  const isSuperAdmin = !!(user?.is_super_admin || user?.isSuperAdmin);
  const isHead = !!(user?.is_head || user?.isHead);
  const isHr = !!(user?.is_hr || user?.isHr);
  const userSubDept = user?.subDepartment || user?.sub_department;

  const canSeeTaskApprovals = isSuperAdmin || isHead;
  const canSeeHr = isSuperAdmin || isHr;

  // 1. Task Approvals: the page's own default view (My team), built with the same
  // selectors, on the subset of tasks those selectors can match, so the badge equals All Pending on open.
  const { data: allTasks = [] } = useQuery({
    queryKey: ["dashboardTasks", user?.id, "approvalCandidates"],
    queryFn: () => taskService.getApprovalCandidates(),
    enabled: !!user?.id && (canSeeTaskApprovals || canSeeHr),
  });

  const taskApprovals = useMemo(() => {
    const ctx = {
      userId: user?.id,
      userDept: user?.department,
      userSubDept,
      isHead,
      isSuperAdmin,
      reportedToMeOnly: true,
    };
    const ids = new Set();
    if (canSeeTaskApprovals) for (const t of selectManagerPending(allTasks, ctx)) ids.add(t.id);
    if (canSeeHr) for (const t of selectHrPending(allTasks, user?.id)) ids.add(t.id);
    return ids.size;
  }, [allTasks, user?.id, user?.department, userSubDept, isHead, isSuperAdmin, canSeeTaskApprovals, canSeeHr]);

  // 2. Pending leave/overtime requests routed to this head, awaiting decision.
  const { data: pendingHeadApprovals = [] } = useQuery({
    queryKey: ["navHeadPendingApprovals", user?.id],
    queryFn: () => headApprovalService.getPendingForHead(user.id, { all: isSuperAdmin || isHr }),
    enabled: !!user?.id && (isSuperAdmin || isHead || isHr),
    staleTime: NAV_BADGE_STALE_MS,
  });

  // 2b. Activities waiting on HR (#748): only HR / Super Admin decide them.
  const canSeeMeetings = isSuperAdmin || isHr;
  // Live like the Calendar (#1063): another approver's decision or a new filing moves the count at once.
  useMeetingRealtime({ enabled: !!user?.id && canSeeMeetings });
  const { data: pendingMeetings = 0 } = useQuery({
    queryKey: ["meeting-requests", "nav-badge", isHr, isSuperAdmin],
    queryFn: () => meetingRequestService.countPendingForApprover({ isHr, isSuperAdmin }),
    enabled: !!user?.id && canSeeMeetings,
    staleTime: NAV_BADGE_STALE_MS,
  });
  const meetingApprovalsOld = canSeeMeetings ? pendingMeetings : 0;

  // 3. My SORs — deals this person was called into and still has an open
  // window on. Every employee can hold one, so this is not gated on a role.
  const { data: mySors = 0 } = useQuery({
    queryKey: ["navMySors", user?.id],
    queryFn: () => opportunityService.countMyOpenSors(user.id),
    enabled: !!user?.id,
    staleTime: NAV_BADGE_STALE_MS,
  });

  // 4. IPAS sections 1 and 3 waiting on this person's signature (#247). Only
  // asked for someone on an approval list.
  const isIpasApprover = !!(user?.is_ipas_approver || user?.isIpasApprover);
  const { data: pendingIpas = [] } = useQuery({
    queryKey: ipasPendingKey(user?.id),
    queryFn: () => ipasService.pendingSignoffsFor(user.id),
    enabled: !!user?.id && isIpasApprover,
    staleTime: NAV_BADGE_STALE_MS,
  });
  const ipasSignoffsOld = isIpasApprover ? pendingIpas : [];

  // 5. IPAS For payment (#1190): the Payment Forecast view's rows, counted from the same cached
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

  // 6. Purchase Requests waiting for approval (spec #1493), for the Request approver list. Same query
  // and key as the Approval Center tab, so the count equals the rows on open.
  const isRequestApprover = userIsRequestApprover(user);
  // 7. The approval engine (#1513): everything Live that waits for me, the All page's own list. Each page's
  // chip is the number that page opens on, and All's is its My team view, so a record is counted on both.
  const engine = useApprovalWaiting(user);
  const engineLive = engine.live.length > 0;
  const { data: waitingRequests = [] } = useQuery({
    queryKey: approvalQueueFor(user?.id),
    queryFn: () => purchaseRequestService.listApprovalQueue(),
    enabled: !!user?.id && isRequestApprover && !engine.isLoading && !engine.live.some((d) => d.key === "request_approval"),
    staleTime: NAV_BADGE_STALE_MS,
  });
  const waitingOf = (...keys) => engine.rows.filter((r) => keys.includes(r.type_key)).length;
  const purchaseRequestApprovals = !isRequestApprover
    ? 0
    : engine.live.some((d) => d.key === "request_approval")
      ? waitingOf("request_approval")
      : waitingRequests.length;
  // 2. (counted here, after the engine) Pending leave/overtime requests routed to this head. A leave type that is
  // Live is counted from the engine's list (#1523), and the old queue leaves it out, as the page does.
  const liveKeys = engine.live.map((d) => d.key);
  const meetingApprovals = liveKeys.includes("activity") ? waitingOf("activity") : meetingApprovalsOld;
  const leaveApprovals =
    isSuperAdmin || isHead || isHr
      ? pendingHeadApprovals.filter((r) => !liveKeys.includes(LEAVE_APPROVAL_TYPE_OF_REQUEST[r.requestType])).length +
        waitingOf(...Object.values(LEAVE_APPROVAL_TYPE_OF_REQUEST))
      : 0;

  return {
    // Task Approvals still lists from the tasks themselves, Live or not (#1521), so its count does too.
    taskApprovals,
    allApprovals: engine.rows.filter(isAskedOfMe).length,
    // Someone asked at a Live type sees All: on an approver list, or with a record waiting (a Group Task Evaluator is on no list).
    allApprovalsVisible: engineLive && (engine.rows.length > 0 || isRequestApprover || !!(user?.is_on_evaluation_list ?? user?.isOnEvaluationList)),
    purchaseRequestApprovals,
    leaveApprovals,
    meetingApprovals,
    // A section whose type is Live is counted in the engine's list instead (#1518).
    ipasSignoffs: ipasSignoffsOld.filter((p) => !liveKeys.includes(IPAS_APPROVAL_TYPE_OF_SECTION[p.section])).length,
    ipasForPayment,
    mySors,
  };
}
