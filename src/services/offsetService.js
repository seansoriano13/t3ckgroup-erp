import { supabase } from '../lib/supabase';
import { fetchAllRows, withWholeLeaveGroups } from '../lib/fetchAllRows';
import { decideLeaveThroughEngine, undoLeaveThroughEngine } from './leaveApprovalEngine';
import { decideTimeOffRowThroughEngine, undoTimeOffRowThroughEngine } from './timeOffRowApprovalEngine';
import { notificationService } from './notificationService';
import { systemAuditLogService } from './systemAuditLogService';
import { deriveHours, describeLeaveRange, formatWindow, shiftDay, windowOnTimeline } from '../utils/time';
import { generateApplicationHash } from '../utils/formHashes';
import { mealBreakService } from './mealBreakService';
import { manilaToday } from '../lib/manilaDate';
import { netHoursAfterMealBreak } from '../utils/mealBreak';
import { assertNotWeekend, applyLunchDeduction, deriveLeaveHours, deriveUndertimeHours, assertWithinAvailableBalance } from './leaveRules';

/**
 * Keeps only usable descriptors (a link, or a private-bucket path), and stores null rather than an
 * empty array so "no attachments" reads the same on old and new rows.
 */
export function cleanAttachments(attachments) {
  const files = (attachments || []).filter((a) => a?.url || a?.path);
  return files.length > 0 ? files : null;
}

async function fetchApplicationStamp(employeeId) {
  const { data } = await supabase.from('employees').select('signature_path, company_id').eq('id', employeeId).single();
  return { signaturePath: data?.signature_path || null, companyId: data?.company_id || null };
}

/**
 * Computes the application hash, the employee's signature stamp, and copies
 * their company (issue #142) — all shared by every apply path (overtime,
 * single-day and range offset/SIL). The company is read here, once, at
 * submission and never re-read afterward: it is stamped onto the record so a
 * later transfer never rewrites an already-filed form.
 */
export async function stampApplication({ employeeId, categoryId, dates, totalHours, reason }) {
  const { signaturePath, companyId } = await fetchApplicationStamp(employeeId);
  const applicationHash = await generateApplicationHash({ employeeId, categoryId, dates, totalHours, reason });
  const now = new Date().toISOString();

  return {
    applicationHash,
    employeeSignatureVersion: signaturePath,
    employeeSignatureTimestamp: signaturePath ? now : null,
    companyId,
  };
}

// A department head decline sets head_status only; status stays PENDING until HR acts,
// so a head-declined request must not hold its window or date.
//
// A day filed as part of a multi-day range has no window, so it holds the whole
// date: a leave or undertime window that lands on it is refused. Overtime passes
// `fullDayBlocks: false`, because it is worked outside the leave's hours.
//
// An overnight window (e.g. 22:00-02:00) runs into the next day, so the day
// before and the day after are read too and every window is placed on one
// timeline before comparing.
export async function checkOverlap(employeeId, date, startTime, endTime, { fullDayBlocks = true } = {}) {
  const prevDay = shiftDay(date, -1);
  const nextDay = shiftDay(date, 1);
  const days = [prevDay, date, nextDay];
  const active = (q) => q.eq('employee_id', employeeId).in('date', days).not('status', 'in', '("REJECTED","CANCELLED")').or('head_status.neq.REJECTED,hr_override.eq.true');
  const [ot, offset, sil, lwop, undertime] = await Promise.all([
    active(supabase.from('overtime_requests').select('date, start_time, end_time')),
    active(supabase.from('offset_leaves').select('date, start_time, end_time')),
    active(supabase.from('sil_leaves').select('date, start_time, end_time')),
    active(supabase.from('lwop_leaves').select('date, start_time, end_time')),
    // Undertime carries no single start/end pair — the window that actually
    // occupied the employee's day is the actual (worked) window, not the
    // original schedule, so that's what's compared here.
    active(supabase.from('undertime_requests').select('date, actual_start_time, actual_end_time')),
  ]);

  const allExisting = [
    ...(ot.data || []),
    ...(offset.data || []),
    ...(sil.data || []),
    ...(lwop.data || []),
    ...(undertime.data || []).map((r) => ({ date: r.date, start_time: r.actual_start_time, end_time: r.actual_end_time })),
  ];

  if (fullDayBlocks && allExisting.some((r) => r.date === date && (!r.start_time || !r.end_time))) {
    throw new Error(`A full-day application already exists on ${date}.`);
  }

  const offsetOf = { [prevDay]: -1, [date]: 0, [nextDay]: 1 };
  const mine = windowOnTimeline(startTime, endTime, 0);
  if (!mine) return;

  const clashes = allExisting.some((r) => {
    if (!r.start_time || !r.end_time || !(r.date in offsetOf)) return false;
    const theirs = windowOnTimeline(r.start_time, r.end_time, offsetOf[r.date]);
    return theirs && Math.max(mine.start, theirs.start) < Math.min(mine.end, theirs.end);
  });

  if (clashes) {
    throw new Error('This time window overlaps with an existing application on this date.');
  }
}

