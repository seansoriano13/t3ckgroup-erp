import { BadgeCheck, CalendarClock, CalendarDays, ClipboardCheck, FileText, Gavel, HandCoins, ListChecks, PackageCheck, Scale, ShoppingCart, Truck, Users } from "lucide-react";
import { itemToRecordKey, withRecord } from "../../../utils/recordLink";
import { getPermissionContext, userIsRequestApprover } from "../../../utils/permissions";
import { isStaleSince } from "../../../utils/approvalQueue.js";
import { PurchaseRequestItemsSection } from "./PurchaseRequestItemsSection";
import { LeaveSlot } from "./LeaveSlot";
import { ApprovedHoursAnswerDetail, OvertimeAnswerDetail, TimeOffRowSlot, UndertimeAnswerDetail } from "./TimeOffRowSlot";
import { ActivitySlot } from "./ActivitySlot";
import { TaskAnswerDetail, TaskSlot } from "./TaskSlot";
import { GroupTaskSlot } from "./GroupTaskSlot";
import { AccreditationSlot } from "./AccreditationSlot";

/**
 * What the Approval Center knows about each engine Approval type (#1513): the page that used to be its
 * own, the words and the slot of its review panel, and whether a row answers in one click. The engine
 * gives the rest (steps, who is asked, answers). A new type adds one entry here; a type not listed
 * is not shown, so a type that is not Live yet never appears.
 *
 * - `singular` is one of the type, for the empty queue ("No Activity is waiting for approval").
 * - `queue` is the ApprovalItem queue name the shared table and status pill read.
 * - `oneClick` lists the answers the row may give without opening the panel.
 * - `labels` are the module's own words for an answer; the step's word is the fallback for a yes.
 * - `openRecord(params, id)` is the address of the record's own window, for an Approval already answered.
 * - `openPath(id)`, where the record has a page of its own and not a window, is that page's route; it wins over `openRecord`.
 * - `Slot` is the part particular to the type, shown inside the shared review panel.
 * - `stepDone`, where a step has its own word for a yes (Verify), is the confirmation shown after it (Verified.).
 */
export const APPROVAL_TYPES = {
  request_approval: {
    key: "request_approval",
    queue: "purchaseRequests",
    path: "/approvals/purchase-requests",
    label: "Purchase Requests",
    singular: "Purchase Request",
    icon: ShoppingCart,
    personLabel: "Opened by",
    isApprover: (user) => userIsRequestApprover(user),
    oneClick: ["approved"],
    labels: { approved: "Approve", declined: "Decline" },
    reasonLabel: "Reason for declining",
    reasonPlaceholder: "Reason (needed to decline). The Buyer and Requesters will see it.",
    reasonPresets: ["We already have this in stock.", "Not needed right now.", "Please add more detail to the items."],
    why: () => "You are on the Purchase Request approver list. Your answer goes on record and to the Buyer and Requesters; it never stops the Buyer.",
    openRecord: (params, id) => {
      const next = withRecord(params, itemToRecordKey({ id, type: "PURCHASE_REQUEST" }));
      next.delete("record");
      return next;
    },
    Slot: ({ item }) => PurchaseRequestItemsSection({ requestId: item.recordId }),
  },
  // #1514: the S0 Evaluation approval. One step; the Evaluation list answers, never the Technical in-charge. There is
  // no old page, so it shows on All; its record is the Costing Matrix, opened by route, not by a window address.
  eval_approval: {
    key: "eval_approval",
    queue: "evaluations",
    path: "/approvals/all",
    label: "S0 Evaluations",
    singular: "S0 Evaluation",
    icon: ClipboardCheck,
    personLabel: "Technical in-charge",
    isApprover: (user) => !!(user?.is_on_evaluation_list ?? user?.isOnEvaluationList),
    // Never one click: the verdict may be Deviates, so the evaluation is looked at first.
    oneClick: [],
    labels: { approved: "Approve" },
    why: () => "You are on the Evaluation list. Your approval covers the whole S0 Evaluation; the Technical in-charge cannot approve their own verdict.",
    openPath: (id) => `/costing-matrix/${id}`,
    openRecord: (params) => new URLSearchParams(params),
  },
};

