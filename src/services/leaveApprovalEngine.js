import { supabase } from '../lib/supabase';
import { approvalService } from './approvalService';

/**
 * Time off in the approval engine (#1523, #1529, spec #1508): the three leave types and the small bridge the
 * leave services use. The decision and undo on the HR page and the Offset modal hand the answer to the engine,
 * which does the module's work (the same decision functions, so the balances come out the same), records who and
 * why, and sends the notices. The engine is the only way to answer: the database refuses any other.
 */

/** The engine type of each leave table. */
export const LEAVE_APPROVAL_TYPE = {
  sil_leaves: 'sil_leave',
  lwop_leaves: 'lwop_leave',
  offset_leaves: 'offset_leave',
};

export const LEAVE_APPROVAL_TYPE_KEYS = Object.values(LEAVE_APPROVAL_TYPE);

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