/**
 * A full-day range application (see `applyOffsetLeaveRange` / `applySilLeaveRange`)
 * carries no time window, so `checkOverlap`'s window comparison can't tell whether
 * it collides with something else on the same date. Without a window to compare,
 * any other active application on that date is treated as a conflict.
 */
/**
 * Hours the employee has already committed to offset leaves still awaiting
 * an HR decision — the piece of "available" (issue #106) that the raw
 * `offset_hours_balance` column doesn't know about, since nothing is
 * deducted from it until approval.
 */
// Head-declined leaves stay PENDING until HR acts but no longer claim the balance.
export async function getPendingOffsetHours(employeeId) {
  const { data, error } = await supabase
    .from('offset_leaves')
    .select('hours')
    .eq('employee_id', employeeId)
    .eq('status', 'PENDING')
    .or('head_status.neq.REJECTED,hr_override.eq.true');

  if (error) throw new Error(error.message);
  return (data || []).reduce((sum, row) => sum + parseFloat(row.hours || 0), 0);
}

export async function checkDateTaken(employeeId, date) {
  const [ot, offset, sil, lwop, undertime] = await Promise.all([
    supabase.from('overtime_requests').select('id').eq('employee_id', employeeId).eq('date', date).not('status', 'in', '("REJECTED","CANCELLED")').or('head_status.neq.REJECTED,hr_override.eq.true'),
    supabase.from('offset_leaves').select('id').eq('employee_id', employeeId).eq('date', date).not('status', 'in', '("REJECTED","CANCELLED")').or('head_status.neq.REJECTED,hr_override.eq.true'),
    supabase.from('sil_leaves').select('id').eq('employee_id', employeeId).eq('date', date).not('status', 'in', '("REJECTED","CANCELLED")').or('head_status.neq.REJECTED,hr_override.eq.true'),
    supabase.from('lwop_leaves').select('id').eq('employee_id', employeeId).eq('date', date).not('status', 'in', '("REJECTED","CANCELLED")').or('head_status.neq.REJECTED,hr_override.eq.true'),
    supabase.from('undertime_requests').select('id').eq('employee_id', employeeId).eq('date', date).not('status', 'in', '("REJECTED","CANCELLED")').or('head_status.neq.REJECTED,hr_override.eq.true'),
  ]);

  if ([...(ot.data || []), ...(offset.data || []), ...(sil.data || []), ...(lwop.data || []), ...(undertime.data || [])].length > 0) {
    throw new Error(`An application already exists on ${date}.`);
  }
}

