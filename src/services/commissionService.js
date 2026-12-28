import { supabase } from "../lib/supabase";
import {
  RATE_TYPES,
  assertPercentagesInRange,
  assertPercentagesSumTo100,
} from "../utils/commission";
import { getCurrentLocalDate } from "../utils/formatDate";
import { ACCESS_COLUMN, isSuperAdminRow } from "../utils/personAccess";

/** Refuses a list of percentages that is out of range or does not sum to 100, before anything is written. */
function assertValidPercentages(list, { label }) {
  assertPercentagesInRange(list, { label });
  assertPercentagesSumTo100(list, { label });
}

const RATE_TYPE_LIST = [RATE_TYPES.VAT, RATE_TYPES.WITHHOLDING, RATE_TYPES.POOL];

// Retention (issue #42) is creatable and listable like any other rate, but
// deliberately absent from RATE_TYPE_LIST above: that list is what
// getEffectiveRates treats as required, and a Retention rate is optional —
// read only by Project Evaluation.
const CREATABLE_RATE_TYPES = [...RATE_TYPE_LIST, RATE_TYPES.RETENTION];

/**
 * Throws unless `actorId` is a Super Admin. This is enforced independently
 * at the database via RLS (see supabase/migrations/0028, 0031) — this check
 * exists so the failure is immediate, testable without a real database, and
 * doesn't depend on trusting a client-supplied permission flag.
 */
async function requireSuperAdmin(actorId) {
  const { data, error } = await supabase
    .from("employees")
    .select(ACCESS_COLUMN)
    .eq("id", actorId)
    .single();
  if (error) throw error;

  if (!isSuperAdminRow(data)) {
    throw new Error("Only a Super Admin can make this change.");
  }
}

/**
 * A "Sales Director" isn't a flag on `employees` — it's whoever is actually
 * set as `sales_director_id` on at least one opportunity. Checked here
 * rather than trusting a client-supplied role, for the same reason as
 * requireSuperAdmin.
 *
 * Scratch and Retail SORs are excluded (issue #36 migration 0046; issue #171)
 * because this is an authorization check rather than a report: a deal drawn
 * on the Flow Canvas to watch a Stage fire, or a Shopee order approved
 * through the retail queue, must not be able to grant somebody the
 * Commission Dashboard as a side effect of being named on it.
 */
async function isSalesDirector(actorId) {
  const { data, error } = await supabase
    .from("sales_opportunities")
    .select("id")
    .eq("sales_director_id", actorId)
    .eq("is_scratch", false)
    .eq("is_retail", false)
    .limit(1);
  if (error) throw error;

  return (data?.length || 0) > 0;
}

/** Throws unless `actorId` is a Super Admin or a Sales Director (see isSalesDirector). */
async function requireSalesDirectorOrSuperAdmin(actorId) {
  const { data, error } = await supabase
    .from("employees")
    .select(ACCESS_COLUMN)
    .eq("id", actorId)
    .single();
  if (error) throw error;

  if (isSuperAdminRow(data)) return;
  if (await isSalesDirector(actorId)) return;

  throw new Error("Only a Sales Director or Super Admin can edit the Commission Split.");
}

/**
 * The Commission Rate (VAT, Withholding, Pool) in force as of a given date —
 * the latest row of each type whose effective-from date is on or before it.
 */
async function getEffectiveRates(asOfDate = getCurrentLocalDate()) {
  const { data, error } = await supabase
    .from("commission_rates")
    .select("rate_type, percent, effective_from")
    .lte("effective_from", asOfDate)
    .order("effective_from", { ascending: false });
  if (error) throw error;

  const rates = {};
  for (const type of RATE_TYPE_LIST) {
    const row = data.find((r) => r.rate_type === type);
    if (!row) {
      throw new Error(`No effective Commission Rate found for ${type} as of ${asOfDate}.`);
    }
    rates[type] = Number(row.percent);
  }

  return {
    vatPercent: rates[RATE_TYPES.VAT],
    withholdingPercent: rates[RATE_TYPES.WITHHOLDING],
    poolPercent: rates[RATE_TYPES.POOL],
  };
}

