import { supabase } from '../lib/supabase';
import { approvalService } from './approvalService';

/**
 * Overtime and undertime in the approval engine (#1524, spec #1508): the small bridge the old services use once a
 * type is Live. While a type is Off or Silent nothing here runs: every service keeps its own path, notices and
 * screens exactly as before.
 *
 * Once Live, the old decision and undo functions on the HR page and the head's queue hand the answer to the
 * engine, which does the module's work (the same decision functions, so the hours and credits come out the same),
 * records who and why, and sends the notices. The module's own approval notices stop so nobody is told twice.
 * It sits beside `leaveApprovalEngine.js`, which keeps the grouped leave types.
 */

/** The engine type of each request table. */
export const TIME_OFF_ROW_APPROVAL_TYPE = {
  overtime_requests: 'overtime',
  undertime_requests: 'undertime',
};

export const TIME_OFF_ROW_APPROVAL_TYPE_KEYS = Object.values(TIME_OFF_ROW_APPROVAL_TYPE);

/** True when the type is Live. A read that fails counts as Off, so old screens stay. */
export async function isTimeOffRowEngineLive(typeKey) {
  return (await approvalService.mode(typeKey)) === 'live';
}

const rowOf = async (table, requestId) => {
  const { data, error } = await supabase.from(table).select('*').eq('id', requestId).single();
  if (error) throw new Error(error.message);
  return data;
};

const CREDIT_OF_STATUS = { APPROVED_OFFSET: 'offset', APPROVED_PAID: 'paid' };

/**
 * HR's decision on an overtime or undertime request, through the engine. `status` is the old function's:
 * APPROVED_OFFSET or APPROVED_PAID (overtime), APPROVED (undertime), or REJECTED. A decline needs a reason, which the
 * old HR page does not ask for, so it is sent to the Approval Center where the reason box is. The page decides only
 * what it saw waiting, so a request someone answered since is refused (a stale page) instead of being changed.
 * Returns the row, as the old decision functions do.
 */
export async function decideTimeOffRowThroughEngine({ table, requestId, status, approvedHours, hrNotes }) {
  const approved = status !== 'REJECTED';
  if (!approved && !String(hrNotes || '').trim()) {
    throw new Error('A decline needs a reason. Decline it from the Approval Center, where the reason is asked.');
  }
  const detail = {};
  if (approved && approvedHours != null) detail.approved_hours = approvedHours;
  if (approved && CREDIT_OF_STATUS[status]) detail.credit = CREDIT_OF_STATUS[status];
  await approvalService.answer({
    type: TIME_OFF_ROW_APPROVAL_TYPE[table],
    recordId: requestId,
    step: 'hr',
    answer: approved ? 'approved' : 'declined',
    reason: hrNotes || null,
    detail,
    seenState: 'waiting',
  });
  return rowOf(table, requestId);
}

/**
 * HR's undo, through the engine. Taking an answer back is recorded with a reason. The page undoes the decision it
 * saw (`seenStatus`); when the request has changed since, the undo is refused so a newer decision is not undone by
 * mistake. Undoing overtime whose credited hours were spent is refused by the database, with nothing saved.
 */
export async function undoTimeOffRowThroughEngine({ table, requestId, seenStatus = null, reason = 'Undone by HR' }) {
  if (seenStatus) {
    const now = await rowOf(table, requestId);
    if (now.status !== seenStatus) throw new Error('This request changed since you opened it. Reload to see where it stands.');
  }
  await approvalService.takeBack({ type: TIME_OFF_ROW_APPROVAL_TYPE[table], recordId: requestId, step: 'hr', reason });
  return rowOf(table, requestId);
}

const HEAD_ANSWER = { APPROVED: 'approved', REJECTED: 'declined' };

/** The department head's answer, through the engine. */
export async function decideHeadTimeOffRowThroughEngine({ table, requestId, status, headNote }) {
  const answer = HEAD_ANSWER[status];
  if (answer === 'declined' && !String(headNote || '').trim()) {
    throw new Error('A decline needs a reason.');
  }
  await approvalService.answer({
    type: TIME_OFF_ROW_APPROVAL_TYPE[table],
    recordId: requestId,
    step: 'head',
    answer,
    reason: headNote || null,
    seenState: 'waiting',
  });
  return [await rowOf(table, requestId)];
}
