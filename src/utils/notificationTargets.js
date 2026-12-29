/**
 * notificationTargets.js
 * One entry per notification type: which module it belongs to, which icon it
 * shows, and where a click on it lands. `handleNotificationRoute` (in
 * notificationRouter.js) is a thin runner over this map.
 *
 * To add a notification type, add ONE entry under its module below. A guard test
 * (notificationTargets.sync.test.js) fails when a type the app writes has no entry.
 *
 * Entry shape:
 *   module  "tasks" | "sors" | "purchasing" | "hr" | "meetings" | "chat" | "other"
 *   icon    a lucide-react icon name (plain data; the bell and the popup draw it through NotificationTypeIcon)
 *   target  one of:
 *             - a function ({ notif, user, navigate }) that opens the record
 *             - LEGACY: an old type from a replaced feature; the click says so in one line
 *
 * Entries are grouped by module and kept one per type on purpose, so tickets that
 * fill different entries touch different lines.
 */
import { reelPath } from "@/components/release-notes/reels/reelPath";
import { getPermissionContext } from "./permissions";
import { openRecordWindow } from "./recordLink";
import { TRANSMITTAL_CHAT_QUERY } from "./transmittals";
import { repairPath } from "@/constants/repairs";
import { deliveryPath } from "@/constants/deliveries";

export const MODULES = ["tasks", "sors", "purchasing", "hr", "meetings", "chat", "other"];

/** Old type from a replaced feature. The click shows LEGACY_MESSAGE. */
export const LEGACY = "legacy";
/**
 * TODO: transition shim, drop after one release.
 *
 * The COMMITTEE_* notification types were renamed to GROUP_* and existing rows
 * backfilled by 0014_group_task_rename.sql. This app is an SPA, so a client
 * running the pre-rename bundle can still write a COMMITTEE_* row after the
 * backfill has run. Those rows must keep their GROUP_* twin's click, look and
 * tab, so the router and the bell's meta both read this map while only GROUP_*
 * is ever written. Once no COMMITTEE_* rows remain, delete it.
 */
export const LEGACY_TYPE_ALIASES = {
  COMMITTEE_TASK_COMMENT: "GROUP_TASK_COMMENT",
  COMMITTEE_ASSIGNED: "GROUP_ASSIGNED",
  COMMITTEE_TASK_READY_FOR_HR: "GROUP_TASK_READY_FOR_HR",
  COMMITTEE_MEMBER_DONE: "GROUP_MEMBER_DONE",
};
export const LEGACY_MESSAGE = "This notification is from an older version of the portal.";
export const NO_REFERENCE_MESSAGE = "This notification has nothing to open";


// ---- targets shared by several types ----

/** Types that land in an approver's queue (head grade, HR verification). */
const APPROVAL_QUEUE_TYPES = new Set([
  "NEW_TASK_SUBMITTED",
  "TASK_AWAITING_APPROVAL",
  "TASK_SUBMITTED",
  "TASK_APPROVED_BY_HEAD",
]);

/**
 * #1018: an approver's queue item opens as `/approvals/tasks?record=<id>`; any other
 * task opens as `?open=task:<id>` over the page the reader is on (GlobalDetailManager
 * writes the address from this event). Both addresses survive a refresh.
 */
const taskTarget = ({ notif, user, navigate }) => {
  const { isHr, isHead, isSuperAdmin } = getPermissionContext(user);
  if ((isHead || isSuperAdmin || isHr) && APPROVAL_QUEUE_TYPES.has(notif.type)) {
    navigate(`/approvals/tasks?record=${encodeURIComponent(notif.reference_id)}`);
  } else {
    openRecordWindow({ id: notif.reference_id, type: "TASK" });
  }
};

/** A chat notification opens Conversations over the page the reader is on: `?chat=<kind>:<id>`. */
const chatLink = (kind, id, navigate) => {
  const search = new URLSearchParams(window.location.search);
  search.set("chat", `${kind}:${id}`);
  navigate({ search: `?${search.toString().replace(/%3A/gi, ":")}` });
};
/** A mention happens inside a Chat thread, not the detail view. */
const taskMentionTarget = ({ notif, navigate }) => chatLink("task", notif.reference_id, navigate);
const groupChatTarget = ({ notif, navigate }) => chatLink("group-task", notif.reference_id, navigate);
/** #1957: an Employee Group's team chat. reference_id is the group. */
const teamChatTarget = ({ notif, navigate }) => chatLink("team", notif.reference_id, navigate);
// One step, so unsaved work is asked about and Back returns to where the reader was.
const groupTaskTarget = ({ notif, navigate }) =>
  navigate(`/group-tasks?open=group-task:${encodeURIComponent(notif.reference_id)}`);