/**
 * The Retention rate in force as of a date, or null if none has ever been
 * set (issue #42). Read only by Project Evaluation — getEffectiveRates above
 * never calls this, so a Commission Pool figure is never affected by whether
 * a Retention rate exists.
 */
async function getEffectiveRetentionPercent(asOfDate = getCurrentLocalDate()) {
  const { data, error } = await supabase
    .from("commission_rates")
    .select("percent, effective_from")
    .eq("rate_type", RATE_TYPES.RETENTION)
    .lte("effective_from", asOfDate)
    .order("effective_from", { ascending: false })
    .limit(1);
  if (error) throw error;

  return data?.[0] ? Number(data[0].percent) : null;
}

/** The current Commission Department allocations. */
async function getDepartments() {
  const { data, error } = await supabase
    .from("commission_departments")
    .select("id, key, name, allocation_percent")
    .order("name", { ascending: true });
  if (error) throw error;

  return data.map((department) => ({
    id: department.id,
    key: department.key,
    name: department.name,
    allocationPercent: Number(department.allocation_percent),
  }));
}

/** The Commission Split percentages (Sales role → percent) for a Project Type. */
async function getSplitsForProjectType(projectType) {
  const { data, error } = await supabase
    .from("commission_splits")
    .select("share_role, percent")
    .eq("project_type", projectType);
  if (error) throw error;

  return data.map((split) => ({ shareRole: split.share_role, percent: Number(split.percent) }));
}

/** Every Commission Rate ever recorded, most recent first — for the admin history view. */
async function listRateHistory() {
  const { data, error } = await supabase
    .from("commission_rates")
    .select("id, rate_type, percent, effective_from")
    .order("effective_from", { ascending: false })
    .order("rate_type", { ascending: true });
  if (error) throw error;

  return data;
}

/** Adds a new dated Commission Rate row. Super-Admin-only. */
async function createRate({ rateType, percent, effectiveFrom }, actorId) {
  await requireSuperAdmin(actorId);

  if (!CREATABLE_RATE_TYPES.includes(rateType)) {
    throw new Error(`Rate type must be one of ${CREATABLE_RATE_TYPES.join(", ")}.`);
  }
  if (!effectiveFrom) {
    throw new Error("Effective-from date is required.");
  }
  assertPercentagesInRange([percent], { label: "Rate percent" });

  const { data, error } = await supabase
    .from("commission_rates")
    .insert({ rate_type: rateType, percent, effective_from: effectiveFrom })
    .select()
    .single();
  if (error) throw error;

  return data;
}

/**
 * Updates the allocation percentages of the existing Commission Departments
 * (there is no "add a department" flow — the set is fixed, only the split
 * between them changes). Validates the percentages sum to 100 before writing
 * anything. Super-Admin-only. Every entry must carry the `id` from
 * getDepartments() — updates go by id, never by name, since name is the one
 * field this screen lets a Super Admin freely rename.
 */
async function saveDepartmentAllocations(departments, actorId) {
  await requireSuperAdmin(actorId);

  assertValidPercentages(departments.map((department) => department.allocationPercent), { label: "Department allocations" });

  for (const department of departments) {
    const { error } = await supabase
      .from("commission_departments")
      .update({ name: department.name, allocation_percent: department.allocationPercent })
      .eq("id", department.id);
    if (error) throw error;
  }

  return getDepartments();
}

/** The Commission Positions within one Commission Department. */
async function getPositions(departmentId) {
  const { data, error } = await supabase
    .from("commission_positions")
    .select("id, name, allocation_percent, is_manager")
    .eq("department_id", departmentId)
    .order("name", { ascending: true });
  if (error) throw error;

  return data.map((position) => ({
    id: position.id,
    name: position.name,
    allocationPercent: Number(position.allocation_percent),
    isManager: position.is_manager === true,
  }));
}

