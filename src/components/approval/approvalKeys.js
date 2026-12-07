import { approvalQueueKey } from "../purchase-request/queryKeys";

/**
 * The engine's "waiting for me" list. It sits under the Purchase Request queue key, so the places that
 * already refresh that queue after an answer (the request window's rail, the old tab) refresh this too.
 * The sidebar count and every page read this one cached list, so the count equals the list.
 */
export const approvalWaitingKey = (userId) => [...approvalQueueKey, "engine", userId];
export const approvalModeKey = (type) => ["approval-mode", type];
export const approvalRecordKey = (type, recordId) => ["approval-engine", type, recordId];