/** Opens through the global window, which branches on access level (works outside the deal team). */
const sorTarget = ({ notif }) => openRecordWindow({ id: notif.reference_id, type: "OPPORTUNITY" });
/** #941: a Bid Decision opens the SOR on its PMS tab. */
const sorPmsTarget = ({ notif }) => openRecordWindow({ id: notif.reference_id, type: "OPPORTUNITY", view: "pms" });
/** #1986: reference_id is the SOR. */
const retentionTarget = ({ notif, navigate }) =>
  navigate(`/finance/retention?record=${encodeURIComponent(notif.reference_id)}`);
/** #706: reference_id is the SOR. Opens the Technical sheet. */
const technicalSheetTarget = ({ notif, navigate }) =>
  navigate(`/technical/${encodeURIComponent(notif.reference_id)}`);

/**
 * #309: a modal over the current page, no navigation. #1019: the window's
 * address is `?open=pr:<id>[&view=chat|items]`, written by GlobalDetailManager
 * from this event.
 */
const purchaseRequestTarget =
  (extra = {}) =>
  ({ notif }) =>
    openRecordWindow({ id: notif.reference_id, type: "PURCHASE_REQUEST", focusChat: false, ...extra });
/**
 * Spec #1493: "a request needs your approval" opens it in the Approval Center, like a leave waiting
 * on its head. The tab opens the request window instead once it is no longer waiting.
 */
const purchaseRequestApprovalTarget = ({ notif, navigate }) =>
  navigate(`/approvals/purchase-requests?record=${encodeURIComponent(notif.reference_id)}`);
/** #1514: an S0 Evaluation waiting for approval opens in the Approval Center; once answered, on its sheet. */
const evaluationApprovalTarget = ({ notif, navigate }) =>
  navigate(`/approvals/all?record=${encodeURIComponent(notif.reference_id)}`);
const evaluationSheetTarget = ({ notif, navigate }) => navigate(`/costing-matrix/${encodeURIComponent(notif.reference_id)}`);
const ipasTarget = ({ notif, navigate }) => navigate(`/purchasing/ipas/${encodeURIComponent(notif.reference_id)}`);
/** An IPAS chat message or mention opens the IPAS at its chat. */
const ipasChatTarget = ({ notif, navigate }) =>
  navigate(`/purchasing/ipas/${encodeURIComponent(notif.reference_id)}?view=chat`);

const accreditationTarget = ({ notif, navigate }) =>
  navigate(`/purchasing/accreditations/${encodeURIComponent(notif.reference_id)}`);

/** #2011: a hand-over opens the repair item. */
const repairTarget = ({ notif, navigate }) => navigate(repairPath(notif.reference_id));

/** #2012: "something is missing" opens the SOR's delivery check. */
const deliveryCheckTarget = ({ notif, navigate }) => navigate(deliveryPath(notif.reference_id));

const transmittalTarget = ({ notif, navigate }) =>
  navigate(`/purchasing/transmittals/${encodeURIComponent(notif.reference_id)}`);
/** #1566: a Transmittal chat message or mention opens the slip with the chat box focused. */
const transmittalChatTarget = ({ notif, navigate }) =>
  navigate(`/purchasing/transmittals/${encodeURIComponent(notif.reference_id)}?${TRANSMITTAL_CHAT_QUERY}`);
/** #1539: Packing Lists are retired; an old notification opens the page that says so, with a way to Transmittals. */
const packingListTarget = ({ notif, navigate }) =>
  navigate(`/purchasing/packing-lists/${encodeURIComponent(notif.reference_id)}`);
/**
 * #1015: a leave, offset, overtime or undertime request waiting on the reader's
 * decision opens in the Approval Center. reference_id is a row id in some
 * notifications and a leave group id in others; the page finds the queue item
 * from either, and sends HR on to /hr/offsets when it is no longer queued.
 */
const leaveApprovalTarget = ({ notif, navigate }) =>
  navigate(`/approvals/leaves?record=${encodeURIComponent(notif.reference_id)}`);
/** #1015: an answer to the person who filed opens that request in My Requests. */
const myRequestTarget = ({ notif, navigate }) =>
  navigate(`/offsets?record=${encodeURIComponent(notif.reference_id)}`);

const facilityAreaTarget = ({ notif, navigate }) =>
  navigate(`/facilities?area=${encodeURIComponent(notif.reference_id)}`);

const bugReportTarget = ({ notif, navigate }) =>
  navigate(`/bug-reports?record=${encodeURIComponent(notif.reference_id)}`);