/**
 * Replaces the full set of Commission Positions within one Department: adds
 * entries with no `id`, updates entries that have one, and deletes any
 * existing position not present in `positions` (so removing a row in the
 * editor actually removes it, not just hides it). Validates the percentages
 * sum to 100 before writing anything. Super-Admin-only.
 */
async function savePositionAllocations(departmentId, positions, actorId) {
  await requireSuperAdmin(actorId);

  assertValidPercentages(positions.map((position) => position.allocationPercent), { label: "Position allocations" });

  const existing = positions.filter((position) => position.id);
  const fresh = positions.filter((position) => !position.id);

  const current = await getPositions(departmentId);
  const keptIds = new Set(existing.map((position) => position.id));
  const toDeleteIds = current.filter((position) => !keptIds.has(position.id)).map((position) => position.id);
  if (toDeleteIds.length > 0) {
    const { error } = await supabase.from("commission_positions").delete().in("id", toDeleteIds);
    if (error) throw error;
  }

  for (const position of existing) {
    const { error } = await supabase
      .from("commission_positions")
      .update({ name: position.name, allocation_percent: position.allocationPercent })
      .eq("id", position.id);
    if (error) throw error;
  }

  if (fresh.length > 0) {
    const { error } = await supabase.from("commission_positions").insert(
      fresh.map((position) => ({
        department_id: departmentId,
        name: position.name,
        allocation_percent: position.allocationPercent,
      })),
    );
    if (error) throw error;
  }

  return getPositions(departmentId);
}

/**
 * Marks one Commission Position as its department's manager position, whose holder is the head (#1903), or
 * none with `positionId` null. The database takes it from a Super Admin only and records the change.
 */
async function setManagerPosition(departmentId, positionId) {
  const { error } = await supabase.rpc("commission_set_manager_position", { p_department_id: departmentId, p_position_id: positionId });
  if (error) throw error;
}

/**
 * Replaces the Commission Split percentages for one Project Type. Validates
 * the percentages sum to 100 before writing anything. Restricted to a Sales
 * Director (see isSalesDirector) or Super Admin.
 */
async function saveSplitsForProjectType(projectType, splits, actorId) {
  await requireSalesDirectorOrSuperAdmin(actorId);

  assertValidPercentages(splits.map((split) => split.percent), { label: "Commission Split percentages" });

  const { error } = await supabase.from("commission_splits").upsert(
    splits.map((split) => ({
      project_type: projectType,
      share_role: split.shareRole,
      percent: split.percent,
    })),
    { onConflict: "project_type,share_role" },
  );
  if (error) throw error;

  return getSplitsForProjectType(projectType);
}

/**
 * Everything about one SOR's commission (#1904), for whoever can open the SOR or has a share on it, and for
 * every employee once it is won (#1905), with only the amounts the caller may see (ADR 0065): what names it (`sor`), the dates, the
 * `schedule` (its cycle and release), the
 * Release `conditions`, the caller's own amount (`mine`, null with no share) and the `split`: the rates,
 * the departments and every share. `split.fullView` says which view came back; in the normal view every
 * other amount is an absent key. A share the caller may see has its `amount`, what is `paid` and its `cuts`.
 */
async function getSorCommission(opportunityId) {
  const { data, error } = await supabase.rpc("commission_sor_view", { p_opportunity_id: opportunityId });
  if (error) throw error;

  return data;
}

/**
 * The projects the company has won (#1905), for every employee, one page at a time and newest PO date first:
 * `rows` with what names each, its dates, `schedule` and the caller's own amount (`mine`, null with no share),
 * and the `total` that match. `contractValue` and `commissionPool` are there for the full view only.
 */
