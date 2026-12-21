import { supabase } from '../lib/supabase';
import { fetchAllRows, fetchAllRowsIn } from '../lib/fetchAllRows';
import { systemAuditLogService } from './systemAuditLogService';
import { availableHoursForRequest, drawsOnBalance, pendingHoursByEmployee } from './leaveRules';

/**
 * Shared department-head approval stage for sil_leaves, offset_leaves and
 * overtime_requests (issue #137 and sub-issues #138-141).
 *
 * All three tables carry the same head_* columns (see migration
 * 20260908110000_department_head_approval_stage.sql):
 *   head_id, head_status ('PENDING'|'APPROVED'|'REJECTED'), head_note,
 *   head_decided_at, head_signature_version, hr_override
 *
 * so the decision and override paths are written once here instead of once
 * per table. Callers pass the table name and the column/value that scope the
 * request — a single row id for overtime_requests, a leave_group_id for the
 * grouped leave tables.
 */

const TABLE_NOTIFICATION_TYPE = {
  sil_leaves: 'SIL_LEAVE_HEAD_DECISION',
  lwop_leaves: 'LWOP_LEAVE_HEAD_DECISION',
  offset_leaves: 'OFFSET_LEAVE_HEAD_DECISION',
  overtime_requests: 'OVERTIME_HEAD_DECISION',
  undertime_requests: 'UNDERTIME_HEAD_DECISION',
};

const HEAD_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'];

/**
 * A request is cleared for HR to decide when the routed head has approved
 * it, or when HR has explicitly overridden the head stage. Every HR-facing
 * decision handler (handleOffsetLeaveDecision, handleSilLeaveDecision,
 * handleOvertimeDecision) must call this before writing an APPROVED-family
 * decision — it is the single place the #137 gating rule lives.
 */
export function assertHeadCleared(row, { action = 'decide this request' } = {}) {
  if (!row) throw new Error('Request not found.');
  const headStatus = row.head_status ?? 'APPROVED';
  const hrOverride = !!row.hr_override;
  if (headStatus === 'APPROVED' || hrOverride) return;
  throw new Error(
    `Cannot ${action}: the department head has not approved this request yet ` +
    `(head_status=${headStatus}). Use the HR override if this needs to proceed anyway.`
  );
}

/** Fetches the row(s) a caller means by (table, matchColumn, matchValue). */
async function fetchRows(table, matchColumn, matchValue) {
  const { data, error } = await supabase.from(table).select('*').eq(matchColumn, matchValue);
  if (error) throw new Error(error.message);
  if (!data || data.length === 0) throw new Error('Request not found.');
  return data;
}

/**
 * HR bypassing a missing or rejected head decision. Sets hr_override=true so
 * assertHeadCleared lets the HR decision through, and records who did it and
 * why for the audit trail — this is meant to be the exception, not the norm.
 */
export async function hrOverrideApprove({ table, matchColumn, matchValue, hrId, reason }) {
  if (!TABLE_NOTIFICATION_TYPE[table]) throw new Error(`Unsupported table: ${table}`);

  const rows = await fetchRows(table, matchColumn, matchValue);
  const employeeId = rows[0].employee_id;

  const { data: updatedRows, error } = await supabase
    .from(table)
    .update({ hr_override: true })
    .eq(matchColumn, matchValue)
    .select();

  if (error) throw new Error(error.message);

  systemAuditLogService.addApprovalEvent(
    table.toUpperCase(),
    matchValue,
    `HR overrode the department-head approval stage.${reason ? ` Reason: ${reason}` : ''}`,
    { event: 'HEAD_OVERRIDE', employeeId, reason: reason || null },
    hrId,
  ).catch(console.error);

  return updatedRows;
}

/**
 * Everything routed to `headId` still waiting on their decision (and not withdrawn), across all
 * three request types — the Approval Center queue reads this instead of
 * hitting sil/offset/overtime services separately and merging client-side.
 */