/**
 * Time off (#1523): SIL leave, LWOP and Offset share one entry shape. The department head, then HR. A head's
 * no needs a reason and leaves it with HR, who may override it with a reason; so a one-click yes is offered
 * and a no opens the panel for its reason. Asked: the routed head, HR, and whoever may manage leaves.
 */
const leaveType = (key, label, singular = label) => ({
  key,
  queue: "leaves",
  path: "/approvals/leaves",
  label,
  singular,
  icon: CalendarClock,
  personLabel: "Requested by",
  isApprover: (user) => {
    const ctx = getPermissionContext(user);
    return ctx.isHead || ctx.isHr || ctx.isSuperAdmin || ctx.canManageLeaves;
  },
  oneClick: ["approved"],
  labels: { approved: "Approve", declined: "Decline" },
  reasonLabel: "Reason",
  reasonPlaceholder: "Reason (needed to decline, or to approve over the department head's no).",
  reasonPresets: ["Not enough cover that day.", "Please pick another date.", "Approved after talking to the department head."],
  why: (item) =>
    item.stepKey === "head"
      ? "You are the department head this request was routed to, or you run Time off for HR. Your answer goes on record and to the person who asked."
      : "You are HR, or you may manage leaves. HR's answer moves the balance, and a no ends the request.",
  openRecord: (params) => {
    // A request that is no longer waiting for me has no window of its own here: back to the list.
    const next = new URLSearchParams(params);
    next.delete("record");
    return next;
  },
  Slot: ({ item }) => LeaveSlot({ item }),
});
APPROVAL_TYPES.sil_leave = leaveType("sil_leave", "SIL leave");
APPROVAL_TYPES.lwop_leave = leaveType("lwop_leave", "LWOP");
// HR may approve fewer Offset hours than asked, as on the HR Time Off page (#1526): a one-click yes approves them all.
APPROVAL_TYPES.offset_leave = { ...leaveType("offset_leave", "Offset"), AnswerDetail: ApprovedHoursAnswerDetail };

/**
 * Overtime and Undertime (#1524): the department head, then HR, as Time off. A head's no needs a reason and leaves it
 * with HR, who may override it with a reason. HR's yes may approve fewer hours; overtime's also says how the hours are
 * credited (Offset or paid), so it never answers in one click. Undertime moves no balance, so a yes is one click.
 */
const timeOffRowType = (key, label, { oneClick, credit }) => ({
  ...leaveType(key, label),
  oneClick,
  reasonPresets: ["Not enough cover that day.", "Please file it for the right hours.", "Approved after talking to the department head."],
  why: (item) =>
    item.stepKey === "head"
      ? "You are the department head this request was routed to, or you run Time off for HR. Your answer goes on record and to the person who asked."
      : `You are HR, or you may manage leaves. HR's answer ${credit ? "credits the hours" : "settles the hours"}, and a no ends the request.`,
  Slot: ({ item }) => TimeOffRowSlot({ item }),
  AnswerDetail: credit ? OvertimeAnswerDetail : UndertimeAnswerDetail,
  // Overtime's yes at HR's step must say how the hours are credited.
  detailReady: (stepKey, value) => !credit || stepKey !== "hr" || value?.credit === "offset" || value?.credit === "paid",
});
APPROVAL_TYPES.overtime = timeOffRowType("overtime", "Overtime", { oneClick: [], credit: true });
APPROVAL_TYPES.undertime = timeOffRowType("undertime", "Undertime", { oneClick: ["approved"], credit: false });

/**
 * Activities (#1515): HR is the only step. HR or a Super Admin approves, declines or returns; the person who
 * filed it never answers their own. One click approves; a decline or a return opens the panel for its reason,
 * which the applicant is told. One step, so there is nothing to take back: a Return is sent again by the applicant.
 */
