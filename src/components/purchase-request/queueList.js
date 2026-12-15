import { APPROVAL_STATE, requestIdentity, requestStageLabel, sorClosedLabel } from "@/constants/purchaseRequest";
import { isRequestClosed } from "@/services/purchaseRequestService";
import { listAge, listDate } from "@/utils/listDates";

/**
 * What the Purchase Requests list shows, apart from the rendering: the State
 * column's states and their badge tones in one place, and the Excel export.
 */

export const REQUEST_STATE = { OPEN: "open", CLOSED: "closed", SOR_CLOSED: "sor_closed" };

/** State -> StatusBadge tone, the one place this list maps them. */
export const REQUEST_STATE_TONES = {
  [REQUEST_STATE.OPEN]: "amber",
  [REQUEST_STATE.CLOSED]: "green",
  [REQUEST_STATE.SOR_CLOSED]: "red",
};

/** A request's own state: Closed, its SOR's closed reason, or Open; `{ state, label }` for a StateCell. */
export function requestStateOf(row) {
  // The SOR's reason comes first: a request on a deleted or lost SOR is also "closed", but says why.
  const sorClosed = sorClosedLabel(row.sor_closed);
  if (sorClosed) return { state: REQUEST_STATE.SOR_CLOSED, label: sorClosed };
  if (isRequestClosed(row)) return { state: REQUEST_STATE.CLOSED, label: "Closed" };
  return { state: REQUEST_STATE.OPEN, label: "Open" };
}

/** Approval state -> its word and StatusBadge tone, for the Approval column (#1494). */
export const APPROVAL_LABELS = {
  [APPROVAL_STATE.WAITING]: "Waiting",
  [APPROVAL_STATE.APPROVED]: "Approved",
  [APPROVAL_STATE.DECLINED]: "Declined",
};
export const APPROVAL_TONES = {
  [APPROVAL_STATE.WAITING]: "amber",
  [APPROVAL_STATE.APPROVED]: "green",
  [APPROVAL_STATE.DECLINED]: "red",
};

/** The request's approval as the list shows it; null for one opened before approval existed. */
export function requestApprovalLabel(row) {
  return APPROVAL_LABELS[row?.approval_state] ?? null;
}

export const QUEUE_EXPORT_HEADER = [
  "PR number",
  "Request",
  "Name",
  "Stage",
  "Approval",
  "Items done",
  "Items",
  "Buyer",
  "Last activity",
  "Age",
  "State",
];

/** The rows shown, in the order shown, as the sheet's cells. */
export function queueExportRows(rows) {
  return rows.map((row) => {
    const { reference, title } = requestIdentity(row);
    return [
      row.pr_number || null,
      reference,
      title || null,
      requestStageLabel(row) || null,
      requestApprovalLabel(row),
      row.item_count ? row.item_count - row.open_count : null,
      row.item_count || null,
      row.buyer_name || "Unassigned",
      listDate(row.last_activity_at || row.created_at) || null,
      listAge(row.created_at) || null,
      requestStateOf(row).label,
    ];
  });
}