/** A release reel or a help tutorial, and the comment when the reference carries one (`<reel>~<comment id>`). */
const reelTarget = ({ notif, navigate }) => {
  const [reel, comment] = String(notif.reference_id).split("~");
  navigate(reelPath(reel, comment), { state: { reelFrom: { source: "notification", key: notif.id } } });
};

const memoTarget = ({ notif, navigate }) => navigate(`/memos?record=${encodeURIComponent(notif.reference_id)}`);

/** A new Activity goes to the approver, whose page reads `?record=`. */
const meetingApprovalTarget = ({ notif, navigate }) =>
  navigate(`/approvals/meetings?record=${encodeURIComponent(notif.reference_id)}`);
/** Everyone else sees the meeting on the Calendar, whose address names the open entry. */
const calendarMeetingTarget = ({ notif, navigate }) =>
  navigate(`/calendar?entry=meeting:${encodeURIComponent(notif.reference_id)}`);

/** #1616: a release line waiting for approval opens in the Approval Center; an answer, on its release. */
const commissionLineApprovalTarget = ({ notif, navigate }) =>
  navigate(`/approvals/all?record=${encodeURIComponent(`commission_line~${notif.reference_id}`)}`);
const commissionLineTarget = ({ notif, navigate }) =>
  navigate(`/sors/commission?tab=releases&line=${encodeURIComponent(notif.reference_id)}`);
/** #1617: the person's own card on a Released release, and (to Finance, HR and the Final Approvers) the release itself. */
const commissionCardTarget = ({ notif, navigate }) =>
  navigate(`/sors/commission/mine?release=${encodeURIComponent(notif.reference_id)}`);
const commissionReleaseTarget = ({ notif, navigate }) =>
  navigate(`/sors/commission?tab=releases&release=${encodeURIComponent(notif.reference_id)}`);
const negligenceCaseTarget = ({ notif, navigate }) =>
  navigate(`/sors/commission/cases/${encodeURIComponent(notif.reference_id)}`);

/** #1907: a person's own KPI Score (reference: the cycle's first day), and the Scores list, on one person when it names one (`cycle~person`). */
const kpiScoreTarget = ({ notif, navigate }) =>
  navigate(`/sors/commission/mine?cycle=${encodeURIComponent(notif.reference_id)}`);
const kpiScoresTarget = ({ notif, navigate }) => {
  const [cycle, person] = notif.reference_id.split("~");
  navigate(`/sors/commission?${new URLSearchParams({ tab: "scores", cycle, ...(person && { person }) })}`);
};