APPROVAL_TYPES.activity = {
  key: "activity",
  queue: "meetings",
  path: "/approvals/meetings",
  label: "Activities",
  singular: "Activity",
  icon: CalendarDays,
  personLabel: "Requested by",
  isApprover: (user) => {
    const ctx = getPermissionContext(user);
    return ctx.isHr || ctx.isSuperAdmin;
  },
  oneClick: ["approved"],
  labels: { approved: "Approve", declined: "Decline", returned: "Return" },
  reasonLabel: "Reason",
  reasonPlaceholder: "Reason (needed to decline or return). The person who filed it will see it.",
  reasonPresets: ["Double-booked.", "Please shorten it.", "Please add more detail to the purpose."],
  why: () => "You are HR or a Super Admin. Your answer goes on record and to the person who filed it; a returned Activity is edited and sent again.",
  // The Activity's own window is on the Calendar, whose address names the open entry.
  openRecord: (params) => {
    const next = new URLSearchParams(params);
    next.delete("record");
    return next;
  },
  Slot: ({ item }) => ActivitySlot({ item }),
};

/**
 * Tasks (#1521): the head grades, then HR verifies. Either may return it with a reason, which sends it back to the
 * person who logged it. The head's yes carries a grade, so no row answers in one click. Grading several at once
 * stays on the Tasks page, which keeps working the old way while the engine follows each answer.
 */
APPROVAL_TYPES.task = {
  key: "task",
  queue: "tasks",
  path: "/approvals/all",
  label: "Tasks",
  singular: "Task",
  icon: ListChecks,
  personLabel: "Logged by",
  isApprover: (user) => {
    const ctx = getPermissionContext(user);
    return ctx.isHead || ctx.isHr || ctx.isSuperAdmin;
  },
  oneClick: [],
  labels: { returned: "Return" },
  stepLabels: { verify: { approved: "Verify" } },
  stepDone: { verify: { approved: "Verified." } },
  reasonLabel: "Remarks",
  reasonPlaceholder: "Remarks (needed to return). The person who logged it will see them.",
  reasonPresets: ["Please add more detail.", "Wrong date.", "Attach the proof of work."],
  why: (item) =>
    item.stepKey === "grade"
      ? "You are the head this task was reported to, or a head of the department it was logged in. Your grade goes on record and to HR."
      : "You are HR. Your verification makes the head's grade count; a return sends it back to the person who logged it.",
  openRecord: (params) => {
    const next = new URLSearchParams(params);
    next.delete("record");
    return next;
  },
  Slot: ({ item }) => TaskSlot({ item }),
  AnswerDetail: TaskAnswerDetail,
  // The head's yes needs a grade from 1 to 5; HR's does not.
  detailReady: (stepKey, value) => stepKey !== "grade" || (value?.grade >= 1 && value?.grade <= 5),
};

/**
 * Group Tasks (#1522): the Evaluator rates every member, then HR verifies or returns it with a reason (back to its
 * members). The rating is made in the Group Task's own window (it needs every member's grade), so the panel answers
 * only HR's step; the Evaluator's row opens the window. No row answers in one click.
 */
APPROVAL_TYPES.group_task = {
  key: "group_task",
  queue: "groupTasks",
  path: "/approvals/all",
  label: "Group Tasks",
  singular: "Group Task",
  icon: Users,
  personLabel: "Created by",
  // The Evaluator is any employee a head named, on no list and not a head or HR; the engine's own list says who is asked.
  isApprover: () => true,
  oneClick: [],
  answerElsewhere: ["rate"],
  labels: { returned: "Return" },
  stepLabels: { verify: { approved: "Verify" } },
  stepDone: { verify: { approved: "Verified." } },
  reasonLabel: "Reason",
  reasonPlaceholder: "Reason (needed to return). It goes back to its members.",
  reasonPresets: ["Please recount.", "Wrong date.", "Attach the proof of work."],
  why: (item) =>
    item.stepKey === "rate"
      ? "You are the Evaluator of this Group Task, or you may manage Group Tasks. Rate every member in one answer."
      : "You are HR. Your verification makes the ratings count; a return sends it back to its members.",
  openRecord: (params, id) => {
    const next = withRecord(params, itemToRecordKey({ id, type: "GROUP_TASK" }));
    next.delete("record");
    return next;
  },
  Slot: ({ item }) => GroupTaskSlot({ item }),
};