export const offsetService = {
  /**
   * Apply for Overtime (Employee)
   */
  async applyOvertime({ employeeId, date, startTime, endTime, reason, categoryId, employeeName, attachments = [], headId }) {
    await mealBreakService.refresh();
    const parsedHours = netHoursAfterMealBreak(deriveHours(startTime, endTime, true), startTime, endTime);
    if (parsedHours <= 0) {
      throw new Error('Please enter a valid time window.');
    }

    if (!reason || reason.trim() === '') {
      throw new Error('Please provide a reason for the overtime request.');
    }

    await checkOverlap(employeeId, date, startTime, endTime, { fullDayBlocks: false });

    const { applicationHash, employeeSignatureVersion, employeeSignatureTimestamp, companyId } = await stampApplication({
      employeeId,
      categoryId,
      dates: [date],
      totalHours: parsedHours,
      reason,
    });

    const { data, error } = await supabase
      .from('overtime_requests')
      .insert([
        {
          employee_id: employeeId,
          date,
          start_time: startTime,
          end_time: endTime,
          hours: parsedHours,
          reason,
          category_id: categoryId || null,
          status: 'PENDING',
          attachments: cleanAttachments(attachments),
          application_hash: applicationHash,
          employee_signature_version: employeeSignatureVersion,
          employee_signature_timestamp: employeeSignatureTimestamp,
          head_id: headId || null,
          head_status: headId ? 'PENDING' : 'APPROVED',
          company_id: companyId,
        },
      ])
      .select()
      .single();

    if (error) throw new Error(error.message);

    systemAuditLogService.addSystemEvent(
      'OVERTIME',
      data.id,
      `${employeeName || 'An employee'} applied for ${parsedHours} hrs of overtime (${formatWindow(startTime, endTime)}) on ${date}.`,
      { event: 'OVERTIME_APPLIED', employeeId },
      employeeId,
    ).catch(console.error);

    return data;
  },

  /**
   * Apply for Offset (Employee)
   */
  async applyOffsetLeave({ employeeId, date, startTime, endTime, reason, categoryId, employeeName, attachments = [], headId }) {
    await mealBreakService.refresh();
    const parsedHours = deriveLeaveHours(startTime, endTime);
    if (parsedHours <= 0) {
      throw new Error('Please enter a valid time window.');
    }

    if (!reason || reason.trim() === '') {
      throw new Error('Please provide a reason for the Offset.');
    }

    await checkOverlap(employeeId, date, startTime, endTime);

    assertNotWeekend(date);

    // Check Employee Balance
    const { data: emp, error: empErr } = await supabase
      .from('employees')
      .select('offset_hours_balance')
      .eq('id', employeeId)
      .single();

    if (empErr) throw new Error(empErr.message);

    const currentBalance = parseFloat(emp.offset_hours_balance || 0);
    const pendingHours = await getPendingOffsetHours(employeeId);
    assertWithinAvailableBalance({ currentBalance, pendingHours, requestedHours: parsedHours, leaveTypeLabel: 'offset' });

    const { applicationHash, employeeSignatureVersion, employeeSignatureTimestamp, companyId } = await stampApplication({
      employeeId,
      categoryId,
      dates: [date],
      totalHours: parsedHours,
      reason,
    });

    const { data, error } = await supabase
      .from('offset_leaves')
      .insert([
        {
          employee_id: employeeId,
          date,
          start_time: startTime,
          end_time: endTime,
          hours: parsedHours,
          reason,
          category_id: categoryId || null,
          status: 'PENDING',
          attachments: cleanAttachments(attachments),
          application_hash: applicationHash,
          employee_signature_version: employeeSignatureVersion,
          employee_signature_timestamp: employeeSignatureTimestamp,
          head_id: headId || null,
          head_status: headId ? 'PENDING' : 'APPROVED',
          company_id: companyId,
        },
      ])
      .select()
      .single();

    if (error) throw new Error(error.message);

    systemAuditLogService.addSystemEvent(
      'OFFSET_LEAVE',
      data.id,
      `${employeeName || 'An employee'} applied for ${parsedHours} hrs Offset (${formatWindow(startTime, endTime)}) on ${date}.`,
      { event: 'OFFSET_LEAVE_APPLIED', employeeId },
      employeeId,
    ).catch(console.error);

    return data;
  },

  /**
   * Apply for Offset across a date range (Employee).
   *
   * Writes one row per day under a shared `leave_group_id` rather than a
   * single row with an end date, so the calendar and month-boundary date
   * queries — which both assume one row is one day — keep working unchanged.
   * `days` is `[{ date, hours }]`; the caller (the apply form) is responsible
   * for defaulting each day to 8 hours and letting HR-visible edits narrow a
   * half-day inside the range.
   */
  async applyOffsetLeaveRange({ employeeId, days, reason, categoryId, employeeName, attachments = [], headId }) {
    // HR's meal windows decide each day's net hours, as on a single day.
    await mealBreakService.refresh();
    if (!Array.isArray(days) || days.length === 0) {
      throw new Error('Please select at least one day.');
    }
    if (!reason || reason.trim() === '') {
      throw new Error('Please provide a reason for the Offset.');
    }

    const seenDates = new Set();
    const normalizedDays = days
      .map((day) => {
        if (seenDates.has(day.date)) throw new Error(`${day.date} was listed more than once.`);
        seenDates.add(day.date);

        const rawHours = parseFloat(day.hours ?? 8);
        if (!(rawHours > 0)) throw new Error(`Hours for ${day.date} must be greater than zero.`);

        assertNotWeekend(day.date, day.date);

        return { date: day.date, hours: applyLunchDeduction(rawHours) };
      })
      .sort((a, b) => a.date.localeCompare(b.date));

    for (const day of normalizedDays) {
      await checkDateTaken(employeeId, day.date);
    }

    const totalHours = normalizedDays.reduce((sum, day) => sum + day.hours, 0);

    const { data: emp, error: empErr } = await supabase
      .from('employees')
      .select('offset_hours_balance')
      .eq('id', employeeId)
      .single();

    if (empErr) throw new Error(empErr.message);

    const currentBalance = parseFloat(emp.offset_hours_balance || 0);
    const pendingHours = await getPendingOffsetHours(employeeId);
    assertWithinAvailableBalance({ currentBalance, pendingHours, requestedHours: totalHours, leaveTypeLabel: 'offset' });

    const leaveGroupId = crypto.randomUUID();
    const cleanedAttachments = cleanAttachments(attachments);

    const { applicationHash, employeeSignatureVersion, employeeSignatureTimestamp, companyId } = await stampApplication({
      employeeId,
      categoryId,
      dates: normalizedDays.map((d) => d.date),
      totalHours,
      reason,
    });

    const { data, error } = await supabase
      .from('offset_leaves')
      .insert(normalizedDays.map((day) => ({
        employee_id: employeeId,
        date: day.date,
        hours: day.hours,
        reason,
        category_id: categoryId || null,
        status: 'PENDING',
        attachments: cleanedAttachments,
        leave_group_id: leaveGroupId,
        application_hash: applicationHash,
        employee_signature_version: employeeSignatureVersion,
        employee_signature_timestamp: employeeSignatureTimestamp,
        head_id: headId || null,
        head_status: headId ? 'PENDING' : 'APPROVED',
        company_id: companyId,
      })))
      .select();

    if (error) throw new Error(error.message);

    const rangeLabel = normalizedDays.length > 1
      ? `${normalizedDays[0].date} to ${normalizedDays[normalizedDays.length - 1].date} (${normalizedDays.length} days)`
      : normalizedDays[0].date;

    systemAuditLogService.addSystemEvent(
      'OFFSET_LEAVE',
      leaveGroupId,
      `${employeeName || 'An employee'} applied for ${totalHours} hrs Offset (${rangeLabel}).`,
      { event: 'OFFSET_LEAVE_APPLIED', employeeId, leaveGroupId },
      employeeId,
    ).catch(console.error);

    return data;
  },

  /**
   * Get employee's own overtime requests
   */
  async getMyOvertimeRequests(employeeId, startDate = null, endDate = null) {
    let query = supabase
      .from('overtime_requests')
      .select(`
        *,
        category:hr_leave_categories(label),
        head:employees!overtime_requests_head_id_fkey(id, name)
      `)
      .eq('employee_id', employeeId)
      .order('created_at', { ascending: false });

    if (startDate) query = query.gte('date', startDate);
    if (endDate) query = query.lt('date', endDate);

    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return data || [];
  },

  /**
   * Get employee's own pending overtime requests (dateless)
   */
  async getMyPendingOvertimeRequests(employeeId) {
    const { data, error } = await supabase
      .from('overtime_requests')
      .select(`
        *,
        category:hr_leave_categories(label),
        head:employees!overtime_requests_head_id_fkey(id, name)
      `)
      .eq('employee_id', employeeId)
      .eq('status', 'PENDING')
      .order('date', { ascending: true }); // Ordered by date ascending for the queue

    if (error) throw new Error(error.message);
    return data || [];
  },

  /**
   * Get employee's own offset leave applications
   */
  async getMyOffsetLeaves(employeeId, startDate = null, endDate = null) {
    const base = () =>
      supabase
        .from('offset_leaves')
        .select(`
          *,
          category:hr_leave_categories(label),
          head:employees!offset_leaves_head_id_fkey(id, name)
        `)
        .eq('employee_id', employeeId);
    // Every page, and a range that crosses the month's edge keeps all of its days (the HR page
    // already did this): a leave from the 30th to the 2nd showed only its in-month days.
    try {
      const rows = await fetchAllRows(() => {
        let query = base().order('created_at', { ascending: false }).order('id', { ascending: true });
        if (startDate) query = query.gte('date', startDate);
        if (endDate) query = query.lt('date', endDate);
        return query;
      });
      return startDate || endDate ? await withWholeLeaveGroups(rows, base) : rows;
    } catch (error) {
      throw new Error(error.message);
    }
  },

  /**
   * Get employee's own pending offset leaves (dateless)
   */
  async getMyPendingOffsetLeaves(employeeId) {
    const { data, error } = await supabase
      .from('offset_leaves')
      .select(`
        *,
        category:hr_leave_categories(label),
        head:employees!offset_leaves_head_id_fkey(id, name)
      `)
      .eq('employee_id', employeeId)
      .eq('status', 'PENDING')
      .order('date', { ascending: true });

    if (error) throw new Error(error.message);
    return data || [];
  },

  /**
   * Fetch all overtime requests (HR)
   */
  async getAllOvertimeRequests(startDate = null, endDate = null) {
    // Read in pages: the server stops a list at 1,000 rows without an error,
    // so a quarter or a year of requests came back cut short.
    return fetchAllRows(() => {
      let query = supabase
        .from('overtime_requests')
        .select(`
          *,
          employee:employees!overtime_requests_employee_id_fkey(id, name, role, department, sub_department, employment_status, avatar_path, offset_hours_balance, signature_path),
          hr:employees!overtime_requests_hr_processed_by_fkey(id, name, signature_path),
          head:employees!overtime_requests_head_id_fkey(id, name, signature_path),
          category:hr_leave_categories(label),
          company:companies(id, name)
        `)
        .order('created_at', { ascending: false })
        .order('id', { ascending: true });

      if (startDate) query = query.gte('date', startDate);
      if (endDate) query = query.lt('date', endDate);
      return query;
    }).catch((error) => {
      throw new Error(error.message);
    });
  },

  /**
   * Fetch all pending overtime requests across all time (HR)
   */
  async getAllPendingOvertimeRequests() {
    // Every page: a range leave is one row a day, so HR's pending list passes 1,000 rows.
    return fetchAllRows(() =>
      supabase
        .from('overtime_requests')
        .select(`
          *,
          employee:employees!overtime_requests_employee_id_fkey(id, name, role, department, sub_department, employment_status, avatar_path, offset_hours_balance),
          category:hr_leave_categories(label),
          company:companies(id, name)
        `)
        .eq('status', 'PENDING')
        .or('head_status.eq.APPROVED,hr_override.eq.true')
        .order('date', { ascending: true })
        .order('id', { ascending: true }),
    ).catch((error) => {
      throw new Error(error.message);
    });
  },

  /**
   * Fetch all offset leave applications (HR)
   * Also used by all employees to view the calendar (RLS allows viewing APPROVED leaves)
   */
  async getAllOffsetLeaves(startDate = null, endDate = null) {
    const base = () => supabase.from('offset_leaves').select(`
          *,
          employee:employees!offset_leaves_employee_id_fkey(id, name, role, department, sub_department, employment_status, avatar_path, offset_hours_balance, signature_path),
          hr:employees!offset_leaves_hr_processed_by_fkey(id, name, signature_path),
          head:employees!offset_leaves_head_id_fkey(id, name, signature_path),
          category:hr_leave_categories(label),
          company:companies(id, name)
        `);
    // Read in pages: the server stops a list at 1,000 rows without an error,
    // so a quarter or a year of requests came back cut short.
    try {
      const rows = await fetchAllRows(() => {
        let query = base()
          .order('created_at', { ascending: false })
          .order('id', { ascending: true });

        if (startDate) query = query.gte('date', startDate);
        if (endDate) query = query.lt('date', endDate);
        return query;
      });
      // A range that crosses the period's edge keeps all of its days.
      return startDate || endDate ? await withWholeLeaveGroups(rows, base) : rows;
    } catch (error) {
      throw new Error(error.message);
    }
  },

  /**
   * Fetch all pending offset leaves across all time (HR)
   */
  async getAllPendingOffsetLeaves() {
    // Every page: a range leave is one row a day, so HR's pending list passes 1,000 rows.
    return fetchAllRows(() =>
      supabase
        .from('offset_leaves')
        .select(`
          *,
          employee:employees!offset_leaves_employee_id_fkey(id, name, role, department, sub_department, employment_status, avatar_path, offset_hours_balance),
          category:hr_leave_categories(label),
          company:companies(id, name)
        `)
        .eq('status', 'PENDING')
        .or('head_status.eq.APPROVED,hr_override.eq.true')
        .order('date', { ascending: true })
        .order('id', { ascending: true }),
    ).catch((error) => {
      throw new Error(error.message);
    });
  },

  /**
   * Hours already committed to the employee's own pending offset leaves —
   * exposed for the apply forms and pending queue to compute "available"
   * (issue #106) the same way the apply-time check does.
   */
  getPendingOffsetHours,

  /**
   * Fetch employee balances overview
   */
  async getEmployeeOffsetBalances() {
    const { data, error } = await supabase
      .from('employees')
      .select('id, name, department, sub_department, offset_hours_balance, avatar_path, company:companies(id, name)')
      .neq('is_deleted', true)
      .order('name', { ascending: true });

    if (error) throw new Error(error.message);
    return data || [];
  },

  /**
   * HR Decision on Overtime Request ('APPROVED_PAID', 'APPROVED_OFFSET', 'REJECTED')
   * `approvedHours` defaults to the requested hours and is what gets credited.
   *
   * Answered through the approval engine (#1524, #1529). The engine runs
   * `decide_overtime_request` inside its own transaction, so the row update,
   * the balance credit, the approval stamp and the department-head gate land
   * together (ADR 0013), and nobody can call that function directly any more.
   */
  async handleOvertimeDecision({ requestId, status, approvedHours, hrNotes }) {
    return decideTimeOffRowThroughEngine({ table: 'overtime_requests', requestId, status, approvedHours: status === 'REJECTED' ? null : approvedHours, hrNotes });
  },

  /**
   * Undo HR Overtime Decision
   * - Reverts the status to PENDING
   * - Refunds (deducts) the hours if they were APPROVED_OFFSET, refusing
   *   outright rather than clamping at zero if the credited hours have
   *   already been spent elsewhere (issue #108) — clamping would silently
   *   invent hours the employee never gave back.
   * - Clears every trace of the decision being undone, `hr_processed_by`
   *   included, so a PENDING record never still names who decided it.
   *
   * Taken back through the engine, which runs `undo_overtime_decision`
   * (ADR 0013): the balance check and the row revert happen together.
   */
  async undoOvertimeDecision({ requestId, seenStatus = null }) {
    return undoTimeOffRowThroughEngine({ table: 'overtime_requests', requestId, seenStatus });
  },

  /**
   * HR Decision on an Offset Leave group ('APPROVED', 'REJECTED').
   *
   * Acts on every day-row sharing `groupId` — a single-day application is a
   * group of one, so this is the only decision path callers need.
   *
   * The day-rows, the balance deduction, and the approval hash/HR-signature
   * stamp all happen inside one Postgres function
   * (`decide_offset_leave_decision`, ADR 0013), which only the approval
   * engine calls (#1529). The group moving as one unit is no longer a claim about the
   * order two writes are issued in — the function holds every day-row and the
   * employee row locked while it works, so the group can never be observed
   * half-decided and two officers deciding for one employee cannot race each
   * other into losing a balance movement.
   *
   * `approvedHours` (#328) is the group total HR approves — defaults to the
   * requested total and may go over it (HR decides; the balance is the only
   * ceiling). The function spreads it across the
   * day-rows' `approved_hours` and spends exactly that.
   */
  async handleOffsetLeaveDecision({ groupId, status, approvedHours, hrNotes }) {
    return decideLeaveThroughEngine({ table: 'offset_leaves', groupId, status, hrNotes, approvedHours: status === 'APPROVED' ? approvedHours : null });
  },

  /**
   * Undo HR's decision on an Offset Leave group.
   * - Reverts every day-row in the group to PENDING
   * - Refunds (adds) the group's total hours if it was APPROVED
   *
   * See `undo_offset_leave_decision` (atomic-offset-leave migration, ADR 0013)
   * for where the revert and the refund now happen together. Unlike overtime's
   * undo, the refund here is an addition, so there is no "already spent" case
   * to refuse.
   */
  async undoOffsetLeaveDecision({ groupId }) {
    return undoLeaveThroughEngine({ table: 'offset_leaves', groupId });
  },

  /**
   * Withdraw Overtime Request (Employee)
   */
  async withdrawOvertimeRequest({ requestId, employeeId }) {
    const { data: request, error: reqErr } = await supabase
      .from('overtime_requests')
      .select('*')
      .eq('id', requestId)
      .single();

    if (reqErr) throw new Error(reqErr.message);
    if (request.employee_id !== employeeId) throw new Error('Unauthorized');
    if (request.status !== 'PENDING') throw new Error('Only pending requests can be withdrawn.');

    // The write repeats the PENDING check so an HR decision landing between
    // the read above and this update can never be overwritten: the update
    // then matches no rows instead of clobbering an approval (and its
    // balance credit) with a blind CANCELLED status.
    const { data, error } = await supabase
      .from('overtime_requests')
      .update({
        status: 'CANCELLED',
        updated_at: new Date().toISOString(),
      })
      .eq('id', requestId)
      .eq('status', 'PENDING')
      .select();

    if (error) throw new Error(error.message);
    if (!data || data.length === 0) {
      throw new Error('This request was just decided by HR and can no longer be withdrawn.');
    }

    systemAuditLogService.addSystemEvent(
      'OVERTIME',
      requestId,
      `Overtime request for ${request.date} was withdrawn by the employee.`,
      { event: 'OVERTIME_WITHDRAWN', employeeId },
      employeeId,
    ).catch(console.error);

    return data[0];
  },

  /**
   * Withdraw Offset Leave (Employee).
   *
   * Operates on the whole leave_group_id, not just the clicked row, mirroring
   * handleOffsetLeaveDecision's group-atomic pattern — a date-range leave is
   * withdrawn and refunded as one group, never partially.
   *
   * `withdraw_offset_leave` (atomic-offset-leave migration) reads the group's
   * status under the same lock it writes through, which is what stops an HR
   * approval landing mid-withdraw from leaving a CANCELLED leave with its
   * hours still deducted.
   */
  async withdrawOffsetLeave({ leaveId, employeeId }) {
    const { data: result, error } = await supabase.rpc('withdraw_offset_leave', {
      p_leave_id: leaveId,
      p_employee_id: employeeId,
    });

    if (error) throw new Error(error.message);

    const { rows: updatedRows, group_id: groupId, total_hours: totalHours, previous_status: previousStatus } = result;
    const dateLabel = describeLeaveRange(result.dates);

    // Notify HR that the employee withdrew a leave HR had already approved —
    // the balance has moved back, and HR may need to know why.
    if (previousStatus === 'APPROVED') {
      notificationService.broadcastToRole(['HR', 'SUPER_ADMIN'], {
        sender_id: employeeId,
        type: 'OFFSET_LEAVE_DECISION',
        title: 'Approved Leave Withdrawn',
        message: `An employee withdrew their approved Offset for ${totalHours} hrs (${dateLabel}).`,
        reference_id: groupId,
      });
    }

    systemAuditLogService.addSystemEvent(
      'OFFSET_LEAVE',
      groupId,
      `Offset for ${dateLabel} was withdrawn by the employee.`,
      { event: 'OFFSET_LEAVE_WITHDRAWN', employeeId, leaveGroupId: groupId },
      employeeId,
    ).catch(console.error);

    return updatedRows;
  },

  /**
   * Stamp a printed batch's offset leaves as printed (Document Center).
   * Informational only — never blocks a later reprint. Operates on the whole
   * leave_group_id when the record is part of a range, mirroring every other
   * group-atomic mutation in this file.
   */
  async markOffsetLeavesPrinted({ id, groupId, hrId }) {
    const query = supabase
      .from('offset_leaves')
      .update({ printed_at: new Date().toISOString(), printed_by: hrId });

    const { error } = groupId ? await query.eq('leave_group_id', groupId) : await query.eq('id', id);
    if (error) throw new Error(error.message);
  },

  /**
   * Stamp a printed batch's overtime requests as printed (Document Center).
   * Overtime requests are never grouped, so this is always a single-id
   * update, unlike the leave-side stamp above.
   */
  async markOvertimeRequestsPrinted({ id, hrId }) {
    const { error } = await supabase
      .from('overtime_requests')
      .update({ printed_at: new Date().toISOString(), printed_by: hrId })
      .eq('id', id);
    if (error) throw new Error(error.message);
  },

  /**
   * Apply for Undertime (Employee) — issue #147. Modeled directly on
   * applyOvertime, with two differences: the hours figure is the shortfall
   * between the scheduled ("original") window and what was actually worked
   * ("actual"), via `deriveUndertimeHours`, and — like every leave
   * application — a weekend date is refused outright (overtime allows one;
   * you cannot fall short of a shift that was never scheduled).
   */
  async applyUndertime({
    employeeId,
    date,
    originalStartTime,
    originalEndTime,
    actualStartTime,
    actualEndTime,
    reason,
    categoryId,
    employeeName,
    attachments = [],
    headId,
  }) {
    await mealBreakService.refresh();
    assertNotWeekend(date);

    const parsedHours = deriveUndertimeHours(
      { startTime: originalStartTime, endTime: originalEndTime },
      { startTime: actualStartTime, endTime: actualEndTime },
    );
    if (!(parsedHours > 0)) {
      throw new Error('Please enter a valid time window — the actual window must be shorter than the original schedule.');
    }

    if (!reason || reason.trim() === '') {
      throw new Error('Please provide a purpose for the undertime request.');
    }

    await checkOverlap(employeeId, date, actualStartTime, actualEndTime);

    const { applicationHash, employeeSignatureVersion, employeeSignatureTimestamp, companyId } = await stampApplication({
      employeeId,
      categoryId,
      dates: [date],
      totalHours: parsedHours,
      reason,
    });

    const { data, error } = await supabase
      .from('undertime_requests')
      .insert([
        {
          employee_id: employeeId,
          date,
          original_start_time: originalStartTime,
          original_end_time: originalEndTime,
          actual_start_time: actualStartTime,
          actual_end_time: actualEndTime,
          hours: parsedHours,
          reason,
          category_id: categoryId || null,
          status: 'PENDING',
          attachments: cleanAttachments(attachments),
          application_hash: applicationHash,
          employee_signature_version: employeeSignatureVersion,
          employee_signature_timestamp: employeeSignatureTimestamp,
          head_id: headId || null,
          head_status: headId ? 'PENDING' : 'APPROVED',
          company_id: companyId,
        },
      ])
      .select()
      .single();

    if (error) throw new Error(error.message);

    systemAuditLogService.addSystemEvent(
      'UNDERTIME',
      data.id,
      `${employeeName || 'An employee'} filed ${parsedHours} hrs of undertime on ${date}.`,
      { event: 'UNDERTIME_APPLIED', employeeId },
      employeeId,
    ).catch(console.error);

    return data;
  },

  /**
   * Get employee's own undertime requests
   */
  async getMyUndertimeRequests(employeeId, startDate = null, endDate = null) {
    let query = supabase
      .from('undertime_requests')
      .select(`
        *,
        category:hr_leave_categories(label),
        head:employees!undertime_requests_head_id_fkey(id, name)
      `)
      .eq('employee_id', employeeId)
      .order('created_at', { ascending: false });

    if (startDate) query = query.gte('date', startDate);
    if (endDate) query = query.lt('date', endDate);

    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return data || [];
  },

  /**
   * Get employee's own pending undertime requests (dateless)
   */
  async getMyPendingUndertimeRequests(employeeId) {
    const { data, error } = await supabase
      .from('undertime_requests')
      .select(`
        *,
        category:hr_leave_categories(label),
        head:employees!undertime_requests_head_id_fkey(id, name)
      `)
      .eq('employee_id', employeeId)
      .eq('status', 'PENDING')
      .order('date', { ascending: true });

    if (error) throw new Error(error.message);
    return data || [];
  },

  /**
   * Fetch all undertime requests (HR)
   */
  async getAllUndertimeRequests(startDate = null, endDate = null) {
    // Read in pages: the server stops a list at 1,000 rows without an error,
    // so a quarter or a year of requests came back cut short.
    return fetchAllRows(() => {
      let query = supabase
        .from('undertime_requests')
        .select(`
          *,
          employee:employees!undertime_requests_employee_id_fkey(id, name, role, department, sub_department, employment_status, avatar_path, signature_path),
          hr:employees!undertime_requests_hr_processed_by_fkey(id, name, signature_path),
          head:employees!undertime_requests_head_id_fkey(id, name, signature_path),
          category:hr_leave_categories(label),
          company:companies(id, name)
        `)
        .order('created_at', { ascending: false })
        .order('id', { ascending: true });

      if (startDate) query = query.gte('date', startDate);
      if (endDate) query = query.lt('date', endDate);
      return query;
    }).catch((error) => {
      throw new Error(error.message);
    });
  },

  /**
   * Fetch all pending undertime requests across all time (HR)
   */
  async getAllPendingUndertimeRequests() {
    // Every page: a range leave is one row a day, so HR's pending list passes 1,000 rows.
    return fetchAllRows(() =>
      supabase
        .from('undertime_requests')
        .select(`
          *,
          employee:employees!undertime_requests_employee_id_fkey(id, name, role, department, sub_department, employment_status, avatar_path),
          category:hr_leave_categories(label),
          company:companies(id, name)
        `)
        .eq('status', 'PENDING')
        .or('head_status.eq.APPROVED,hr_override.eq.true')
        .order('date', { ascending: true })
        .order('id', { ascending: true }),
    ).catch((error) => {
      throw new Error(error.message);
    });
  },

  /**
   * HR Decision on an Undertime Request ('APPROVED', 'REJECTED') — issue #148.
   *
   * Unlike handleOvertimeDecision, there is no balance to credit: undertime
   * never touches offset_hours_balance or sil_hours_balance on any status,
   * on any path. `decide_undertime_request` gates APPROVED-family decisions
   * on the department-head stage exactly like `decide_overtime_request`
   * does, but has no APPROVED_OFFSET branch to port — there simply isn't
   * one for this request type.
   */
  async handleUndertimeDecision({ requestId, status, approvedHours, hrNotes }) {
    return decideTimeOffRowThroughEngine({ table: 'undertime_requests', requestId, status, approvedHours: status === 'REJECTED' ? null : approvedHours, hrNotes });
  },

  /**
   * Undo HR Undertime Decision, through the engine — reverts the status to PENDING and clears
   * every trace of the decision. No balance to refund/refuse: see
   * undo_undertime_decision (undertime never touches offset_hours_balance or
   * sil_hours_balance).
   */
  async undoUndertimeDecision({ requestId, seenStatus = null }) {
    return undoTimeOffRowThroughEngine({ table: 'undertime_requests', requestId, seenStatus });
  },

  /**
   * Withdraw Undertime Request (Employee)
   */
  async withdrawUndertimeRequest({ requestId, employeeId }) {
    const { data: request, error: reqErr } = await supabase
      .from('undertime_requests')
      .select('*')
      .eq('id', requestId)
      .single();

    if (reqErr) throw new Error(reqErr.message);
    if (request.employee_id !== employeeId) throw new Error('Unauthorized');
    if (request.status !== 'PENDING') throw new Error('Only pending requests can be withdrawn.');

    const { data, error } = await supabase
      .from('undertime_requests')
      .update({
        status: 'CANCELLED',
        updated_at: new Date().toISOString(),
      })
      .eq('id', requestId)
      .eq('status', 'PENDING')
      .select();

    if (error) throw new Error(error.message);
    if (!data || data.length === 0) {
      throw new Error('This request was just decided by HR and can no longer be withdrawn.');
    }

    systemAuditLogService.addSystemEvent(
      'UNDERTIME',
      requestId,
      `Undertime request for ${request.date} was withdrawn by the employee.`,
      { event: 'UNDERTIME_WITHDRAWN', employeeId },
      employeeId,
    ).catch(console.error);

    return data[0];
  },

  /**
   * Stamp a printed batch's undertime requests as printed (Document Center).
   */
  async markUndertimeRequestsPrinted({ id, hrId }) {
    const { error } = await supabase
      .from('undertime_requests')
      .update({ printed_at: new Date().toISOString(), printed_by: hrId })
      .eq('id', id);
    if (error) throw new Error(error.message);
  },

  /**
   * Derived, read-only monthly undertime totals per employee (issue #148) —
   * summed from APPROVED requests only (pending/rejected/cancelled hours
   * were never actually taken), for the current calendar month. Computed on
   * read every time, never stored, so it can never drift from the
   * underlying rows the way a cached balance column could.
   */
  async getMonthlyUndertimeTotals() {
    // The Manila month, as the LWOP figure uses: a device on another clock showed last month's totals.
    const today = manilaToday();
    const monthStart = `${today.slice(0, 7)}-01`;
    const [y, m] = today.split('-').map(Number);
    const monthEnd = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;

    // Every page: past 1,000 approved requests a month the rest were left out of the totals.
    const data = await fetchAllRows(() =>
      supabase
        .from('undertime_requests')
        .select('id, employee_id, hours, approved_hours')
        .eq('status', 'APPROVED')
        .gte('date', monthStart)
        .lt('date', monthEnd)
        .order('id'),
    ).catch((error) => {
      throw new Error(error.message);
    });

    const totals = {};
    for (const row of data) {
      const hours = row.approved_hours != null ? parseFloat(row.approved_hours) : parseFloat(row.hours || 0);
      totals[row.employee_id] = (totals[row.employee_id] || 0) + hours;
    }
    return totals;
  },
};