export const NOTIFICATION_TARGETS = {
  // ---- tasks ----
  // #1521: tasks in the approval engine.
  TASK_APPROVAL_NEEDED: { module: "tasks", icon: "Clock", target: taskTarget },
  TASK_APPROVAL_ANSWERED: { module: "tasks", icon: "CheckCircle2", target: taskTarget },
  // #1522: Group Tasks in the approval engine.
  GROUP_TASK_APPROVAL_NEEDED: { module: "tasks", icon: "Clock", target: groupTaskTarget },
  GROUP_TASK_APPROVAL_ANSWERED: { module: "tasks", icon: "CheckCircle2", target: groupTaskTarget },
  NEW_TASK_SUBMITTED: { module: "tasks", icon: "FileText", target: taskTarget },
  TASK_COMMENT: { module: "tasks", icon: "MessageCircle", target: taskTarget },
  TASK_AWAITING_APPROVAL: { module: "tasks", icon: "Clock", target: taskTarget },
  TASK_COMPLETED: { module: "tasks", icon: "CheckCircle2", target: taskTarget },
  TASK_GRADED: { module: "tasks", icon: "CheckCircle2", target: taskTarget },
  TASK_VERIFIED: { module: "tasks", icon: "CheckCircle2", target: taskTarget },
  TASK_ASSIGNED: { module: "tasks", icon: "FileText", target: taskTarget },
  TASK_REJECTED: { module: "tasks", icon: "XCircle", target: taskTarget },
  TASK_APPROVED_BY_HEAD: { module: "tasks", icon: "CheckCircle2", target: taskTarget },
  TASK_REACTION: { module: "tasks", icon: "MessageCircle", target: taskTarget },
  TASK_MENTION: { module: "tasks", icon: "MessageCircle", target: taskMentionTarget },
  TASK_APPROVED: { module: "tasks", icon: "CheckCircle2", target: taskTarget },
  TASK_SUBMITTED: { module: "tasks", icon: "FileText", target: taskTarget },
  PROCUREMENT_TASK_DEAL_LOST: { module: "tasks", icon: "FileText", target: taskTarget },
  TASK_CONVERTED: { module: "tasks", icon: "FileText", target: taskTarget },
  STAGE_ACTION_TASK_CREATED: { module: "tasks", icon: "FileText", target: taskTarget },
  GROUP_ASSIGNED: { module: "tasks", icon: "Target", target: groupTaskTarget },
  GROUP_TASK_COMMENT: { module: "tasks", icon: "MessageCircle", target: groupChatTarget },
  GROUP_TASK_REACTION: { module: "tasks", icon: "MessageCircle", target: groupChatTarget },
  GROUP_TASK_MENTION: { module: "tasks", icon: "MessageCircle", target: groupChatTarget },
  GROUP_TASK_READY_FOR_HR: { module: "tasks", icon: "Target", target: groupTaskTarget },
  GROUP_TASK_AWAITING_EVALUATION: { module: "tasks", icon: "Clock", target: groupTaskTarget },
  GROUP_TASK_EVALUATION_REMINDER: { module: "tasks", icon: "Clock", target: groupTaskTarget },
  GROUP_TASK_REOPENED: { module: "tasks", icon: "Target", target: groupTaskTarget },
  GROUP_MEMBER_DONE: { module: "tasks", icon: "CheckCircle2", target: groupTaskTarget },

  // ---- sors ----
  // #1616: Commission Release lines in the approval engine.
  COMMISSION_LINE_APPROVAL_NEEDED: { module: "sors", icon: "Briefcase", target: commissionLineApprovalTarget },
  COMMISSION_LINE_APPROVAL_ANSWERED: { module: "sors", icon: "Briefcase", target: commissionLineTarget },
  // #1901: a whole Commission Release, asked of its Final Approvers; its approval, told to Finance.
  COMMISSION_RELEASE_APPROVAL_NEEDED: { module: "sors", icon: "Briefcase", target: commissionReleaseTarget },
  COMMISSION_RELEASE_APPROVAL_ANSWERED: { module: "sors", icon: "Briefcase", target: commissionReleaseTarget },
  // #1617: releasing and Received Confirmations.
  COMMISSION_RELEASED: { module: "sors", icon: "Briefcase", target: commissionCardTarget },
  COMMISSION_NOT_RECEIVED: { module: "sors", icon: "Briefcase", target: commissionReleaseTarget },
  // #1909: a Negligence Case, told only to the people named, who filed it and who decides.
  NEGLIGENCE_CASE_FILED: { module: "sors", icon: "Briefcase", target: negligenceCaseTarget },
  NEGLIGENCE_CASE_REMINDER: { module: "sors", icon: "Clock", target: negligenceCaseTarget },
  NEGLIGENCE_CASE_NEEDED: { module: "sors", icon: "Briefcase", target: negligenceCaseTarget },
  NEGLIGENCE_CASE_DECIDED: { module: "sors", icon: "Briefcase", target: negligenceCaseTarget },
  NEGLIGENCE_CASE_WITHDRAWN: { module: "sors", icon: "Briefcase", target: negligenceCaseTarget },
  COMMISSION_DISPUTE_ANSWERED: { module: "sors", icon: "Briefcase", target: commissionCardTarget },
  // #1907: KPI Scores: told, and decided, to the person; to type, and a question, to the Final Approver who decides.
  KPI_SCORE_READY: { module: "sors", icon: "Target", target: kpiScoreTarget },
  KPI_SCORE_DECIDED: { module: "sors", icon: "Target", target: kpiScoreTarget },
  KPI_SCORES_TO_TYPE: { module: "sors", icon: "Target", target: kpiScoresTarget },
  KPI_SCORE_QUESTION: { module: "sors", icon: "Target", target: kpiScoresTarget },
  // #1908: the other Final Approver agrees on what a score in the lowest row pays.
  KPI_SCORE_KEEP_PROPOSED: { module: "sors", icon: "Target", target: kpiScoresTarget },
  // #1986: opens the SOR's line on the Retention money page, not the SOR: the person named may not see the SOR.
  RETENTION_COLLECT_REMINDER: { module: "sors", icon: "Clock", target: retentionTarget },
  OPPORTUNITY_STAGE_REVERTED: { module: "sors", icon: "TrendingUp", target: sorTarget },
  OPPORTUNITY_ACTION_DECISION_DUE: { module: "sors", icon: "Briefcase", target: sorTarget },
  OPPORTUNITY_COSTING_INCHARGE_NEEDED: { module: "sors", icon: "Briefcase", target: sorTarget },
  OPPORTUNITY_FOLLOW_UP_DUE: { module: "sors", icon: "Clock", target: sorTarget },
  OPPORTUNITY_STAGE_CHANGED: { module: "sors", icon: "TrendingUp", target: sorTarget },
  OPPORTUNITY_PROCUREMENT_REQUESTED: { module: "sors", icon: "Briefcase", target: sorTarget },
  OPPORTUNITY_PROCUREMENT_RESOLVED: { module: "sors", icon: "Briefcase", target: sorTarget },
  OPPORTUNITY_MENTION: { module: "sors", icon: "MessageCircle", target: sorTarget },
  SOR_AWARDED: { module: "sors", icon: "Trophy", target: sorTarget },
  // #1401: a Stage the Sales Flow says to tell people about. reference_id is the SOR.
  SOR_STAGE_REACHED: { module: "sors", icon: "TrendingUp", target: sorTarget },
  SOR_BID_DECISION: { module: "sors", icon: "Briefcase", target: sorPmsTarget },
  SOR_STAGE_PARTICIPANT_ADDED: { module: "sors", icon: "Briefcase", target: sorTarget },
  EVALUATION_APPROVAL_NEEDED: { module: "sors", icon: "Briefcase", target: evaluationApprovalTarget },
  EVALUATION_APPROVAL_ANSWERED: { module: "sors", icon: "Briefcase", target: evaluationSheetTarget },
  // #1516: the Bid Decision in the approval engine. The bell opens the Approval Center; the sheet is where it is decided.
  BID_DECISION_APPROVAL_NEEDED: { module: "sors", icon: "Briefcase", target: evaluationApprovalTarget },
  BID_DECISION_APPROVAL_ANSWERED: { module: "sors", icon: "Briefcase", target: evaluationSheetTarget },
  COSTING_EVALUATION_ASSIGNED: { module: "sors", icon: "Briefcase", target: technicalSheetTarget },
  // #1582: named the Compliance Officer of an S0 Evaluation. reference_id is the SOR; opens the S0 Evaluation sheet.
  COSTING_COMPLIANCE_OFFICER_NAMED: { module: "sors", icon: "Briefcase", target: technicalSheetTarget },
  // #1589: a product needs Compliance Requirements kinds (to the Purchasing Incharge), and the supplier does not have them (to the Deal Owner). reference_id is the SOR; opens the S0 Evaluation sheet.
  COSTING_COMPLIANCE_REQUIRED: { module: "sors", icon: "Briefcase", target: technicalSheetTarget },
  COSTING_SUPPLIER_LACKS_CERT: { module: "sors", icon: "Briefcase", target: technicalSheetTarget },

  // ---- purchasing ----
  // #1549: a supplier submitted, or re-sent, its accreditation papers.
  ACCREDITATION_SUBMITTED: { module: "purchasing", icon: "FileText", target: accreditationTarget },
  // #1550: the approvers are asked in the record; the reviewers hear the answer.
  ACCREDITATION_APPROVAL_NEEDED: { module: "purchasing", icon: "FileText", target: accreditationTarget },
  ACCREDITATION_APPROVAL_ANSWERED: { module: "purchasing", icon: "CheckCircle2", target: accreditationTarget },
  PURCHASE_REQUEST_OPENED: { module: "purchasing", icon: "FileText", target: purchaseRequestTarget() },
  PURCHASE_REQUEST_MESSAGE: {
    module: "purchasing",
    icon: "MessageCircle",
    target: purchaseRequestTarget({ focusChat: false, tab: "chat" }),
  },
  PURCHASE_REQUEST_MENTION: {
    module: "purchasing",
    icon: "MessageCircle",
    target: purchaseRequestTarget({ focusChat: true, tab: "chat" }),
  },
  PURCHASE_REQUEST_ITEM_STATUS: {
    module: "purchasing",
    icon: "FileText",
    target: purchaseRequestTarget({ focusChat: false, tab: "items" }),
  },
  PURCHASE_REQUEST_BUYER_SET: { module: "purchasing", icon: "FileText", target: purchaseRequestTarget({ focusChat: false }) },
  PURCHASE_REQUEST_ORDERED_EARLY: {
    module: "purchasing",
    icon: "FileText",
    target: purchaseRequestTarget({ focusChat: false }),
  },
  // #1518: IPAS Order, Payments, Costs and Delivery in the approval engine. Asked at the step; whoever submitted it hears each answer.
  IPAS_ORDER_APPROVAL_NEEDED: { module: "purchasing", icon: "Clock", target: ipasTarget },
  IPAS_ORDER_APPROVAL_ANSWERED: { module: "purchasing", icon: "CheckCircle2", target: ipasTarget },
  IPAS_PAYMENTS_APPROVAL_NEEDED: { module: "purchasing", icon: "Clock", target: ipasTarget },
  IPAS_PAYMENTS_APPROVAL_ANSWERED: { module: "purchasing", icon: "CheckCircle2", target: ipasTarget },
  IPAS_COSTS_APPROVAL_NEEDED: { module: "purchasing", icon: "Clock", target: ipasTarget },
  IPAS_COSTS_APPROVAL_ANSWERED: { module: "purchasing", icon: "CheckCircle2", target: ipasTarget },
  IPAS_DELIVERY_APPROVAL_NEEDED: { module: "purchasing", icon: "Clock", target: ipasTarget },
  IPAS_DELIVERY_APPROVAL_ANSWERED: { module: "purchasing", icon: "CheckCircle2", target: ipasTarget },
  // #1519: IPAS Filing (Check, then Approve and file) in the approval engine.
  IPAS_FILING_APPROVAL_NEEDED: { module: "purchasing", icon: "Clock", target: ipasTarget },
  IPAS_FILING_APPROVAL_ANSWERED: { module: "purchasing", icon: "CheckCircle2", target: ipasTarget },
  IPAS_SIGNOFF_READY: { module: "purchasing", icon: "FileText", target: ipasTarget },
  IPAS_PO_CHANGED: { module: "purchasing", icon: "FileText", target: ipasTarget },
  IPAS_ACCOUNT_FLAGGED: { module: "purchasing", icon: "FileText", target: ipasTarget },
  IPAS_ACCOUNT_CALLED: { module: "purchasing", icon: "Clock", target: ipasTarget },
  IPAS_ACCOUNT_CONFIRMED: { module: "purchasing", icon: "CheckCircle2", target: ipasTarget },
  IPAS_ACCOUNT_REJECTED: { module: "purchasing", icon: "FileText", target: ipasTarget },
  IPAS_PAPERS_ANSWERED: { module: "purchasing", icon: "FileText", target: ipasTarget },
  IPAS_SECTION_3_CLEARED: { module: "purchasing", icon: "FileText", target: ipasTarget },
  // #2004: the expected arrival day.
  IPAS_ARRIVAL_TOMORROW: { module: "purchasing", icon: "Clock", target: ipasTarget },
  IPAS_ARRIVAL_LATE: { module: "purchasing", icon: "Clock", target: ipasTarget },
  IPAS_PAYMENT_ASKED: { module: "purchasing", icon: "FileText", target: ipasTarget },
  IPAS_MESSAGE: { module: "purchasing", icon: "MessageCircle", target: ipasChatTarget },
  IPAS_MENTION: { module: "purchasing", icon: "MessageCircle", target: ipasChatTarget },
  // #1495: the approvers are asked when a request opens; the people on it hear the answer.
  PURCHASE_REQUEST_APPROVAL_NEEDED: { module: "purchasing", icon: "FileText", target: purchaseRequestApprovalTarget },
  PURCHASE_REQUEST_APPROVAL_ANSWERED: { module: "purchasing", icon: "FileText", target: purchaseRequestTarget() },
  PURCHASE_REQUEST_BUYER: { module: "purchasing", icon: "FileText", target: purchaseRequestTarget() },
  PURCHASE_REQUEST_ITEM_ADDED: { module: "purchasing", icon: "FileText", target: purchaseRequestTarget() },
  IPAS_SENT_BACK: { module: "purchasing", icon: "FileText", target: ipasTarget },
  REPAIR_HANDED_OVER: { module: "purchasing", icon: "FileText", target: repairTarget },
  DELIVERY_CHECK_MISSING: { module: "purchasing", icon: "FileText", target: deliveryCheckTarget },
  PACKING_LIST_REQUESTED: { module: "purchasing", icon: "FileText", target: packingListTarget },
  // #1520: Transmittal checks in the approval engine.
  TRANSMITTAL_APPROVAL_NEEDED: { module: "purchasing", icon: "Clock", target: transmittalTarget },
  TRANSMITTAL_APPROVAL_ANSWERED: { module: "purchasing", icon: "CheckCircle2", target: transmittalTarget },
  TRANSMITTAL_MESSAGE: { module: "purchasing", icon: "MessageCircle", target: transmittalChatTarget },
  TRANSMITTAL_MENTION: { module: "purchasing", icon: "MessageCircle", target: transmittalChatTarget },
  TRANSMITTAL_SUBMITTED: { module: "purchasing", icon: "FileText", target: transmittalTarget },
  TRANSMITTAL_CANCELLED: { module: "purchasing", icon: "FileText", target: transmittalTarget },
  TRANSMITTAL_STAGE_READY: { module: "purchasing", icon: "FileText", target: transmittalTarget },
  TRANSMITTAL_CONFIRM_SIGNATURE: { module: "purchasing", icon: "FileText", target: transmittalTarget },
  TRANSMITTAL_NA_RAISED: { module: "purchasing", icon: "FileText", target: transmittalTarget },
  TRANSMITTAL_COUNT_DIFFERENCE: { module: "purchasing", icon: "FileText", target: transmittalTarget },
  TRANSMITTAL_CLOSED: { module: "purchasing", icon: "FileText", target: transmittalTarget },
  TRANSMITTAL_SIGNATURE_DECLINED: { module: "purchasing", icon: "FileText", target: transmittalTarget },
  TRANSMITTAL_SIGNATURE_UNDONE: { module: "purchasing", icon: "FileText", target: transmittalTarget },

  // ---- hr ----
  // HR_NOTE is a task-timeline row type, not a notification any page writes; a stray one shows the plain line.
  HR_NOTE: { module: "hr", icon: "History", target: LEGACY },
  // #1523: Time off in the approval engine. Asked at a step; the person who filed hears each answer.
  SIL_LEAVE_APPROVAL_NEEDED: { module: "hr", icon: "Clock", target: leaveApprovalTarget },
  SIL_LEAVE_APPROVAL_ANSWERED: { module: "hr", icon: "CheckCircle2", target: myRequestTarget },
  LWOP_LEAVE_APPROVAL_NEEDED: { module: "hr", icon: "Clock", target: leaveApprovalTarget },
  LWOP_LEAVE_APPROVAL_ANSWERED: { module: "hr", icon: "CheckCircle2", target: myRequestTarget },
  OFFSET_LEAVE_APPROVAL_NEEDED: { module: "hr", icon: "Clock", target: leaveApprovalTarget },
  OFFSET_LEAVE_APPROVAL_ANSWERED: { module: "hr", icon: "CheckCircle2", target: myRequestTarget },
  // #1524: Overtime and Undertime in the approval engine, the same way.
  OVERTIME_APPROVAL_NEEDED: { module: "hr", icon: "Clock", target: leaveApprovalTarget },
  OVERTIME_APPROVAL_ANSWERED: { module: "hr", icon: "CheckCircle2", target: myRequestTarget },
  UNDERTIME_APPROVAL_NEEDED: { module: "hr", icon: "Clock", target: leaveApprovalTarget },
  UNDERTIME_APPROVAL_ANSWERED: { module: "hr", icon: "CheckCircle2", target: myRequestTarget },
  SIL_LEAVE_REQUEST: { module: "hr", icon: "Clock", target: leaveApprovalTarget },
  SIL_LEAVE_DECISION: { module: "hr", icon: "CheckCircle2", target: myRequestTarget },
  SIL_LEAVE_HEAD_DECISION: { module: "hr", icon: "CheckCircle2", target: myRequestTarget },
  SIL_LEAVE_CANCELLED: { module: "hr", icon: "XCircle", target: myRequestTarget },
  LWOP_LEAVE_REQUEST: { module: "hr", icon: "Clock", target: leaveApprovalTarget },
  LWOP_LEAVE_DECISION: { module: "hr", icon: "CheckCircle2", target: myRequestTarget },
  LWOP_LEAVE_HEAD_DECISION: { module: "hr", icon: "CheckCircle2", target: myRequestTarget },
  LWOP_LEAVE_CANCELLED: { module: "hr", icon: "XCircle", target: myRequestTarget },
  OFFSET_LEAVE_REQUEST: { module: "hr", icon: "Clock", target: leaveApprovalTarget },
  OFFSET_LEAVE_DECISION: { module: "hr", icon: "CheckCircle2", target: myRequestTarget },
  OFFSET_LEAVE_HEAD_DECISION: { module: "hr", icon: "CheckCircle2", target: myRequestTarget },
  OVERTIME_REQUEST: { module: "hr", icon: "Clock", target: leaveApprovalTarget },
  OVERTIME_DECISION: { module: "hr", icon: "CheckCircle2", target: myRequestTarget },
  OVERTIME_HEAD_DECISION: { module: "hr", icon: "CheckCircle2", target: myRequestTarget },
  UNDERTIME_REQUEST: { module: "hr", icon: "Clock", target: leaveApprovalTarget },
  UNDERTIME_DECISION: { module: "hr", icon: "CheckCircle2", target: myRequestTarget },
  UNDERTIME_HEAD_DECISION: { module: "hr", icon: "CheckCircle2", target: myRequestTarget },

  // ---- meetings ----
  // #1515: Activities in the approval engine. HR is asked; the person who filed it hears each answer.
  ACTIVITY_APPROVAL_NEEDED: { module: "meetings", icon: "Clock", target: meetingApprovalTarget },
  ACTIVITY_APPROVAL_ANSWERED: { module: "meetings", icon: "CheckCircle2", target: calendarMeetingTarget },
  MEETING_REQUEST: { module: "meetings", icon: "Clock", target: meetingApprovalTarget },
  MEETING_REQUEST_DECISION: { module: "meetings", icon: "CheckCircle2", target: calendarMeetingTarget },
  MEETING_APPROVED: { module: "meetings", icon: "CheckCircle2", target: calendarMeetingTarget },
  MEETING_CANCELLED: { module: "meetings", icon: "XCircle", target: calendarMeetingTarget },
  MEETING_CHANGED: { module: "meetings", icon: "Clock", target: calendarMeetingTarget },
  MEETING_REMINDER: { module: "meetings", icon: "Clock", target: calendarMeetingTarget },
  // An Activity's Status was set or cleared (how it went: "Delivered", "Done"); the click opens the Activity.
  ACTIVITY_STATUS: { module: "meetings", icon: "CheckCircle2", target: calendarMeetingTarget },

  // #1856: a report that an area needs cleaning, and the news that it is done. reference_id is the area.
  FACILITY_REPORT: { module: "other", icon: "SprayCan", target: facilityAreaTarget },
  FACILITY_REPORT_DONE: { module: "other", icon: "SprayCan", target: facilityAreaTarget },

  // ---- chat ----
  // (chat mentions live with the record they belong to: TASK_MENTION, PURCHASE_REQUEST_MENTION, ...)
  // #1957: team chats belong to an Employee Group, not a record.
  TEAM_CHAT_ASK: { module: "chat", icon: "MessageCircle", target: teamChatTarget },
  TEAM_CHAT_OPENED: { module: "chat", icon: "MessageCircle", target: teamChatTarget },
  TEAM_CHAT_MENTION: { module: "chat", icon: "MessageCircle", target: teamChatTarget },
  TEAM_CHAT_MESSAGE: { module: "chat", icon: "MessageCircle", target: teamChatTarget },
  TEAM_CHAT_REACTION: { module: "chat", icon: "MessageCircle", target: teamChatTarget },

  // ---- other ----
  // #1511: the daily approval check found a difference; it has no page of its own, so the click opens Approvals.
  APPROVAL_DIFFERENCE: { module: "other", icon: "ShieldAlert", target: ({ navigate }) => navigate("/approvals/all") },
  // #1581: a new Memo (and its reminder, #1588) opens on the Memos page.
  MEMO_POSTED: { module: "other", icon: "Megaphone", target: memoTarget },
  MEMO_REMINDER: { module: "other", icon: "Megaphone", target: memoTarget },
  // Release reels: comments, replies, mentions, and one a coworker shared.
  REEL_MENTION: { module: "other", icon: "MessageCircle", target: reelTarget },
  REEL_REPLY: { module: "other", icon: "MessageCircle", target: reelTarget },
  REEL_COMMENT: { module: "other", icon: "MessageCircle", target: reelTarget },
  REEL_SHARED: { module: "other", icon: "Clapperboard", target: reelTarget },
  BUG_REPORT_SUBMITTED: { module: "other", icon: "ShieldAlert", target: bugReportTarget },
  BUG_REPORT_NOTE: { module: "other", icon: "ShieldAlert", target: bugReportTarget },
  // Old rows still in people's bells from features that were replaced (spec #1013, A8).
  UNPLANNED_ACTIVITY: { module: "other", icon: "History", target: LEGACY },
  SALES_PLAN_SUBMITTED: { module: "other", icon: "History", target: LEGACY },
  SALES_DAY_CONQUERED: { module: "other", icon: "History", target: LEGACY },
  SALES_COMMENT: { module: "other", icon: "History", target: LEGACY },
  DAY_DELETE_REQUESTED: { module: "other", icon: "History", target: LEGACY },
  ACTIVITY_DELETE_REQUESTED: { module: "other", icon: "History", target: LEGACY },
  EXPENSE_APPROVED: { module: "other", icon: "History", target: LEGACY },
  PLAN_AMENDMENT_RESULT: { module: "other", icon: "History", target: LEGACY },
  DAY_DELETE_RESULT: { module: "other", icon: "History", target: LEGACY },
  SALES_QUOTA_PUBLISHED: { module: "other", icon: "History", target: LEGACY },
};