async function getWonProjects({ search = "", page = 1, pageSize = 25 } = {}) {
  const { data, error } = await supabase.rpc("commission_won_projects", { p_search: search || null, p_page: page, p_page_size: pageSize });
  if (error) throw error;

  return data;
}

/**
 * The Commission Dashboard's figures, added up by the database for the caller
 * (ADR 0065). Without the full view the ledger holds only the SORs they have a
 * share on, and no money but their own, their department's total and, for a head,
 * that of each person in it.
 */
async function getCommissionDashboardData({
  scope = "REALIZED",
  dateFilter = null,
} = {}) {
  const { data, error } = await supabase.rpc("commission_dashboard", {
    p_scope: scope,
    p_start: dateFilter?.startDate ?? null,
    p_end: dateFilter?.endDate ?? null,
  });
  if (error) throw error;

  return data;
}

/**
 * Position Holders (#1613): the company set, or one SOR's own set. `percent`
 * is null where the holders split the Position evenly. A company holder has the
 * days they hold it (#1900), null for "from the beginning" and "still holding":
 * the list has past and upcoming holders too.
 */
async function getPositionHolders(opportunityId = null) {
  const query = supabase
    .from("commission_position_holders")
    .select("position_id, employee_id, percent, starts_on, ends_on, employee:employees(name, is_deleted)");
  const { data, error } = await (opportunityId
    ? query.eq("opportunity_id", opportunityId)
    : query.is("opportunity_id", null));
  if (error) throw error;

  return data
    .map((row) => ({
      positionId: row.position_id,
      employeeId: row.employee_id,
      name: row.employee?.name ?? "Former employee",
      removed: row.employee?.is_deleted === true,
      percent: row.percent == null ? null : Number(row.percent),
      startsOn: row.starts_on ?? null,
      endsOn: row.ends_on ?? null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Replaces one Position's holders, for the company (each with `startsOn` and
 * `endsOn`) or for one SOR (no days). An empty
 * list removes them. The database decides who may (Super Admin; for an SOR
 * also the Commission Management list) and records the change.
 */
async function setPositionHolders(positionId, holders, opportunityId = null) {
  const { error } = await supabase.rpc("commission_set_position_holders", {
    p_position_id: positionId,
    p_holders: holders,
    p_opportunity_id: opportunityId,
  });
  if (error) throw error;
}

/** Sets an SOR's own Department Allocation; an empty list goes back to the company set. */
async function setSorDepartments(opportunityId, allocations) {
  const { error } = await supabase.rpc("commission_set_sor_departments", {
    p_opportunity_id: opportunityId,
    p_allocations: allocations,
  });
  if (error) throw error;
}

/** One SOR's five Release Conditions: done or not, by whom and when. No amounts. */
async function getSorReleaseConditions(opportunityId) {
  const { data, error } = await supabase.rpc("commission_sor_conditions", { p_opportunity_id: opportunityId });
  if (error) throw error;
  return data;
}

/** Ticks one Release Condition; the database says who may. Full Collection needs its date, and takes what the client keeps back for the warranty (#1912). */
async function tickReleaseCondition(opportunityId, condition, collectedOn = null, heldBack = null) {
  const { error } = await supabase.rpc("commission_tick_condition", {
    p_opportunity_id: opportunityId,
    p_condition: condition,
    p_collected_on: collectedOn,
    ...(heldBack != null && { p_held_back: heldBack }),
  });
  if (error) throw error;
}

/** One payment of the part kept back for the warranty (#2028). The client may return it in several. */
async function recordWarrantyReturn(opportunityId, { returnedOn, amount }) {
  const { error } = await supabase.rpc("commission_record_warranty_return", {
    p_opportunity_id: opportunityId,
    p_returned_on: returnedOn,
    p_amount: amount,
  });
  if (error) throw error;
}

/** Records that the client will not return what still waits, with the reason. */
async function closeWarrantyHold(opportunityId, reason) {
  const { error } = await supabase.rpc("commission_record_warranty_return", {
    p_opportunity_id: opportunityId,
    p_returned_on: null,
    p_amount: 0,
    p_reason: reason,
  });
  if (error) throw error;
}

/** Undoes a tick; one payment by its `paymentId`. The reason and what was undone stay on record. */
async function undoReleaseCondition(opportunityId, condition, reason, paymentId = null) {
  const { error } = await supabase.rpc("commission_undo_condition", {
    p_opportunity_id: opportunityId,
    p_condition: condition,
    p_reason: reason,
    ...(paymentId && { p_payment_id: paymentId }),
  });
  if (error) throw error;
}

/**
 * Where the SORs with a Contract Date stand: `scope` "all", or "mine" for an Operations Position Holder.
 * With "all", each row also has its `cycleStart`/`cycleEnd`, the `release` it is on or will join, and
 * why it is `waiting` (conditions, cycle, collected_late, held_back; #1899).
 */
async function getReleaseReadiness() {
  const { data, error } = await supabase.rpc("commission_release_readiness");
  if (error) throw error;
  return data;
}

// Commission Releases (#1615). The database serves them to the full view only (`canSee`), and takes
// changes from a Super Admin or the Commission Management list (`canManage`).
async function getReleases() {
  const { data, error } = await supabase.rpc("commission_releases");
  if (error) throw error;
  return data;
}

/** One release with its lines; a Draft's figures are live. */
async function getRelease(releaseId) {
  const { data, error } = await supabase.rpc("commission_release", { p_release_id: releaseId });
  if (error) throw error;
  return data;
}

/** The release a line is on (the Approval Center and its notices know only the line). */
async function getLineRelease(lineId) {
  const { data, error } = await supabase.rpc("commission_line_release", { p_line_id: lineId });
  if (error) throw error;
  return data;
}

/** Makes a Draft: `kind` is may, november or catch_up (no year). Gives back its id. */
async function createRelease(kind, year = null) {
  const { data, error } = await supabase.rpc("commission_create_release", { p_kind: kind, p_year: year });
  if (error) throw error;
  return data;
}

/** Moves a Draft's Collection Cut-off (#1899); its lines join and leave at once. */
async function setReleaseCutoff(releaseId, cutoff) {
  const { error } = await supabase.rpc("commission_set_release_cutoff", { p_release_id: releaseId, p_cutoff: cutoff });
  if (error) throw error;
}

/** Sets or, with `percent` null, removes one person's Commission Adjustment on one line. */
async function setReleaseAdjustment(lineId, employeeId, percent, reason) {
  const { error } = await supabase.rpc("commission_set_adjustment", {
    p_line_id: lineId,
    p_employee_id: employeeId,
    p_percent: percent,
    p_reason: reason,
  });
  if (error) throw error;
}

/** `how` is held_back (joins the next Draft) or paid_outside (never released). */
async function setReleaseLineAside(lineId, how, reason) {
  const { error } = await supabase.rpc("commission_set_line_aside", { p_line_id: lineId, p_how: how, p_reason: reason });
  if (error) throw error;
}

/** Finance marks an Approved release Released (#1617); `proofUrl` is optional. */
async function markReleased(releaseId, { reference, releasedOn, proofUrl = null }) {
  const { error } = await supabase.rpc("commission_mark_released", {
    p_release_id: releaseId,
    p_reference: reference,
    p_released_on: releasedOn,
    p_proof_url: proofUrl,
  });
  if (error) throw error;
}

/** One person's commission page (#1618): their shares and Released releases. Their own unless named. */
async function getPerson(employeeId = null) {
  const { data, error } = await supabase.rpc("commission_person", employeeId ? { p_employee_id: employeeId } : {});
  if (error) throw error;
  return data;
}

/** The task summary beside it; with no `period` (`{ start, end }`) the database picks the current one. */
async function getTaskSummary(employeeId = null, period = null) {
  const { data, error } = await supabase.rpc("commission_task_summary", {
    ...(employeeId && { p_employee_id: employeeId }),
    ...(period && { p_start: period.start || null, p_end: period.end }),
  });
  if (error) throw error;
  return data;
}

/**
 * One person's lines and total on a Released release: the caller's own unless they have the full view.
 * `departments` has their department's total there, and its `people` where they head it (#1903).
 */
async function getReleaseCard(releaseId, employeeId = null) {
  const { data, error } = await supabase.rpc("commission_release_card", {
    p_release_id: releaseId,
    ...(employeeId && { p_employee_id: employeeId }),
  });
  if (error) throw error;
  return data;
}

/** The caller's Received Confirmation on a release; Not received carries a note. */
async function confirmReceipt(releaseId, received, note = null) {
  const { error } = await supabase.rpc("commission_confirm_receipt", { p_release_id: releaseId, p_received: received, p_note: note });
  if (error) throw error;
}

async function answerDispute(releaseId, employeeId, note) {
  const { error } = await supabase.rpc("commission_answer_dispute", { p_release_id: releaseId, p_employee_id: employeeId, p_note: note });
  if (error) throw error;
}

/** Who has confirmed, without amounts (the full view and HR). */
async function getReleaseConfirmations(releaseId) {
  const { data, error } = await supabase.rpc("commission_release_confirmations", { p_release_id: releaseId });
  if (error) throw error;
  return data;
}

async function getFollowUpReleases() {
  const { data, error } = await supabase.rpc("commission_follow_up_releases");
  if (error) throw error;
  return data;
}

/**
 * Who has a share on the Draft and is not Regular today (#1902), by name and status only: the full view and HR.
 * Null when there is no Draft, or for anyone else.
 */
async function getDraftNotRegular() {
  const { data, error } = await supabase.rpc("commission_draft_not_regular");
  if (error) throw error;
  return data;
}

/** The employment status beside a person's estimate (`status`, `regular`): the caller's own unless named. */
async function getPersonEmployment(employeeId = null) {
  const { data, error } = await supabase.rpc("commission_person_employment", employeeId ? { p_employee_id: employeeId } : {});
  if (error) throw error;
  return data;
}

/** Changes to the company holders, or to one SOR's own set, newest first. Full view only. */
async function listCommissionChanges(opportunityId = null) {
  const query = supabase
    .from("commission_change_log")
    .select("id, subject, label, old_value, new_value, created_at, actor:employees(name)")
    .order("created_at", { ascending: false })
    .limit(20);
  const { data, error } = await (opportunityId
    ? query.eq("opportunity_id", opportunityId)
    : query.is("opportunity_id", null));
  if (error) throw error;

  return data;
}

export const commissionService = {
  getEffectiveRates,
  getEffectiveRetentionPercent,
  getDepartments,
  getSplitsForProjectType,
  getSorCommission,
  getWonProjects,
  getCommissionDashboardData,
  listRateHistory,
  createRate,
  saveDepartmentAllocations,
  getPositions,
  savePositionAllocations,
  setManagerPosition,
  saveSplitsForProjectType,
  isSalesDirector,
  getPositionHolders,
  setPositionHolders,
  setSorDepartments,
  listCommissionChanges,
  getSorReleaseConditions,
  tickReleaseCondition,
  recordWarrantyReturn,
  closeWarrantyHold,
  undoReleaseCondition,
  getReleaseReadiness,
  getReleases,
  getRelease,
  getLineRelease,
  createRelease,
  setReleaseCutoff,
  setReleaseAdjustment,
  setReleaseLineAside,
  markReleased,
  getPerson,
  getTaskSummary,
  getReleaseCard,
  confirmReceipt,
  answerDispute,
  getReleaseConfirmations,
  getFollowUpReleases,
  getDraftNotRegular,
  getPersonEmployment,
};