/**
 * IPAS Order, Payments and Costs (#1518): one step, Approve, asked of that section's approver list and never the person
 * who submitted it (Submit opens the Approval and is not an answer). Approve or Return with a reason; an approval is
 * undone from the IPAS (Undo approval). No row answers in one click: the section's files are looked at first. IPAS
 * Delivery has one step, Sign Logistics, asked of the Logistics list, and nothing undoes it. A no blocks Filing.
 */
const ipasType = (key, label, { delivery = false, singular = label } = {}) => ({
  key,
  queue: "ipas",
  path: "/approvals/all",
  label,
  singular,
  icon: delivery ? Truck : FileText,
  personLabel: delivery ? "Raised by" : "Submitted by",
  isApprover: (user) => !!(user?.is_ipas_approver ?? user?.isIpasApprover),
  oneClick: [],
  labels: delivery ? { approved: "Sign" } : { approved: "Approve", returned: "Return" },
  reasonLabel: "Reason",
  reasonPlaceholder: "Reason (needed to return). The person who submitted it will see it.",
  reasonPresets: ["Please attach the missing file.", "The amount does not match the document.", "Please check the supplier details."],
  why: () =>
    delivery
      ? "You are on the Logistics list. Your sign-off says the goods are delivered; Filing waits for it."
      : "You are on this section's approver list, and you did not submit it. Your answer goes on record and to the person who submitted it; Filing waits for it.",
  // The IPAS has a page of its own.
  openPath: (id) => `/purchasing/ipas/${id}`,
  openRecord: (params) => new URLSearchParams(params),
});
APPROVAL_TYPES.ipas_order = ipasType("ipas_order", "IPAS Order");
APPROVAL_TYPES.ipas_payments = ipasType("ipas_payments", "IPAS Payments", { singular: "IPAS Payment" });
APPROVAL_TYPES.ipas_costs = ipasType("ipas_costs", "IPAS Costs", { singular: "IPAS Cost" });
APPROVAL_TYPES.ipas_delivery = ipasType("ipas_delivery", "IPAS Delivery", { delivery: true });

/**
 * IPAS Filing (#1519): Check, then Approve and file. The Check is given by anyone on the Received, Noted or Checked list
 * (it gives all three at once); Approve and file by the Filing approvers, never by someone who gave the Check. Filing
 * opens once Order, Payments, Costs and Delivery are signed; the module's own message says what is missing. A Return
 * clears the Check and sends Filing back to it. Neither step can be turned off. A no blocks Filing.
 */
APPROVAL_TYPES.ipas_filing = {
  ...ipasType("ipas_filing", "IPAS Filing"),
  personLabel: "Raised by",
  icon: ClipboardCheck,
  labels: { returned: "Return" },
  stepLabels: { check: { approved: "Check" }, file: { approved: "Approve and file" } },
  reasonPlaceholder: "Reason (needed to return). The people who checked it will see it.",
  reasonPresets: ["Please attach the missing file.", "The landed cost does not match the documents.", "Please check the supplier details."],
  why: (item) =>
    item.stepKey === "check"
      ? "You are on the Received, Noted or Checked list. Your Check says you reviewed the final IPAS form; it gives all three at once."
      : "You are on the Filing approvers list, and you did not give the Check. Approving files the IPAS and locks it.",
};

/**
 * Transmittal checks (#1520): Warehouse checking, Releasing, Technical inspection, then Check by with two signers. Each step is asked
 * of its own list; the Check by steps never the preparer, and the second never the first signer. A stage is signed in the slip
 * (it names the other signatory and the pictures), so no row answers in one click. The co-signer's Confirm or Decline and an
 * undo are made on the slip. GC / NA ratings stay on the lines and never block closing.
 */
