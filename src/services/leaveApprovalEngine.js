import { supabase } from '../lib/supabase';
import { approvalService } from './approvalService';
import { notificationService } from './notificationService';

/**
 * Time off in the approval engine (#1523, spec #1508): the three leave types and the small bridge the old
 * services use once a type is Live. While a type is Off or Silent nothing here runs: every service keeps
 * its own path, notices and screens exactly as before.
 *
 * Once Live, the old decision and undo functions on the HR page, the Offset modal and the head's queue
 * hand the answer to the engine, which does the module's work (the same decision functions, so the
 * balances come out the same), records who and why, and sends the notices. The module's own approval
 * notices stop so nobody is told twice.
 */

/** The engine type of each leave table. */
export const LEAVE_APPROVAL_TYPE = {
  sil_leaves: 'sil_leave',
  lwop_leaves: 'lwop_leave',
  offset_leaves: 'offset_leave',
};

export const LEAVE_APPROVAL_TYPE_KEYS = Object.values(LEAVE_APPROVAL_TYPE);

/** True when the type is Live. A read that fails counts as Off, so old screens stay. */
export async function isLeaveEngineLive(typeKey) {
  return (await approvalService.mode(typeKey)) === 'live';
}

/** The "new request" notice to HR: the engine sends it once Live, so the old one stops. */
export async function broadcastToHrUnlessEngine(typeKey, payload) {
  if (await isLeaveEngineLive(typeKey)) return null;
  return notificationService.broadcastToRole(['HR', 'SUPER_ADMIN'], payload);
}

const rowsOfGroup = async (table, groupId) => {
  const { data, error } = await supabase.from(table).select('*').eq('leave_group_id', groupId).order('date', { ascending: true });
  if (error) throw new Error(error.message);
  return data || [];
};

const ENGINE_ANSWER = { APPROVED: 'approved', REJECTED: 'declined' };

/**
 * HR's decision on a leave group, through the engine. A decline needs a reason, which the old HR page does
 * not ask for, so it is sent to the Approval Center where the reason box is. Returns the rows, as the old
 * decision functions do.
 */
export async function decideLeaveThroughEngine({ table, groupId, status, hrNotes, approvedHours }) {
  const answer = ENGINE_ANSWER[status];
  if (answer === 'declined' && !String(hrNotes || '').trim()) {
    throw new Error('A decline needs a reason. Decline it from the Approval Center, where the reason is asked.');
  }
  await approvalService.answer({
    type: LEAVE_APPROVAL_TYPE[table],
    recordId: groupId,
    step: 'hr',
    answer,
    reason: hrNotes || null,
    detail: approvedHours != null ? { approved_hours: approvedHours } : {},
    // The page decides only what it saw waiting: a request someone answered since is refused (a stale page), not
    // undone and decided again.
    seenState: 'waiting',
  });
  return rowsOfGroup(table, groupId);
}

/** HR's undo, through the engine. Taking an answer back is recorded with a reason. */
export async function undoLeaveThroughEngine({ table, groupId, reason = 'Undone by HR' }) {
  await approvalService.takeBack({ type: LEAVE_APPROVAL_TYPE[table], recordId: groupId, step: 'hr', reason });
  return rowsOfGroup(table, groupId);
}

/** The department head's answer, through the engine. */
export async function decideHeadThroughEngine({ table, groupId, status, headNote }) {
  const answer = ENGINE_ANSWER[status];
  if (answer === 'declined' && !String(headNote || '').trim()) {
    throw new Error('A decline needs a reason.');
  }
  await approvalService.answer({
    type: LEAVE_APPROVAL_TYPE[table],
    recordId: groupId,
    step: 'head',
    answer,
    reason: headNote || null,
    seenState: 'waiting',
  });
  return rowsOfGroup(table, groupId);
}