export async function getPendingForHead(headId, { all = false } = {}) {
  if (!headId) return [];

  // Super admins review every head's queue; everyone else only their own.
  const routedTo = (query) => (all ? query : query.eq('head_id', headId));

  // Every pending row, page by page: a range leave is one row a day, so the all-heads
  // queue passes the 1000 rows the API returns per call.
  const pending = (table, employeeSelect) =>
    fetchAllRows(() =>
      routedTo(supabase.from(table).select(`*, employee:employees!${table}_employee_id_fkey(${employeeSelect})`))
        .eq('head_status', 'PENDING')
        .eq('status', 'PENDING')
        .order('date', { ascending: true })
        .order('id', { ascending: true }),
    );
  const person = 'id, name, role, department, sub_department, avatar_path';
  const [sil, lwop, offset, overtime, undertime] = await Promise.all([
    pending('sil_leaves', `${person}, sil_hours_balance`),
    pending('lwop_leaves', person),
    pending('offset_leaves', `${person}, offset_hours_balance`),
    pending('overtime_requests', person),
    pending('undertime_requests', person),
  ]).catch((error) => {
    throw new Error(error.message);
  });

  const rows = [
    ...sil.map((r) => ({ ...r, requestType: 'SIL', table: 'sil_leaves', matchColumn: 'leave_group_id', matchValue: r.leave_group_id })),
    ...lwop.map((r) => ({ ...r, requestType: 'LWOP', table: 'lwop_leaves', matchColumn: 'leave_group_id', matchValue: r.leave_group_id })),
    ...offset.map((r) => ({ ...r, requestType: 'OFFSET', table: 'offset_leaves', matchColumn: 'leave_group_id', matchValue: r.leave_group_id })),
    ...overtime.map((r) => ({ ...r, requestType: 'OVERTIME', table: 'overtime_requests', matchColumn: 'id', matchValue: r.id })),
    ...undertime.map((r) => ({ ...r, requestType: 'UNDERTIME', table: 'undertime_requests', matchColumn: 'id', matchValue: r.id })),
  ];
  return withBalanceFigures(rows);
}

/**
 * Adds `availableHours` (what the employee has left once every pending SIL /
 * Offset application is counted, this one included, the same figure the HR
 * list shows) and `requestHours` (the whole leave group's hours) to SIL and
 * Offset rows, so the Approval Center panel can show Available / After this.
 */
async function withBalanceFigures(rows) {
  const balanceRows = rows.filter((r) => drawsOnBalance(r.requestType));
  if (balanceRows.length === 0) return rows;

  const ids = [...new Set(balanceRows.map((r) => r.employee_id))];
  const pendingOf = async (table, type) => {
    if (!balanceRows.some((r) => r.requestType === type)) return [];
    // Chunks of ids, each read page by page: hundreds of filers pass the address limit,
    // and their pending days pass the 1000-row cap, which left hours out of "Available".
    const data = await fetchAllRowsIn(ids, (chunk) =>
      supabase.from(table).select('id, employee_id, hours').in('employee_id', chunk).eq('status', 'PENDING').order('id'),
    ).catch((error) => {
      throw new Error(error.message);
    });
    return data.map((r) => ({ ...r, type }));
  };
  const [silPending, offsetPending] = await Promise.all([pendingOf('sil_leaves', 'SIL'), pendingOf('offset_leaves', 'OFFSET')]);
  const totals = pendingHoursByEmployee([...silPending, ...offsetPending]);

  const groupHours = new Map();
  for (const r of balanceRows) {
    const key = `${r.table}:${r.matchValue ?? r.id}`;
    groupHours.set(key, (groupHours.get(key) || 0) + parseFloat(r.hours || 0));
  }

  return rows.map((r) => {
    if (!drawsOnBalance(r.requestType)) return r;
    return {
      ...r,
      availableHours: availableHoursForRequest(r, totals),
      requestHours: groupHours.get(`${r.table}:${r.matchValue ?? r.id}`),
    };
  });
}


export const headApprovalService = { hrOverrideApprove, assertHeadCleared, getPendingForHead };