APPROVAL_TYPES.transmittal = {
  key: "transmittal",
  queue: "transmittals",
  path: "/approvals/transmittals",
  label: "Transmittals",
  singular: "Transmittal",
  icon: PackageCheck,
  personLabel: "Prepared by",
  // The staff lists are not on the user; the engine's own list says who is asked, so the mode is read for everyone.
  isApprover: () => true,
  oneClick: [],
  answerElsewhere: ["warehouse_checking", "warehouse_releasing", "technical_inspection"],
  labels: { approved: "Sign" },
  stepLabels: { check_by_first: { approved: "Check by" }, check_by_second: { approved: "Check by" } },
  reasonLabel: "Reason",
  reasonPlaceholder: "Reason",
  why: (item) =>
    item.stepKey === "check_by_first" || item.stepKey === "check_by_second"
      ? "You are on the Check by list, and you did not prepare this slip. Two different people sign it; the second closes it."
      : "You are on the list this stage is asked of. Open the slip to rate its lines and sign.",
  // The slip has a page of its own.
  openPath: (id) => `/purchasing/transmittals/${id}`,
  openRecord: (params) => new URLSearchParams(params),
};

/**
 * The Bid Decision (#1516): Go, No-go or Revise, each with a reason, asked of the decider list or a Super Admin. The decision
 * stays on the Costing Matrix, where the figures are, so no row answers here: the panel opens the sheet. A Go locks the sheet;
 * deciding again, unlocking and a later price change work there as they always did.
 */
APPROVAL_TYPES.bid_decision = {
  key: "bid_decision",
  queue: "bidDecisions",
  path: "/approvals/bid-decisions",
  label: "Bid Decisions",
  singular: "Bid Decision",
  icon: Gavel,
  personLabel: "Deal Owner",
  isApprover: (user) => getPermissionContext(user).canDecideBid,
  oneClick: [],
  answerElsewhere: ["decide"],
  labels: { approved: "Go", declined: "No-go", returned: "Revise" },
  reasonLabel: "Reason",
  reasonPlaceholder: "Reason",
  why: () => "You are on the decider list, or a Super Admin. Open the Costing Matrix to decide Go, No-go or Revise, with a reason. A Go locks the sheet.",
  openPath: (id) => `/costing-matrix/${id}`,
  openRecord: (params) => new URLSearchParams(params),
};

/**
 * A Commission Release line (#1616): one step, the Commission Management list or a Super Admin. No amounts here: the
 * figures and the Approve button are on the release line, which the panel opens.
 */
APPROVAL_TYPES.commission_line = {
  key: "commission_line",
  queue: "commissionLines",
  path: "/approvals/all",
  label: "Commission release lines",
  singular: "Commission release line",
  icon: HandCoins,
  personLabel: "Deal Owner",
  isApprover: (user) => {
    const ctx = getPermissionContext(user);
    return ctx.isSuperAdmin || ctx.isCommissionManagement;
  },
  oneClick: [],
  answerElsewhere: ["approve"],
  labels: { approved: "Approve" },
  why: () => "You are on the Commission Management list, or a Super Admin. Open the release line to check its figures and approve it.",
  openPath: (id) => `/sors/commission?tab=releases&line=${id}`,
  openRecord: (params) => new URLSearchParams(params),
};

/**
 * A whole Commission Release (#1901): both Commission Final Approvers, in any order, once no line waits. Nobody
 * stands in for them, not even a Super Admin. The figures and the Approve button are on the release, which the panel opens.
 */
APPROVAL_TYPES.commission_release = {
  key: "commission_release",
  queue: "commissionReleases",
  path: "/approvals/all",
  label: "Commission Releases",
  singular: "Commission Release",
  icon: HandCoins,
  personLabel: "Made by",
  isApprover: (user) => getPermissionContext(user).isCommissionFinalApprover,
  oneClick: [],
  answerElsewhere: ["approve"],
  labels: { approved: "Approve" },
  why: () => "You are one of the two Commission Final Approvers. Both of you approve a release before it is final. Open it to check its lines and approve it.",
  openPath: (id) => `/sors/commission?tab=releases&release=${id}`,
  openRecord: (params) => new URLSearchParams(params),
};

