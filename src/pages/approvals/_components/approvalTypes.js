import { ClipboardCheck, ShoppingCart } from "lucide-react";
import { itemToRecordKey, withRecord } from "../../../utils/recordLink";
import { userIsRequestApprover } from "../../../utils/permissions";
import { isStaleSince } from "../../../utils/approvalQueue.js";
import { PurchaseRequestItemsSection } from "./PurchaseRequestItemsSection";

/**
 * What the Approval Center knows about each engine Approval type (#1513): the page that used to be its
 * own, the words and the slot of its review panel, and whether a row answers in one click. The engine
 * gives the rest (steps, who is asked, answers). A new type adds one entry here; a type not listed
 * is not shown, so a type that is not Live yet never appears.
 *
 * - `queue` is the ApprovalItem queue name the shared table and status pill read.
 * - `oneClick` lists the answers the row may give without opening the panel.
 * - `labels` are the module's own words for an answer; the step's word is the fallback for a yes.
 * - `openRecord(params, id)` is the address of the record's own window, for an Approval already answered.
 * - `openPath(id)`, where the record has a page of its own and not a window, is that page's route; it wins over `openRecord`.
 * - `Slot` is the part particular to the type, shown inside the shared review panel.
 */
export const APPROVAL_TYPES = {
  request_approval: {
    key: "request_approval",
    queue: "purchaseRequests",
    path: "/approvals/purchase-requests",
    label: "Purchase Requests",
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
    Slot: ({ item }) => PurchaseRequestItemsSection({ requestId: item.id }),
  },
  // #1514: the S0 Evaluation approval. One step; the Evaluation list answers, never the Technical in-charge. There is
  // no old page, so it shows on All; its record is the Costing Matrix, opened by route, not by a window address.
  eval_approval: {
    key: "eval_approval",
    queue: "evaluations",
    path: "/approvals/all",
    label: "S0 Evaluations",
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

export const APPROVAL_TYPE_LIST = Object.values(APPROVAL_TYPES);

/** A "waiting for me" row from the engine as the ApprovalItem the shared table and panel read. */
export function waitingToItem(row, now = Date.now()) {
  const def = APPROVAL_TYPES[row.type_key];
  return {
    id: row.record_id,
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