/**
 * A Negligence Case (#1909): the first Commission Final Approver decides, and the second agrees or sends it back where
 * both are needed. Nobody stands in for them, not even a Super Admin. The proof, the answer and the buttons are on the case.
 */
APPROVAL_TYPES.negligence_case = {
  key: "negligence_case",
  queue: "negligenceCases",
  path: "/approvals/all",
  label: "Negligence Cases",
  singular: "Negligence Case",
  icon: Scale,
  personLabel: "Filed by",
  isApprover: (user) => getPermissionContext(user).isCommissionFinalApprover,
  oneClick: [],
  answerElsewhere: ["decide", "second"],
  why: () => "You are a Commission Final Approver, and this case is not about you. Open it to read the proof and the answer, and decide.",
  openPath: (id) => `/sors/commission/cases/${id}`,
  openRecord: (params) => new URLSearchParams(params),
};

/**
 * Supplier Accreditation (#1550): one step, asked of the Accreditation approver list, once every required paper is OK.
 * Approving issues the Certificate of Accreditation. No row answers in one click: the papers are looked at first.
 */
APPROVAL_TYPES.accreditation = {
  key: "accreditation",
  queue: "accreditations",
  path: "/approvals/all",
  label: "Supplier Accreditations",
  singular: "Supplier Accreditation",
  icon: BadgeCheck,
  personLabel: "Supplier",
  isApprover: (user) => !!(user?.is_accreditation_approver ?? user?.isAccreditationApprover),
  oneClick: [],
  labels: { approved: "Approve", declined: "Reject" },
  reasonLabel: "Reason",
  reasonPlaceholder: "Reason (needed to reject). The supplier will read it.",
  why: () => "You are on the Accreditation approver list. Approving issues the certificate; a rejection ends the application, and the supplier reads your reason.",
  openPath: (id) => `/purchasing/accreditations/${id}`,
  openRecord: (params) => new URLSearchParams(params),
  Slot: AccreditationSlot,
};

/**
 * The words on an answer's button. The type's own word for that step comes first, then the type's word for the
 * answer, then the plain one: the step's word for a yes, "Decline" for a no, "Return" for a return.
 */
export function answerWord(def, step, answer) {
  const own = def?.stepLabels?.[step?.key]?.[answer] ?? def?.labels?.[answer];
  if (own) return own;
  if (answer === "approved") return step?.word;
  return answer === "declined" ? "Decline" : "Return";
}

export const APPROVAL_TYPE_LIST = Object.values(APPROVAL_TYPES);

/** A "waiting for me" row from the engine as the ApprovalItem the shared table and panel read. */
/** A row of the engine's list: the type and the record, since one record can wait under several types. */
export const engineRowId = (typeKey, recordId) => `${typeKey}~${recordId}`;

export function waitingToItem(row, now = Date.now()) {
  const def = APPROVAL_TYPES[row.type_key];
  return {
    // One record can wait under several types at once (an IPAS's Order and Payments), so a row is
    // the type and the record together; `recordId` is what the engine and the record window take.
    id: engineRowId(row.type_key, row.record_id),
    recordId: row.record_id,
    approvalId: row.approval_id,
    typeKey: row.type_key,
    queue: def?.queue ?? row.type_key,
    ref: row.ref || "",
    title: row.title || row.type_label,
    typeLabel: row.type_label,
    stepKey: row.step_key,
    stepWord: row.step_word,
    person: { id: row.person_id, name: row.person_name || "Unknown", avatarPath: null, dept: "" },
    submittedAt: row.opened_at,
    clockAt: row.opened_at,
    isStale: isStaleSince(row.opened_at, now),
    done: false,
    isHighPriority: false,
    attachmentCount: 0,
    chain: [],
    source: row,
  };
}
