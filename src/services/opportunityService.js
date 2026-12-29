import { supabase } from "../lib/supabase";
import { newestFirst, olderThan } from "../lib/chatCursor";
import { fetchAllRows, fetchAllRowsIn } from "../lib/fetchAllRows";
import { functionErrorMessage } from "../lib/functionErrors";
import { systemAuditLogService } from "./systemAuditLogService";
import { itemsForVisit, shapeSorOverview } from "../utils/sorPurchaseRequest";
import { notificationService } from "./notificationService";
import { accessWindowSummary } from "../utils/stageAudience";
import { SOURCE_DEAL_TEAM, SOURCE_MENTION } from "../utils/mySorsFilters";
import { TASK_STATUS, GROUP_MEMBER_STATUS, GROUP_TASK_STATUS } from "../constants/status";
import { isClosedStatus } from "../constants/purchaseRequest";
import { sorStageParticipantService } from "./sorStageParticipantService";
import { pipelineStageService } from "./pipelineStageService";
import { getCurrentLocalDate } from "../utils/formatDate";
import { deriveProjectType } from "../utils/commission";
import {
  STAGE_LABELS,
  formatPHP,
  isAnchorCode,
  isJudgedByStageCode,
  isLostCode,
  isValidSalesReference,
  normalizeSalesReference,
  requiresSalesReference,
  SALES_REFERENCE_HINT,
} from "../constants/sor";
import {
  deadlineStatus,
  evaluateCrossing,
  evaluateCondition,
  CONDITION_KINDS,
  CONDITION_STATUS,
  stagesCrossed,
  blockingConditions,
  missingStageFields,
} from "../constants/stageGate";
import { mapWithConcurrency } from "../utils/mapWithConcurrency";
import { isCostingKind } from "../utils/costingConditions";
import { isOrderKind } from "../utils/orderConditions";
import { normaliseTeam, resolvePeople, DEAL_TEAM_ROLES } from "../utils/resolvePeople";
import { employeeGroupService } from "./employeeGroupService";
import {
  entryStage,
  isLegalMove,
  movesBackward,
  conditionsForSnapshotStage,
  actionsForSnapshotStage,
  runnableActionsForSnapshotStage,
  stageActionTaskTitle,
  snapshotRows,
} from "../constants/salesFlow";
import { formatSnapshotVersion } from "../constants/flowVersion";
import { addedActionsForStage, describeAction, summariseAddedActions } from "../utils/sorVersionUpdate";
import { renderTemplate } from "../constants/taskTemplates";
import { nextFollowUpDue } from "../constants/followUp";
import {
  visitOwnsTask,
  stageFieldRows,
  stageFollowUpLogs,
  stageFollowUpReminderCount,
  stageActionRuns,
  visitClosedOff,
} from "../constants/journey";
import { AVAILABLE_RETURN_CHOICES, RETURN_CHOICE } from "../constants/returnChoice";
import { REVERT_CHOICE } from "../constants/revertChoice";
import { clipText } from "../utils/clipText";

/**
 * Decides what `odoo_partner_id` should be after an update.
 *
 * The marker says "this Company came from that Odoo customer", so it may only
 * survive while the Company text still does. The form modal owns the marker
 * and sends it explicitly; every other editor (the details modal's inline
 * edit, for one) sends a Company without one, and for those the rule is
 * enforced here rather than trusted to each caller — a marker that outlives
 * the name it verified makes a hand-typed Company look checked.
 */
function resolveOdooPartner(existing, payload) {
  if ("odoo_partner_id" in payload) return payload.odoo_partner_id ?? null;
  return payload.client_name === existing.client_name
    ? (existing.odoo_partner_id ?? null)
    : null;
}

const PARTICIPANT_SELECT = `
  *,
  registrar:employees!sales_opportunities_registered_by_fkey(id, name, avatar_path),
  deal_owner:employees!sales_opportunities_deal_owner_id_fkey(id, name, avatar_path, department, sub_department),
  closing_sales:employees!sales_opportunities_closing_sales_id_fkey(id, name, avatar_path),
  support_1:employees!sales_opportunities_support_sales_1_id_fkey(id, name, avatar_path),
  support_2:employees!sales_opportunities_support_sales_2_id_fkey(id, name, avatar_path),
  sales_director:employees!sales_opportunities_sales_director_id_fkey(id, name, avatar_path)
`;

/**
 * The SOR's real, directly writable fields and how each is written. This is
 * the one list of "which keys are columns": `updateOpportunity` writes only
 * the keys here that a payload carries, and `saveRecordField` routes anything
 * not here into metadata. Derived fields (Project Type, the Odoo partner,
 * Estimated Value) are not listed — they follow their inputs.
 */
const RECORD_FIELD_WRITERS = {
  lead_source: (v) => v,
  lead_source_detail: (v) => v || null,
  client_name: (v) => v,
  contact_person: (v) => v || null,
  project_title: (v) => v,
  // sales_reference is NOT here (#822): the S0 changes only through setSalesReference. The
  // database refuses a direct write to the column.
  expected_award_date: (v) => v || null,
  po_date: (v) => v || null,
  // Manila dates (ADR 0039). Open to the Deal Team while blank; a set Date of
  // Award is locked to Super Admin by the database.
  // The Contract Date (ADR 0048) follows the same rule as the Date of Award.
  contract_date: (v) => v || null,
  date_of_award: (v) => v || null,
  date_of_pdi: (v) => v || null,
  date_of_delivery: (v) => v || null,
  deal_owner_id: (v) => v || null,
  closing_sales_id: (v) => v || null,
  support_sales_1_id: (v) => v || null,
  support_sales_2_id: (v) => v || null,
  sales_director_id: (v) => v || null,
};

/** Real SOR fields the Stage Checklist offers no Save input for: people, and the ITB exemption flag. */
const CHECKLIST_UNWRITABLE_FIELDS = new Set([
  "deal_owner_id",
  "closing_sales_id",
  "support_sales_1_id",
  "support_sales_2_id",
  "sales_director_id",
]);

/**
 * Trims/uppercases a Sales Reference and rejects anything that isn't an Odoo
 * quotation number. Empty is allowed here — the stage gate is what makes it
 * mandatory, not the field itself.
 */
function cleanSalesReference(value) {
  const ref = normalizeSalesReference(value);
  if (!ref) return null;
  if (!isValidSalesReference(ref)) throw new Error(SALES_REFERENCE_HINT);
  return ref;
}

/**
 * Strips a leading "[SKU-CODE] " prefix so change logs read as plain product
 * names instead of raw catalog codes.
 */
function stripProductCode(name) {
  return (name || "").replace(/^\[[^\]]*\]\s*/, "");
}

/** The narration a condition's satisfaction writes, however it got satisfied. */
async function noteConditionSatisfied(opportunityId, condition, actorId) {
  await opportunityService.addSystemNote(
    opportunityId,
    `Condition satisfied: "${condition.label}".`,
    { event: "STAGE_CONDITION_SATISFIED", conditionId: condition.id, label: condition.label, employeeId: actorId },
    actorId,
  );
}

/**
 * The Employee Groups a member's id belongs to, keyed by employee id — built
 * once per gate read from `employeeGroupService.list()` (issue #201's own
 * authority for "who's in a group") so `membersForGate` stays a pure
 * function instead of each call site re-deriving membership.
 */
function groupIdsByEmployee(groups = []) {
  const byEmployee = new Map();
  for (const group of groups) {
    for (const employeeId of group.memberIds || []) {
      const key = String(employeeId);
      if (!byEmployee.has(key)) byEmployee.set(key, []);
      byEmployee.get(key).push(group.id);
    }
  }
  return byEmployee;
}

/**
 * Turns `sales_opportunity_members` rows into the `{ employeeId, department,
 * teamId, groupIds, assignedAt }` shape `evaluateCondition`'s `assignment`
 * kind expects (constants/stageGate.js). An `assignment` condition's config
 * names one department string (e.g. "Purchasing" or "OPERATIONS") without
 * saying which level of `employees.department`/`sub_department` it means, so
 * each member contributes one entry per level they actually have — a lookup
 * against either matches. `groupsByEmployee` (from `groupIdsByEmployee`) and
 * `teamId` (the member's normalised Sub-department, issue #201's Team unit)
 * are attached so a `who` selector of kind "group" or "team" can resolve
 * against a real SOR, not just "employee" and legacy department-string
 * selectors.
 */
function membersForGate(rows = [], groupsByEmployee = new Map()) {
  const entries = [];
  for (const row of rows) {
    const department = row.employee?.department;
    const subDepartment = row.employee?.sub_department;
    const teamId = normaliseTeam(subDepartment) || null;
    const groupIds = groupsByEmployee.get(String(row.employee_id)) || [];
    if (department) {
      entries.push({ employeeId: row.employee_id, department, teamId, groupIds, assignedAt: row.added_at });
    }
    if (subDepartment) {
      entries.push({
        employeeId: row.employee_id,
        department: subDepartment,
        teamId,
        groupIds,
        assignedAt: row.added_at,
      });
    }
  }
  return entries;
}

/**
 * Stage Gate Engine, ticket 5 (.scratch/stage-gate-engine/issues/05-per-kind-
 * satisfaction.md) — narrates a Stage's live-evaluated conditions
 * (attachment/field/assignment) that flip from unsatisfied to satisfied as a
 * result of one action, the way a stage move already narrates itself.
 * `tickbox` isn't included: it has no "before/after" to diff, since ticking
 * it IS the satisfying action (see satisfyCondition, below).
 *
 * Scoped to `stageCode`'s own conditions — the deal's current Stage, the
 * one whose gate is actually still open. A Stage already left had every
 * required item satisfied already (or the move would have been refused), so
 * there is nothing there left to newly satisfy.
 */
async function narrateNewlySatisfied(opportunityId, stageId, flowSnapshotId, before, after, actorId) {
  if (!stageId) return;

  // Flow Stages use UUIDs. If it's a legacy string like "LEAD", conditions don't apply.
  const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(stageId);
  if (!isUUID) return;

  const kinds = [CONDITION_KINDS.ATTACHMENT, CONDITION_KINDS.FIELD, CONDITION_KINDS.ASSIGNMENT];
  let conditions;
  if (flowSnapshotId) {
    // Issue #83 — a flow-built deal's conditions are resolved from its own
    // Flow Snapshot, not the live table: a condition added or removed on
    // the live flow after this SOR registered must not change what it
    // narrates as newly satisfied.
    const { data: snapshot, error } = await supabase
      .from("flow_snapshots")
      .select("snapshot_data")
      .eq("id", flowSnapshotId)
      .single();
    if (error) throw error;
    conditions = conditionsForSnapshotStage(snapshot.snapshot_data?.conditions || [], stageId).filter((c) =>
      kinds.includes(c.kind),
    );
  } else {
    // 5. Stage Conditions Configuration (Flow Stages only)
    // Which Stage Gate Conditions are currently configured for this deal's flow stage?
    const { data, error } = await supabase
      .from("stage_conditions")
      .select("*")
      .eq("stage_id", stageId)
      .is("archived_at", null)
      .in("kind", kinds);
    if (error) throw error;
    conditions = data;
  }
  if (!conditions || conditions.length === 0) return;

  let newlySatisfied = false;
  for (const condition of conditions) {
    const wasSatisfied =
      evaluateCondition(condition, before).status === CONDITION_STATUS.SATISFIED;
    const isSatisfied =
      evaluateCondition(condition, after).status === CONDITION_STATUS.SATISFIED;

    if (!wasSatisfied && isSatisfied) {
      await noteConditionSatisfied(opportunityId, condition, actorId);
      newlySatisfied = true;
    }
  }
  // #757: that may have been the last condition on an Auto-move Stage.
  if (newlySatisfied) await autoMoveIfReady(opportunityId, actorId);
}

/**
 * A `sales_opportunity_logs` row's `metadata.attachments`, shaped into the
 * `{ ...file, uploadedBy, uploadedAt }` evidence `evaluateCondition`'s
 * `attachment` kind expects (constants/stageGate.js) — a note's attachments
 * are the only place a file lives today (addNote, below), read live rather
 * than re-stored. Its own function because both `gateContext` (one
 * opportunity) and `getBlockedDeals` (many, batched) need the same per-log
 * shape, just grouped differently afterward.
 */
function attachmentsFromLog(log) {
  return (log.metadata?.attachments || []).map((a) => ({
    ...a,
    uploadedBy: log.author_id,
    uploadedAt: log.created_at,
    carriedFromVisitId: log.metadata?.carriedFromVisitId || null,
  }));
}

/**
 * Every visible log row for a set of SORs, read page by page. The server
 * caps a reply at a fixed number of rows (1,000 on Supabase), and the
 * register asks for every open SOR at once — about 6,000 rows on prod — so a
 * single read silently dropped most of them and the List flagged SORs as
 * "Blocked on" a file that was already uploaded (SOR-598, 2026-11-23).
 * `narrow` lets a caller ask only for the rows it reads. Each call is
 * expensive on prod (seconds per call for a user with hundreds of SORs), so
 * paging stops on a short page instead of asking once more for an empty one.
 * LOG_PAGE_SIZE must not exceed the server's cap (supabase/config.toml
 * `max_rows`, 1,000 on hosted Supabase), or a capped page would read as the last.
 */
async function logsForSors(opportunityIds, narrow = (query) => query) {
  if (!opportunityIds?.length) return [];
  const rows = [];
  for (;;) {
    const { data, error } = await narrow(
      supabase.rpc("sor_logs_for_sors", { p_opportunity_ids: opportunityIds }),
    )
      .order("id")
      .range(rows.length, rows.length + LOG_PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < LOG_PAGE_SIZE) return rows;
  }
}
const LOG_PAGE_SIZE = 1000;

/** Buckets `rows` by the value of `key` — the one grouping shape every batch read below needs, just on different columns. */
function groupBy(rows, key) {
  const groups = {};
  for (const row of rows || []) {
    (groups[row[key]] ??= []).push(row);
  }
  return groups;
}

/**
 * Live (non-archived) `stage_conditions` for a set of Stage codes, grouped
 * by Stage — the read every batch caller below starts from, before asking
 * "what does THIS deal's own Stage carry". `narrow` lets a caller add its
 * own filter (e.g. `getBlockedDeals`' is_required/kind) on top of the
 * archived_at check every caller needs regardless.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function conditionsByStageFor(stageIds, narrow = (query) => query) {
  // `stage_conditions.stage_id` is a uuid FK into `flow_stages`. A legacy
  // pipeline deal is identified by a code ("LEAD"), which is not a Stage id
  // and can never match a row here — but passing one through made Postgres
  // reject the whole IN-list with 22P02 rather than return nothing, taking
  // out every caller that happened to batch a legacy deal alongside a flow
  // one. Callers should already be passing Stage ids only (see
  // `deadlineEvaluations`); this is the backstop that keeps a stray code from
  // failing the read for everyone else.
  const ids = [...new Set((stageIds || []).filter((id) => UUID_RE.test(String(id))))];
  if (ids.length === 0) return { conditions: [], conditionsByStage: {} };

  const { data: conditions, error } = await narrow(
    supabase.from("stage_conditions").select("*").in("stage_id", ids).is("archived_at", null),
  );
  if (error) throw error;
  return { conditions: conditions || [], conditionsByStage: groupBy(conditions, "stage_id") };
}

/**
 * The SOR's currently-open Stage Visit (issue #203) — null for a legacy
 * pipeline deal (no `flow_stage_id`, so the trigger never opens one for it)
 * or for a flow deal caught between the move that closed one visit and the
 * insert that opens the next (never true within a single request, since the
 * trigger runs inside the same UPDATE). Callers use this to scope
 * visit-owned evidence (`sor_condition_status`, condition attachments,
 * `sor_stage_field_values`) so a loop back re-asks instead of reusing a
 * closed visit's evidence (story 28).
 */
// What the SOR modal reads for an SOR's tasks — the Now tab's rows and each
// Journey visit's list — in one place, so the two can't drift apart on which
// columns decide a row's due date, parts done, owner, or Stage Visit.
const SOR_TASK_COLUMNS =
  "id, project_title, task_description, status, cancel_reason, created_at, end_at, stage_visit_id, carried_from_visit_id, logged_by, assignee:employees!tasks_logged_by_fk(id, name, avatar_path)";
const SOR_GROUP_TASK_COLUMNS = `
  id, title, description, status, created_at, due_date, stage_visit_id, carried_from_visit_id,
  creator:employees!committee_tasks_created_by_fkey(id, name, avatar_path),
  members:committee_task_members(
    id, role, custom_role, task_description, status,
    employee:employees!committee_task_members_employee_id_fkey(id, name, avatar_path)
  )
`;

async function currentVisitFor(opportunityId) {
  const { data, error } = await supabase
    .from("sor_stage_visits")
    .select("*")
    .eq("opportunity_id", opportunityId)
    .is("left_at", null)
    .order("sequence", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * The files that met an Attachment condition (#397, #1601): the Journey's
 * visit rows and Now's checklist read the same rule, so they never disagree.
 */
function conditionFilesFor(condition, attachments) {
  if (condition.kind !== CONDITION_KINDS.ATTACHMENT) return [];
  if (condition.config?.documentType) {
    return (attachments || []).filter((a) => a.documentType === condition.config.documentType);
  }
  const accepts = Array.isArray(condition.config?.accepts) ? condition.config.accepts : [];
  return (attachments || []).filter(
    (a) => a.conditionId === condition.id && (accepts.length === 0 || accepts.includes(a.type)),
  );
}

/**
 * Everything `evaluateCondition`/`evaluateCrossing` need to judge the
 * conditions configured on `stageCodes`, for one opportunity: the
 * conditions themselves (grouped by Stage), the attachment evidence, the
 * SOR Members, and any `sor_condition_status` rows. Shared by the live
 * gate check (ticket 2) and the read-only checklist (ticket 6) so both agree
 * on what "satisfied" means from a single place, rather than each doing its
 * own fetch-and-shape.
 */
/**
 * The per-deal evidence `evaluateCondition`/`evaluateCrossing` judge a fixed
 * list of `conditions` against: attachments, SOR Members, and any
 * `sor_condition_status` rows. Split out from `gateContext` (issue #83) so a
 * flow-built deal's gate can supply conditions read from its own Flow
 * Snapshot instead of the live `stage_conditions` table, while still sharing
 * this one evidence read with the legacy pipeline's gate and the read-only
 * checklist.
 */
async function gateEvidenceFor(opportunityId, conditions, { stageVisitId, asOf, preloaded } = {}) {
  if (conditions.length === 0 && !stageVisitId) {
    return { attachments: [], members: [], statusRowsByCondition: {} };
  }

  const conditionIds = conditions.map((r) => r.id);
  let statusRows = [];
  if (conditionIds.length > 0) {
    let statusQuery = supabase
      .from("sor_condition_status")
      .select("*")
      .eq("opportunity_id", opportunityId)
      .in("condition_id", conditionIds);
    // Issue #203, story 28: a tickbox certified on a visit that has since
    // closed must ask again. Scoped only when a visit is known — a legacy
    // pipeline deal (no flow Stage, so no visit ever opens for it) keeps the
    // pre-#203 opportunity-wide read.
    if (stageVisitId) statusQuery = statusQuery.eq("stage_visit_id", stageVisitId);
    const { data, error } = await statusQuery;
    if (error) throw error;
    statusRows = data || [];
  }

  // `preloaded` lets a caller judging many visits of one SOR (the History
  // tab) read the logs, members and groups once instead of once per visit —
  // a per-visit log read is what made the History take seconds to load.
  const [{ data: logs, error: logsError }, memberRows, groups] = preloaded
    ? [{ data: preloaded.logs, error: null }, preloaded.memberRows, preloaded.groups]
    : await Promise.all([
        supabase
          .from("sales_opportunity_logs")
          .select("author_id, created_at, metadata")
          .eq("opportunity_id", opportunityId),
        opportunityService.getMembers(opportunityId),
        employeeGroupService.list(),
      ]);
  if (logsError) throw logsError;

  let attachments = (logs || []).flatMap(attachmentsFromLog);
  // Same visit-scoping for attachment evidence (story 12-15/28): a file
  // stamped to a previous visit doesn't count toward this one. An
  // attachment with no `stageVisitId` at all predates the stamping this
  // issue adds, or a visit is unknown — it keeps counting either way.
  if (stageVisitId) {
    attachments = attachments.filter((a) => !a.stageVisitId || a.stageVisitId === stageVisitId);
  }

  const statusRowsByCondition = {};
  for (const row of statusRows || []) {
    statusRowsByCondition[row.condition_id] = row;
  }

  // A closed visit is judged on the Deal Team it had when it closed (#300):
  // SOR Members are additive and permanent, so filtering on `added_at` is
  // that team exactly, and someone added since can't make a finished visit
  // read as having met a condition it never met.
  const membersThen = asOf ? memberRows.filter((m) => !m.added_at || m.added_at <= asOf) : memberRows;

  return { attachments, members: membersForGate(membersThen, groupIdsByEmployee(groups)), statusRowsByCondition };
}

async function gateContext(opportunityId, stageIds) {
  const { conditions, conditionsByStage } = await conditionsByStageFor(stageIds);
  const visit = await currentVisitFor(opportunityId);
  const evidence = await gateEvidenceFor(opportunityId, conditions, { stageVisitId: visit?.id });
  return { conditionsByStage, ...evidence };
}

async function hasInclusionsFor(opportunityId, { asOf } = {}) {
  let query = supabase.from("sor_inclusions").select("id").eq("opportunity_id", opportunityId);
  if (asOf) query = query.lte("created_at", asOf);
  const { data, error } = await query.limit(1).maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

async function hasPurchasingFor(opportunityId, { asOf } = {}) {
  let query = supabase.from("sor_procurement_requests").select("id").eq("opportunity_id", opportunityId);
  if (asOf) query = query.lte("created_at", asOf);
  const { data, error } = await query.limit(1).maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

/**
 * `asOf` (a closed visit's `left_at`) counts only rows that existed by then.
 * It sees a row added since, not one deleted since — Inclusions and
 * Procurement Requests keep no deletion record to read that back from.
 */
async function resolveHasInclusions(conditions, opportunityId, { asOf } = {}) {
  const needsIt = conditions.some((r) => r.kind === CONDITION_KINDS.INCLUSIONS);
  return needsIt ? hasInclusionsFor(opportunityId, { asOf }) : false;
}

async function resolveHasPurchasing(conditions, opportunityId, { asOf } = {}) {
  const needsIt = conditions.some((r) => r.kind === CONDITION_KINDS.PURCHASING);
  return needsIt ? hasPurchasingFor(opportunityId, { asOf }) : false;
}

/**
 * Purchasing settled's evidence (#311): the SOR's Requested Items as
 * `{ status, created_at, status_changed_at }`, or null when it has no
 * Purchase Request. Read through a SECURITY DEFINER RPC, not the table: a
 * Deal Team member left out of the request (or an Always-edits user) may move
 * the SOR but can't read the request, and a plain select would show them "no
 * request" — settled — and let the move through. Undefined when no condition
 * asks for it; the evaluator fails closed on that.
 */
async function resolvePurchaseRequestItems(conditions, opportunityId) {
  const needsIt = conditions.some((r) => r.kind === CONDITION_KINDS.PURCHASING_SETTLED);
  if (!needsIt) return undefined;
  const { data, error } = await supabase.rpc("sor_purchase_request_item_states", {
    p_opportunity_id: opportunityId,
  });
  if (error) throw error;
  return data ?? null;
}

/**
 * The costing conditions' evidence (#272, #463): `costing_condition_inputs`, booleans
 * and counts the database worked out, read through a SECURITY DEFINER RPC because the
 * mover may not be able to read the matrix. Undefined when no condition asks for it;
 * the evaluator fails closed on that. Always an object once asked for ({ has_matrix:
 * false } when there is no matrix).
 */
async function resolveCostingInputs(conditions, opportunityId) {
  const needsIt = conditions.some((r) => isCostingKind(r.kind));
  if (!needsIt) return undefined;
  const { data, error } = await supabase.rpc("costing_condition_inputs", {
    p_opportunity_id: opportunityId,
  });
  if (error) throw error;
  return data ?? { has_matrix: false };
}

/**
 * Goods checked / Orders filed's evidence (#465, #466): `order_condition_inputs`, counts of
 * the SOR's open Transmittals and unfiled IPAS plus each one's number and state, read through a SECURITY DEFINER RPC because
 * the mover may not be able to read either. Undefined when no condition asks for it; the
 * evaluator fails closed on that.
 */
async function resolveOrderInputs(conditions, opportunityId) {
  const needsIt = conditions.some((r) => isOrderKind(r.kind));
  if (!needsIt) return undefined;
  const { data, error } = await supabase.rpc("order_condition_inputs", {
    p_opportunity_id: opportunityId,
  });
  if (error) throw error;
  return data ?? { unclosed_slips: 0, unfiled_orders: 0, slips: [], orders: [] };
}

/**
 * Stage Gate Engine (docs/stage-gate-engine-spec.md, ticket 2 of
 * .scratch/stage-gate-engine/issues/) — throws if any required condition
 * on any Stage the move crosses is unsatisfied, naming what's missing.
 * Coexists with the ITB gate in `updateStatus`; either can block the same
 * move, independently, on unrelated things.
 *
 * Evaluates every Stage in `[from, to)`, not just the destination, so a
 * multi-Stage jump can't skip past a condition it never satisfied.
 * `opportunityAfterMove` should be `{ ...existing, ...patch }` — the same
 * "as it will be after this move" rule the ITB check applies to itself — so
 * a `field` condition on a column this same call is about to set (e.g.
 * Sales Reference) sees the incoming value, not the one it's replacing.
 */
async function assertStageGateSatisfied(opportunityId, fromCode, toCode, opportunityAfterMove) {
  const stages = await pipelineStageService.getAllStages();
  const crossed = stagesCrossed(fromCode, toCode, stages);
  if (crossed.length === 0) return;

  const { conditionsByStage, attachments, members, statusRowsByCondition } = await gateContext(
    opportunityId,
    crossed.map((s) => s.code),
  );
  if (Object.keys(conditionsByStage).length === 0) return;

  const conditions = Object.values(conditionsByStage).flat();
  const hasInclusions = await resolveHasInclusions(conditions, opportunityId);
  const hasPurchasing = await resolveHasPurchasing(conditions, opportunityId);
  const purchaseRequestItems = await resolvePurchaseRequestItems(conditions, opportunityId);
  const costingInputs = await resolveCostingInputs(conditions, opportunityId);
  const orderInputs = await resolveOrderInputs(conditions, opportunityId);

  const gateResult = evaluateCrossing({
    fromCode,
    toCode,
    stages,
    conditionsByStage,
    opportunity: opportunityAfterMove,
    attachments,
    members,
    statusRowsByCondition,
    hasInclusions,
    hasPurchasing,
    purchaseRequestItems,
    costingInputs,
    orderInputs,
  });

  if (!gateResult.blocked) return;

  const missing = gateResult.missing
    .map(({ stage, condition }) => `${condition.label} (${STAGE_LABELS[stage.code] || stage.label})`)
    .join(", ");
  throw new Error(`Cannot move to ${STAGE_LABELS[toCode] || toCode} — missing: ${missing}.`);
}

// ── Deals that run a Sales Flow (issue #36, ADR 0006) ───────────────────────
// A deal carrying a `sale_type_id` moves through the graph the Operations
// Manager drew rather than through the global ordered pipeline. Everything
// below serves the one branch inside `updateStatus`; there is deliberately no
// second public way to move an SOR, because two transition paths is exactly
// the defect reusing the funnel prevents.

/**
 * The Sale Type's own flow's most recently locked Flow Snapshot (issue #83)
 * — what an SOR's rules are resolved from for its whole life, from
 * registration on. Named error, not a silent fallback to the live flow:
 * registering against an unlocked flow is exactly the defect this issue
 * exists to close off.
 */
async function latestSnapshotFor(saleTypeId) {
  const { data: flow, error: flowError } = await supabase
    .from("sales_flows")
    .select("id")
    .eq("sale_type_id", saleTypeId)
    .single();
  if (flowError) throw flowError;

  const { data: snapshot, error: snapshotError } = await supabase
    .from("flow_snapshots")
    .select("*")
    .eq("flow_id", flow.id)
    .order("version", { ascending: false })
    .order("version_minor", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (snapshotError) throw snapshotError;
  if (!snapshot) {
    throw new Error(
      "That Sale Type's flow has not been locked yet, so a deal cannot be registered against it.",
    );
  }
  return snapshot;
}

/**
 * The Flow Snapshot an existing SOR already runs — the source of truth for
 * every read that decides its behaviour from here on (issue #83): permitted
 * moves, Stage Conditions, Stage Actions, Won Stage. Not the live flow.
 *
 * A flow-built deal with no snapshot on record is not a valid state (a
 * legacy deal from before this migration whose flow was never locked), so
 * this refuses rather than falling back to live tables the way registration
 * used to.
 */
async function snapshotContextFor(opportunity) {
  if (!opportunity.flow_snapshot_id) {
    throw new Error(
      "This deal has no Flow Snapshot on record, so it cannot be moved. A Super Admin needs to assign one first.",
    );
  }

  const { data: snapshot, error } = await supabase
    .from("flow_snapshots")
    .select("*")
    .eq("id", opportunity.flow_snapshot_id)
    .single();
  if (error) throw error;

  const d = snapshot.snapshot_data || {};
  return {
    snapshot,
    stages: d.stages || [],
    edges: d.edges || [],
    actions: d.actions || [],
    conditions: d.conditions || [],
    stageFields: d.stageFields || [],
    wonStageId: d.wonStageId ?? null,
    awardStageId: d.awardStageId ?? null,
    contractStageId: d.contractStageId ?? null,
  };
}

/** Where a deal entering `saleTypeId`'s flow lands, and the snapshot it lands there under. Throws if the flow has no Stages to land on. */
async function entryStageFor(saleTypeId) {
  const snapshot = await latestSnapshotFor(saleTypeId);
  const entry = entryStage(snapshot.snapshot_data?.stages || []);
  if (!entry) {
    throw new Error("That Sale Type's flow has no Stages yet, so a deal cannot be placed on it.");
  }
  return { snapshot, entry };
}

/**
 * The Legacy Pipeline Stage a versionless SOR sits on for a pipeline stage
 * code: the one named after that code's label, the same pairing the cutover
 * backfill (#330) made. Lets a stage-code move keep `flow_stage_id` in step
 * with `status`, so the board and Stage Visits never disagree with the deal.
 */
async function legacyFlowStageFor(saleTypeId, statusCode) {
  const stages = await pipelineStageService.getAllStages();
  const label = stages.find((s) => s.code === statusCode)?.label;

  const { data: flow, error: flowError } = await supabase
    .from("sales_flows")
    .select("id")
    .eq("sale_type_id", saleTypeId)
    .single();
  if (flowError) throw flowError;

  const { data: flowStage, error } = await supabase
    .from("flow_stages")
    .select("id")
    .eq("flow_id", flow.id)
    .eq("name", label ?? statusCode)
    .maybeSingle();
  if (error) throw error;
  if (!flowStage) {
    throw new Error(`This deal's flow has no Stage named ${label ?? statusCode}, so it cannot be moved there.`);
  }
  return flowStage.id;
}

/**
 * Whether this deal has ever changed Stage, from its own timeline.
 *
 * Not the same question as "is it on its flow's first Stage": a flow may loop
 * back to its own entry, so a deal can be sitting there having already been
 * round once. Changing a Sale Type is permitted only before the first move
 * (issue #36), and it is the history that answers that, not the position.
 */
async function hasEverMoved(opportunityId) {
  const { data, error } = await supabase
    .from("sales_opportunity_logs")
    .select("metadata")
    .eq("opportunity_id", opportunityId);
  if (error) throw error;

  return (data || []).some((log) => log.metadata?.event === "STAGE_CHANGED");
}

/**
 * The whole of a flow-built deal's stage move — the branch `updateStatus`
 * takes when the deal carries a Sale Type.
 *
 * A move traverses EXACTLY ONE EDGE (ADR 0006). There is no canonical path
 * between two arbitrary Stages in a graph, so the crossed-Stages interval the
 * global pipeline uses has no meaning here, and the only Stage evaluated is
 * the one being left. That is simpler than the interval rather than a
 * replacement for it.
 *
 *
 * The legacy gates — Sales Reference and ITB — are not
 * applied to flow-built deals. `stage_conditions` DO apply to flow-built
 * deals, because they are keyed to `flow_stages(id)`.
 */
async function moveAlongFlow(existing, nextStageId, actorId, { returnChoice = null, auto = false } = {}) {
  // Issue #83 — every rule this move is judged by (which Stages exist, which
  // edges are legal, what conditions gate the stage being left, where the
  // deal is won) is resolved from the SOR's OWN Flow Snapshot, not the live
  // flow. Editing the live flow after this deal registered must not change
  // what it is held to mid-run.
  const {
    stages,
    edges,
    wonStageId,
    awardStageId,
    contractStageId,
    conditions: snapshotConditions,
    actions: snapshotActions,
    stageFields: snapshotStageFields,
  } = await snapshotContextFor(existing);

  const from = stages.find((s) => s.id === existing.flow_stage_id) || null;
  const to = stages.find((s) => s.id === nextStageId) || null;
  if (!to) {
    throw new Error("That is not a Stage in this deal's flow.");
  }
  if (from?.id === to.id) return existing;

  if (from?.is_terminal) {
    throw new Error("A terminal stage cannot be left.");
  }

  // ADR 0006: a move traverses exactly one edge. There is no canonical path
  // between two Stages in a graph, so "is Qualified reachable from Lead" is
  // meaningless — only "did somebody draw that edge" is. Checked ahead of the
  // condition gate: an illegal move should refuse for being illegal, not
  // report itself as blocked by whatever conditions the destination
  // happens to carry.
  if (!isLegalMove(from?.id, to.id, edges)) {
    throw new Error(`${from?.name || "This stage"} cannot move straight to ${to.name}.`);
  }

  // Issue #390 — a Return must say what happens to the Stage's earlier work.
  // Issue #831 — a move skips gates only when it goes backward, not when it
  // follows a forward edge to a stage visited earlier. Only a Return asks.
  const isReturn = (await opportunityService.getReturnStageIds(existing.id)).includes(to.id);
  if (isReturn) assertReturnChoice(to, returnChoice);

  const isBackward = movesBackward(from, to, stages, edges);

  const currentVisit = await currentVisitFor(existing.id);
  let leavesThroughCostingSettled = false;
  if (!isBackward) {
    ({ leavesThroughCostingSettled } = await assertCanLeaveStage({
      existing,
      from,
      currentVisit,
      snapshotConditions,
      snapshotStageFields,
    }));
  }

  // 2. Perform move
  //
  // `status` is deliberately left alone here. It still holds a
  // crm_pipeline_stages code (see isRealizedOpportunity's comment above), and
  // the requireSalesReferenceOnStageMove trigger (migration 0011) fires
  // whenever `status` changes on UPDATE — writing a flow Stage's name into it
  // makes that trigger read the move as a global-pipeline transition and
  // demand a Sales Reference to "leave Lead", which a Sales Flow move was
  // never subject to. Display code that wants the current flow Stage's name
  // reads `flow_stage_id` against the loaded flow, not `status`.
  const patch = { flow_stage_id: to.id };

  // ADR 0048 — the flow's contract Stage (CA / PO on the Project flow) fills
  // in a blank Contract Date. The Won Stage no longer does. A date the Deal
  // Team typed in earlier is never overwritten.
  const stampsContractDate = contractStageId === to.id && !existing.contract_date;
  if (stampsContractDate) {
    patch.contract_date = getCurrentLocalDate();
  }

  // ADR 0048 — the flow's Notice of Award Stage fills in a blank Date of
  // Award. A date the Deal Team typed in earlier is never overwritten.
  // A Return carries the date through its own RPC.
  const stampsDateOfAward = awardStageId === to.id && !existing.date_of_award;
  if (stampsDateOfAward) {
    patch.date_of_award = getCurrentLocalDate();
  }

  // A Return's move and its choice commit together (sor_move_and_resume /
  // sor_move_and_start_fresh): a refused choice leaves the SOR where it was.
  // It lands before the entry Actions run, so a Start fresh's closed-off
  // action runs let those Actions fire again for the new visit.
  if (isReturn) {
    const rpcName = returnChoice === RETURN_CHOICE.START_FRESH ? "sor_move_and_start_fresh" : "sor_move_and_resume";
    const { error: returnChoiceError } = await supabase.rpc(rpcName, {
      p_opportunity_id: existing.id,
      p_flow_stage_id: to.id,
      p_contract_date: patch.contract_date ?? null,
      p_date_of_award: patch.date_of_award ?? null,
    });
    if (returnChoiceError) throw new Error(returnChoiceError.message.replace(/^(Resume|Start fresh): /, ""));
  }

  const { data, error } = await (isReturn
    ? supabase.from("sales_opportunities").select(PARTICIPANT_SELECT).eq("id", existing.id)
    : supabase.from("sales_opportunities").update(patch).eq("id", existing.id).select(PARTICIPANT_SELECT)
  ).single();
  if (error) throw error;

  // #272: the bid is submitted the moment the SOR leaves through a met Costing settled.
  // A failure here must not undo or fail the move; the stamp is only a timeline switch.
  if (leavesThroughCostingSettled) {
    const { error: submittedError } = await supabase.rpc("costing_mark_bid_submitted", {
      p_opportunity_id: existing.id,
    });
    if (submittedError) console.error("costing_mark_bid_submitted failed", submittedError);
  }

  const fromName = from?.name || "—";
  const stageChangeEvent = {
    event: "STAGE_CHANGED",
    from: from?.id ?? null,
    to: to.id,
    employeeId: actorId,
    stampedContractDate: stampsContractDate,
    stampedDateOfAward: stampsDateOfAward,
    ...(isReturn ? { returnChoice } : {}),
    ...(auto ? { auto: true } : {}),
  };
  const returnChoiceLabel =
    returnChoice === RETURN_CHOICE.START_FRESH ? " (started fresh)" : " (resumed previous work)";
  await opportunityService.addSystemNote(
    existing.id,
    `Stage moved: ${fromName} → ${to.name}${isReturn ? returnChoiceLabel : ""}${auto ? " (moved automatically)" : ""}`,
    stageChangeEvent,
    actorId,
  );

  systemAuditLogService.addSystemEvent(
    "OPPORTUNITY",
    existing.id,
    `${auditLabel(existing)}: ${fromName} → ${to.name}`,
    stageChangeEvent,
    actorId,
  ).catch(console.error);

  // 2b. Issue #204 Part 2 — leaving a Stage skips any of its still-`pending`
  // "When confirmed" runs: they were never decided while the deal sat here,
  // and re-entering later must not re-offer them (the unique constraint on
  // sor_action_runs is per (opportunity, stage, action), not per-visit, so
  // this also guarantees story 19 — a skipped action isn't re-offered on
  // loop-back).
  if (currentVisit) {
    const { data: pendingRuns, error: pendingRunsError } = await supabase
      .from("sor_action_runs")
      .select("id, action_id")
      .eq("stage_visit_id", currentVisit.id)
      .eq("outcome", "pending");
    if (pendingRunsError) {
      console.error("Failed to load pending action runs:", pendingRunsError);
    } else {
      for (const pendingRun of pendingRuns || []) {
        const { error: skipError } = await supabase.rpc("sor_finish_action_run", {
          p_run_id: pendingRun.id,
          p_outcome: "skipped",
        });
        if (skipError) {
          console.error("sor_finish_action_run (auto-skip) failed:", skipError);
          continue;
        }
        await opportunityService.addSystemNote(
          existing.id,
          `Not created: left ${fromName} undecided.`,
          { event: "ACTION_RUN_SKIPPED", stageId: from.id, actionId: pendingRun.action_id, runId: pendingRun.id },
          actorId,
        ).catch(() => {});
      }
    }
  }

  // 3. Execute Stage Actions (Automations) for the new stage — read from the
  // SOR's own snapshot (issue #83), not the live table, so entering a Stage
  // fires the automations agreed at registration time and not ones added
  // since.
  //
  // Issue #409 — the actual run (begin, notify-or-create, finish) happens in
  // ONE server-side call, `sor_run_stage_actions`, inside its own Postgres
  // transaction. Before this, each action's begin/create/finish was its own
  // awaited round-trip from the browser; a mover closing the tab mid-loop
  // left the rest of the Stage's actions with no run row at all — not
  // created, not failed — and the fire-once gate then refused to ever offer
  // them again. Now the RPC either returns (everything on this Stage is
  // created-or-failed) or the whole call never happened (nothing began, so
  // the fire-once gate still lets a retry pick it all up).
  const failedStageActionReasons = [];
  const failedStageActions = await runStageActionsOnEntry({ existing, to, snapshotActions, actorId, failureReasons: failedStageActionReasons });
  // ADR 0048 — reaching the Won Stage with no Contract Date is allowed, but the
  // Deal Team is warned: no commission rate is fixed until it is typed in.
  const wonWithoutContractDate = wonStageId === to.id && !existing.contract_date && !patch.contract_date;
  return { ...data, failedStageActions, failedStageActionReasons, wonWithoutContractDate };
}

/**
 * Runs the Actions of `to`, the Stage a deal has just entered, from its Flow
 * Snapshot (#204, #409). Shared by a stage move and by registration (SOR-245:
 * a deal registered onto a Stage with Actions got no run, so its Actions never
 * fired). Returns the names of the Actions that failed. It never throws.
 * `failureReasons`, when given, collects { name, reason } for each failure the
 * database could explain (#896).
 */
async function runStageActionsOnEntry({ existing, to, snapshotActions, actorId, failureReasons }) {
  const failedStageActions = [];
  let actionsAttempted = false;
  try {
    const actions = runnableActionsForSnapshotStage(snapshotActions, to.id);
    if (actions.length > 0) {
      const newVisit = await currentVisitFor(existing.id).catch(() => null);

      actionsAttempted = true;
      // Issue #204 — template context shared by title/description rendering
      // for every action on this Stage entry. Kept in sync with
      // TEMPLATE_VARIABLES in src/constants/taskTemplates.js.
      const templateContext = {
        salesReference: existing.sales_reference,
        projectTitle: existing.project_title,
        company: existing.client_name,
        stageName: to.name,
        dealOwnerName: existing.deal_owner_name || existing.owner_name || null,
        saleType: existing.sale_type || null,
      };

      // Every action's payload is assembled client-side (title/description
      // rendering — issue #204/#408's token vocabulary stays in JS — plus
      // Decider resolution and Group Task member lists), then sent as one
      // batch. sor_run_stage_actions applies sor_begin_action_run's
      // fire-once gate per action itself, so an action already begun by an
      // earlier partial run is skipped there, not here.
      const actionsPayload = actions.map((action) => {
        const config = action.config || {};
        const dealTitle = stageActionTaskTitle({
          salesReference: existing.sales_reference,
          projectTitle: existing.project_title,
        });
        const isConfirm = config.confirmMode === "confirm";
        // Spec: "the Deal Owner by default" — an unset decider is not "no
        // one may decide", it's the default selector.
        const deciderSelectors = config.decider?.length
          ? config.decider
          : [{ type: "role", role: "deal_owner" }];

        const payload = {
          action_id: action.id,
          kind: action.kind,
          name: stageActionName(action, templateContext),
          confirm: isConfirm,
        };

        if (isConfirm) {
          payload.decider = deciderSelectors;
          payload.stage_name = to.name;
          return payload;
        }

        if (action.kind === "create_group_task") {
          const members = config.members?.length > 0
            ? config.members
            : [{ employeeId: actorId, role: "Assignee", taskDescription: "Complete action" }];
          payload.group_title = renderActionTitle(action, templateContext);
          payload.group_description = config.descriptionTemplate || config.description
            ? renderTemplate(config.descriptionTemplate || config.description, templateContext)
            : "";
          payload.created_by = actorId;
          // One row per person: the table allows a person once per Group Task, and the first entry wins.
          payload.members = members.filter((m, i) => members.findIndex((o) => o.employeeId === m.employeeId) === i).map((m) => ({
            employee_id: m.employeeId,
            task_description: m.taskDescription || "",
            checklist: m.checklist || null,
            role: m.role || null,
            custom_role: m.customRole || null,
          }));
          payload.template_id = config.templateId || null;
          if (config.dueDateOffsetDays) {
            const due = new Date();
            due.setDate(due.getDate() + parseInt(config.dueDateOffsetDays));
            payload.due_date = due.toISOString();
          }
        } else if (action.kind === "create_individual_task") {
          const title = renderActionTitle(action, templateContext);
          // Back-compat: see buildAndCreateActionTask's own comment on this.
          const description = config.descriptionTemplate || config.description
            ? renderTemplate(config.descriptionTemplate || config.description, templateContext)
            : config.title
              ? renderTemplate(config.title, templateContext)
              : "";
          payload.task_description = description || title || dealTitle;
          payload.project_title = title || dealTitle;
          payload.category_id = config.categoryId || null;
          payload.logged_by = config.loggedById || actorId;
          payload.priority = config.priority || "MEDIUM";
          payload.checklist = config.checklist || null;
          if (config.dueOffsetDays) {
            const due = new Date();
            due.setDate(due.getDate() + parseInt(config.dueOffsetDays));
            payload.end_at = due.toISOString();
          }
        }

        return payload;
      });

      // "When confirmed" Deciders are resolved here (needs the employees/
      // groups tables) and their ids sent along so the RPC can write the
      // decision-due notification directly, in the same transaction as the
      // run it belongs to.
      for (const payload of actionsPayload) {
        if (payload.kind === "create_group_task" && !payload.confirm) {
          const action = actions.find((a) => a.id === payload.action_id);
          payload.evaluator_id = await resolveEvaluatorId(action?.config?.evaluator, existing);
        }
        if (!payload.confirm) continue;
        payload.decider_ids = await resolveDeciderIds(payload.decider, existing);
        const action = actions.find((a) => a.id === payload.action_id);
        payload.notification_title = renderActionTitle(action, templateContext) || stageActionTaskTitle({
          salesReference: existing.sales_reference,
          projectTitle: existing.project_title,
        });
      }

      const { data: runResult, error: runError } = await supabase.rpc("sor_run_stage_actions", {
        p_opportunity_id: existing.id,
        p_stage_id: to.id,
        p_stage_visit_id: newVisit?.id ?? null,
        p_actions: actionsPayload,
      });

      if (runError) {
        // The whole batch never ran (e.g. the caller lost full access
        // mid-move) — nothing began, so every action is unaccounted for,
        // same as the pre-#409 "reading the guard failed" case below.
        console.error("sor_run_stage_actions failed:", runError);
        for (const action of actions) {
          const name = stageActionName(action, templateContext);
          if (!failedStageActions.includes(name)) failedStageActions.push(name);
        }
      } else {
        for (const name of runResult?.failed || []) failedStageActions.push(name);
        for (const failure of runResult?.failed_reasons || []) {
          failureReasons?.push({ name: failure.name, reason: failure.reason });
        }

        // The RPC already created the task/group task and marked the run —
        // that part survives the mover leaving. What's left is best-effort
        // narration (system note, Stage Participant window): its own
        // failure mode stays "note/window maybe missing", never "task never
        // created".
        for (const created of runResult?.created || []) {
          const action = actions.find((a) => a.id === created.action_id);
          const payload = actionsPayload.find((p) => p.action_id === created.action_id);
          if (!action || !payload) continue;
          const config = action.config || {};
          try {
            if (created.kind === "create_individual_task" && created.task_id) {
              await opportunityService.addSystemNote(
                existing.id,
                `Task "${payload.project_title}" created on entering Stage: ${to.name}.`,
                { event: "STAGE_ACTION_TASK_CREATED", stageId: to.id, actionId: action.id, taskId: created.task_id },
                actorId,
              );
              const loggedById = payload.logged_by;
              // Issue #204 Part 2's own createTask flow sends TASK_ASSIGNED
              // when the mover assigns someone else; sor_run_stage_actions
              // inserts the task directly, so that notification is sent
              // here instead, best-effort, same as everything else in this
              // follow-up loop.
              if (loggedById && loggedById !== actorId) {
                await notificationService.createNotification({
                  recipient_id: loggedById,
                  sender_id: actorId,
                  type: "TASK_ASSIGNED",
                  title: "New Task Assigned",
                  message: `A Stage Action assigned you a new task: "${payload.task_description}".`,
                  reference_id: created.task_id,
                });
              }
              if (newVisit?.id && loggedById) {
                await sorStageParticipantService.openWindow(
                  {
                    opportunityId: existing.id,
                    employeeId: loggedById,
                    source: "action",
                    sourceId: action.id,
                    openedVisitId: newVisit.id,
                    access: config.access,
                    notify: loggedById === actorId,
                  },
                  actorId,
                );
              }
            } else if (created.kind === "open_purchase_request" && created.request_id) {
              await notePurchaseRequestOpened(existing.id, to, action.id, created.request_id, actorId);
            } else if ((created.kind === "open_costing_matrix" || created.kind === "evaluate_specification") && created.matrix_id) {
              await noteCostingMatrixOpened(existing.id, to, action.id, created.matrix_id, actorId);
            } else if (created.kind === "create_group_task" && created.group_task_id) {
              await opportunityService.addSystemNote(
                existing.id,
                `Group Task "${payload.group_title}" created on entering Stage: ${to.name}.`,
                { event: "STAGE_ACTION_TASK_CREATED", stageId: to.id, actionId: action.id, groupTaskId: created.group_task_id },
                actorId,
              );
              if (newVisit?.id) {
                for (const calledInId of groupTaskCalledIn(
                  (payload.members || []).map((m) => m?.employee_id),
                  payload.evaluator_id,
                  existing.deal_owner_id,
                )) {
                  await sorStageParticipantService.openWindow(
                    {
                      opportunityId: existing.id,
                      employeeId: calledInId,
                      source: "action",
                      sourceId: action.id,
                      openedVisitId: newVisit.id,
                      access: config.access,
                      notify: false,
                    },
                    actorId,
                  );
                }
              }
            }
          } catch (err) {
            console.error("Stage Action follow-up (note/window/notify) failed:", err);
          }
        }
      }
    }
  } catch (err) {
    // Reading the guard or loading a service failed before any action ran:
    // every action on this Stage is then unaccounted for.
    console.error("Failed to execute stage actions:", err);
    if (!actionsAttempted) {
      const entryContext = {
        salesReference: existing.sales_reference,
        projectTitle: existing.project_title,
        company: existing.client_name,
        stageName: to.name,
        dealOwnerName: existing.deal_owner_name || existing.owner_name || null,
        saleType: existing.sale_type || null,
      };
      for (const action of runnableActionsForSnapshotStage(snapshotActions, to.id)) {
        const name = stageActionName(action, entryContext);
        if (!failedStageActions.includes(name)) failedStageActions.push(name);
      }
    }
  }

  return failedStageActions;
}

/**
 * Issue #390/#391 — refuses a Return made without an available choice, naming
 * what is needed. `needsReturnChoice` lets a caller that skipped the prompt
 * open it.
 */
function assertReturnChoice(to, returnChoice) {
  if (AVAILABLE_RETURN_CHOICES.includes(returnChoice)) return;
  const error = new Error(
    `${to.name} was visited before — choose Resume previous work or Start fresh to return to it.`,
  );
  error.needsReturnChoice = true;
  throw error;
}

/**
 * The gate on the Stage being left: its required Stage Fields, then its
 * blocking Stage Conditions, each refusal naming what is missing. A Return
 * skips it (#390).
 */
async function assertCanLeaveStage({ existing, from, currentVisit, snapshotConditions, snapshotStageFields }) {
  // 1. Evaluate Stage Conditions for the stage being left — from the SOR's
  // own snapshot; only the per-deal evidence (attachments, members, status
  // rows) is read live, since that's evidence about the deal, not the flow.
  const conditionsForFrom = conditionsForSnapshotStage(snapshotConditions, from.id);
  const { attachments, members, statusRowsByCondition } = await gateEvidenceFor(
    existing.id,
    conditionsForFrom,
    { stageVisitId: currentVisit?.id },
  );

  // 0. Stage Fields (issue #203, story 21/24): a required field left blank
  // refuses the move before conditions are even checked, naming what's
  // empty — "Fill in: …". Custom fields are read from this visit's saved
  // values; an `sor`-source field reads the SOR itself (it writes straight
  // through the single-field save, never through a visit row).
  const fieldsForFrom = (snapshotStageFields || []).filter((f) => f.stage_id === from.id);
  let visitValues = {};
  if (fieldsForFrom.some((f) => f.source === "custom") && currentVisit) {
    const { data: valueRows, error: valuesError } = await supabase
      .from("sor_stage_field_values")
      .select("field_id, value")
      .eq("stage_visit_id", currentVisit.id);
    if (valuesError) throw valuesError;
    for (const row of valueRows || []) visitValues[row.field_id] = row.value;
  }
  const missingFields = missingStageFields(fieldsForFrom, { opportunity: existing, visitValues });
  if (missingFields.length > 0) {
    const error = new Error(`Fill in: ${missingFields.map((f) => f.label).join(", ")}.`);
    error.isGateBlock = true;
    error.missingStageFields = missingFields;
    throw error;
  }

  const missing = [];
  const conditions = blockingConditions(conditionsForFrom);
  const hasInclusions = await resolveHasInclusions(conditions, existing.id);
  const hasPurchasing = await resolveHasPurchasing(conditions, existing.id);
  const purchaseRequestItems = await resolvePurchaseRequestItems(conditions, existing.id);
  // Read for every active Costing condition on the Stage, required or not: a met one
  // stamps "bid submitted" below when the SOR leaves through it.
  const costingInputs = await resolveCostingInputs(conditionsForFrom, existing.id);
  const orderInputs = await resolveOrderInputs(conditions, existing.id);

  for (const condition of conditions) {
    const result = evaluateCondition(condition, {
      opportunity: existing,
      attachments,
      members,
      statusRow: statusRowsByCondition[condition.id] ?? null,
      hasInclusions,
      hasPurchasing,
      purchaseRequestItems,
      costingInputs,
      orderInputs,
    });
    if (result.status === CONDITION_STATUS.UNSATISFIED) {
      missing.push({ stage: from, condition, ...(result.detail ? { detail: result.detail } : {}) });
    }
  }

  if (missing.length > 0) {
    // Named, not generic — a "required items missing" toast with nothing
    // named in it sends whoever is blocked hunting for what changed. A
    // condition's optional reference link (issue #50's own config) rides
    // along here too, since a toast is the only surface a Flow deal's
    // stage control has for a blocked move.
    const details = missing
      .map(({ condition, detail }) => {
        const link = condition.config?.referenceLink;
        const why = (detail?.messages ?? []).map((m) => m.replace(/.$/, "")).join("; ");
        if (why) return `${condition.label} — ${why}`;
        return link ? `${condition.label} (${link})` : condition.label;
      })
      .join(", ");
    const error = new Error(`Cannot leave ${from.name} — missing: ${details}.`);
    error.isGateBlock = true;
    error.missingConditions = missing;
    throw error;
  }

  // Leaving through a met Costing settled submits the bid (#272): the caller stamps it
  // once the move has landed.
  return {
    leavesThroughCostingSettled: conditionsForFrom.some(
      (c) =>
        c.kind === CONDITION_KINDS.COSTING_SETTLED &&
        evaluateCondition(c, { opportunity: existing, costingInputs }).status === CONDITION_STATUS.SATISFIED,
    ),
  };
}

/**
 * Issue #204 Part 2 — resolves a "When confirmed" action's `config.decider`
 * selectors (resolvePeople.js's shape: {type:'employee'|'group', id}) to
 * live employee ids, for both the notify-on-pending step and the client-side
 * refusal in `decideAction` (defense in depth — `sor_decide_action_run`'s
 * own check is the real gate).
 */
async function resolveDeciderIds(deciderSelectors, opportunity) {
  if (!deciderSelectors || deciderSelectors.length === 0) return [];
  const [{ data: employees, error: employeesError }, groups] = await Promise.all([
    supabase.from("employees").select("id, department, sub_department, is_deleted"),
    employeeGroupService.list(),
  ]);
  if (employeesError) throw employeesError;
  const groupMembersById = {};
  for (const group of groups) {
    groupMembersById[group.id] = { employeeIds: group.employeeIds, teams: group.teams };
  }
  return resolvePeople(deciderSelectors, {
    employees: employees || [],
    groupMembersById,
    opportunity,
  });
}

/**
 * Everyone a Stage Action's Group Task calls into the SOR: its members and, if
 * they are not already one of them, the evaluator, who has to see the deal to
 * rate the work. The Deal Owner already sees the deal, so naming them as the
 * evaluator opens no window (it would only add the deal to their My SORs).
 */
function groupTaskCalledIn(memberIds, evaluatorId, dealOwnerId) {
  const ids = new Set(memberIds.filter(Boolean));
  if (evaluatorId && evaluatorId !== dealOwnerId) ids.add(evaluatorId);
  return [...ids];
}

/**
 * Who rates a Stage Action's Group Task: the first person the action's
 * `config.evaluator` selectors resolve to. Null when none is configured or it
 * resolves to nobody — the database then falls back to the SOR's Deal Owner.
 */
async function resolveEvaluatorId(evaluatorSelectors, opportunity) {
  if (!evaluatorSelectors || evaluatorSelectors.length === 0) return null;
  const ids = await resolveSelectorIds(evaluatorSelectors, opportunity);
  return ids[0] ?? null;
}

/**
 * Issue #204 Part 3 — resolves a Follow-up Cadence's `recipients` selectors
 * to live employee ids, the same shape `resolveDeciderIds` resolves a
 * "When confirmed" action's Decider — kept separate rather than shared so a
 * change to one selector list's resolution never silently changes the
 * other's.
 */
async function resolveSelectorIds(selectors, opportunity) {
  if (!selectors || selectors.length === 0) return [];
  const [{ data: employees, error: employeesError }, groups] = await Promise.all([
    supabase.from("employees").select("id, department, sub_department, is_deleted"),
    employeeGroupService.list(),
  ]);
  if (employeesError) throw employeesError;
  const groupMembersById = {};
  for (const group of groups) {
    groupMembersById[group.id] = { employeeIds: group.employeeIds, teams: group.teams };
  }
  return resolvePeople(selectors, {
    employees: employees || [],
    groupMembersById,
    opportunity,
  });
}

/** Every employee id on `opportunity`'s Deal Team (resolvePeople.js's DEAL_TEAM_ROLES columns), deduplicated. */
function dealTeamIds(opportunity) {
  const ids = new Set();
  for (const { columns } of Object.values(DEAL_TEAM_ROLES)) {
    for (const column of columns) {
      if (opportunity[column] != null) ids.add(String(opportunity[column]));
    }
  }
  return [...ids];
}

/**
 * Issue #204 Part 2 — the one place either action kind's title is derived
 * from its config, shared by `buildAndCreateActionTask` (what Create
 * actually builds) and `getPendingActionsForActor` (the Decider card's
 * preview of what Create will build) so the two can never drift apart —
 * spec: "Create makes exactly what the automatic action would."
 */
/**
 * #901: the title the decision-due notice was written with (the same template
 * the payload uses in sor_run_stage_actions), so the decided notice can be found.
 */
function decisionNoticeTitle(action, templateContext) {
  return (
    renderActionTitle(action, templateContext) ||
    stageActionTaskTitle({ salesReference: templateContext.salesReference, projectTitle: templateContext.projectTitle })
  );
}

function renderActionTitle(action, templateContext) {
  const config = action.config || {};
  const dealTitle = stageActionTaskTitle({
    salesReference: templateContext.salesReference,
    projectTitle: templateContext.projectTitle,
  });
  if (action.kind === "create_group_task") {
    return config.titleTemplate || config.title ? renderTemplate(config.titleTemplate || config.title, templateContext) : dealTitle;
  }
  return config.titleTemplate || config.projectTitle ? renderTemplate(config.titleTemplate || config.projectTitle, templateContext) : dealTitle;
}

/**
 * Issue #204 Part 2 — the ONE builder both the automatic path (moveAlongFlow's
 * action loop) and the "create" half of `decideAction` call, so a decided
 * Create produces exactly what an automatic run would have. Performs the
 * side effects (task creation, sor_finish_action_run, system note) and
 * pushes onto `failedStageActions` on failure.
 */
async function buildAndCreateActionTask(action, existing, to, actorId, runRow, templateContext, failedStageActions) {
  const config = action.config || {};

  if (action.kind === "create_group_task") {
    const { groupTaskService } = await import("./groupTaskService");
    const payload = {
      title: renderActionTitle(action, templateContext),
      description: config.descriptionTemplate || config.description
        ? renderTemplate(config.descriptionTemplate || config.description, templateContext)
        : "",
      createdBy: actorId,
      evaluatorId: (await resolveEvaluatorId(config.evaluator, existing)) ?? existing.deal_owner_id ?? null,
      templateId: config.templateId || null,
      members: (config.members?.length > 0 ? config.members : [{ employeeId: actorId, role: "Assignee", taskDescription: "Complete action" }])
        .filter((m, i, all) => all.findIndex((o) => o.employeeId === m.employeeId) === i),
      opportunityId: existing.id,
      stageActionId: action.id,
      stageVisitId: runRow?.stage_visit_id ?? null,
    };
    if (config.dueDateOffsetDays) {
      const due = new Date();
      due.setDate(due.getDate() + parseInt(config.dueDateOffsetDays));
      payload.dueDate = due.toISOString();
    }

    const groupTask = await groupTaskService.createGroupTask(payload).catch((err) => {
      console.error("Stage Action failed:", err);
      failedStageActions?.push(stageActionName(action, templateContext));
      return null;
    });

    const groupTaskId = groupTask ? (groupTask.id ?? groupTask.data?.id ?? null) : null;
    const { error: finishError } = await supabase.rpc("sor_finish_action_run", {
      p_run_id: runRow.id,
      p_outcome: groupTask ? "created" : "failed",
      p_group_task_id: groupTaskId,
    });
    if (finishError) console.error("sor_finish_action_run failed:", finishError);

    if (groupTask) {
      await opportunityService.addSystemNote(
        existing.id,
        `Group Task "${payload.title}" created on entering Stage: ${to.name}.`,
        { event: "STAGE_ACTION_TASK_CREATED", stageId: to.id, actionId: action.id, groupTaskId },
        actorId
      ).catch(() => {});

      // Issue #294: every assignee/member on this action task becomes a
      // Stage Participant, windowed by the action's own `config.access`.
      if (runRow?.stage_visit_id) {
        for (const calledInId of groupTaskCalledIn(
          payload.members.map((m) => m?.employeeId),
          payload.evaluatorId,
          existing.deal_owner_id,
        )) {
          await sorStageParticipantService.openWindow(
            {
              opportunityId: existing.id,
              employeeId: calledInId,
              source: "action",
              sourceId: action.id,
              openedVisitId: runRow.stage_visit_id,
              access: config.access,
              // groupTaskService.createGroupTask already sent this member a
              // GROUP_ASSIGNED that names the task and opens it.
              notify: false,
            },
            actorId,
          ).catch((err) => console.error("openWindow failed for action task:", err));
        }
      }
    }
  } else if (action.kind === "create_individual_task") {
    const { taskService } = await import("./taskService");
    const title = renderActionTitle(action, templateContext);
    // Back-compat: an individual-task automation's config.title never named
    // the task's title (that's config.projectTitle/titleTemplate — see the
    // comment on projectTitle below) but it did name the task's
    // description in the pre-#204 builder. Kept so an existing automation's
    // saved config.title still shows up somewhere on the created task.
    const description = config.descriptionTemplate || config.description
      ? renderTemplate(config.descriptionTemplate || config.description, templateContext)
      : config.title
        ? renderTemplate(config.title, templateContext)
        : "";
    const payload = {
      taskDescription: description || title,
      categoryId: config.categoryId,
      priority: config.priority || "MEDIUM",
      checklist: config.checklist || null,
      projectTitle: title,
      loggedById: config.loggedById || actorId,
      submittedById: actorId,
      opportunityId: existing.id,
      stageActionId: action.id,
      stageVisitId: runRow?.stage_visit_id ?? null,
      // Issue #404 — routes the insert through sor_create_stage_action_task
      // instead of the mover's own tasks-insert permissions, so the run's id
      // must be known before the task exists.
      stageActionRunId: runRow.id,
    };
    if (config.dueOffsetDays) {
      const due = new Date();
      due.setDate(due.getDate() + parseInt(config.dueOffsetDays));
      payload.endAt = due.toISOString();
    }

    // sor_create_stage_action_task marks the run `created` itself, atomically
    // with the insert; only a failure still needs sor_finish_action_run here.
    const task = await taskService.createTask(payload).catch((err) => {
      console.error("Stage Action failed:", err);
      failedStageActions?.push(stageActionName(action, templateContext));
      return null;
    });

    const taskId = task ? (task.id ?? task.data?.id ?? null) : null;
    if (!task) {
      const { error: finishError } = await supabase.rpc("sor_finish_action_run", {
        p_run_id: runRow.id,
        p_outcome: "failed",
      });
      if (finishError) console.error("sor_finish_action_run failed:", finishError);
    }

    if (task) {
      await opportunityService.addSystemNote(
        existing.id,
        `Task "${title}" created on entering Stage: ${to.name}.`,
        { event: "STAGE_ACTION_TASK_CREATED", stageId: to.id, actionId: action.id, taskId },
        actorId
      ).catch(() => {});

      // Issue #294: the task's assignee becomes a Stage Participant.
      if (runRow?.stage_visit_id && payload.loggedById) {
        await sorStageParticipantService.openWindow(
          {
            opportunityId: existing.id,
            employeeId: payload.loggedById,
            source: "action",
            sourceId: action.id,
            openedVisitId: runRow.stage_visit_id,
            access: config.access,
            // `taskService.createTask` already sent this person a
            // TASK_ASSIGNED naming the task and opening it, because a Stage
            // Action always submits on someone else's behalf
            // (submittedById = the mover, loggedById = the assignee). Adding
            // "Added to a deal" beside it is two notifications for one event,
            // and the vaguer of the two. When the assignee IS the mover no
            // TASK_ASSIGNED is sent, so the call-in still speaks for itself.
            notify: payload.submittedById === payload.loggedById,
          },
          actorId,
        ).catch((err) => console.error("openWindow failed for action task:", err));
      }
    }
  } else {
    // No branch matched this action's kind. Before this existed the run row
    // stayed `pending` forever: nothing was created, nothing was named to
    // the person who moved the SOR, and the fire-once gate meant re-entering
    // the Stage would not retry it either. A kind this builder does not
    // implement is a defect, so it fails loudly and lands in the same "create
    // them by hand" toast a failed create already uses.
    console.error("Stage Action has no builder for kind:", action.kind);
    failedStageActions?.push(stageActionName(action, templateContext));
    const { error: finishError } = await supabase.rpc("sor_finish_action_run", {
      p_run_id: runRow.id,
      p_outcome: "failed",
    });
    if (finishError) console.error("sor_finish_action_run failed:", finishError);
  }
}

/**
 * Issue #304 — the SOR's note that a Stage Action opened its Purchase Request.
 * `sor_open_purchase_request` reads the action's saved config itself, so this
 * note is all the client adds.
 */
function notePurchaseRequestOpened(opportunityId, stage, actionId, requestId, actorId) {
  return opportunityService.addSystemNote(
    opportunityId,
    `Purchase Request opened on entering Stage: ${stage.name}.`,
    { event: "STAGE_ACTION_PURCHASE_REQUEST_OPENED", stageId: stage.id, actionId, requestId },
    actorId,
  );
}

/**
 * Issue #462 — the SOR's note that a Stage Action opened (or topped up) its Costing Matrix.
 * `sor_open_costing_matrix` reads the action's saved config itself, so this note is all the client adds.
 */
function noteCostingMatrixOpened(opportunityId, stage, actionId, matrixId, actorId) {
  return opportunityService.addSystemNote(
    opportunityId,
    `S0 Evaluation opened on entering Stage: ${stage.name}.`,
    { event: "STAGE_ACTION_COSTING_MATRIX_OPENED", stageId: stage.id, actionId, matrixId },
    actorId,
  );
}

/** How a failed Stage Action is named to the person who moved the SOR. */
function stageActionName(action, templateContext) {
  const config = action?.config ?? {};
  const named = config.title || config.projectTitle;
  // #933: fill {{...}} the same way the task title is filled.
  if (typeof named === "string" && named.trim()) {
    return (templateContext ? renderTemplate(named, templateContext) : named).trim();
  }
  if (action?.kind === "open_purchase_request") return "Purchase Request";
  if (action?.kind === "open_costing_matrix") return "S0 Evaluation";
  if (action?.kind === "evaluate_specification") return "Evaluation of Specification";
  return action?.kind === "create_group_task" ? "Group task" : "Individual task";
}

/**
 * For an update of `ids` to `targetSnapshotId`: each SOR with the Stage it sits
 * at and the Actions the target added there (#846). Empty `added` for a move
 * back, or for a Stage with nothing new.
 */
async function planVersionUpdate(ids, targetSnapshotId) {
  if (!ids?.length) return { items: [] };
  const { data: target, error: targetError } = await supabase
    .from("flow_snapshots")
    .select("id, version, version_minor, snapshot_data")
    .eq("id", targetSnapshotId)
    .single();
  if (targetError) throw targetError;
  // A chunk of ids at a time: hundreds of picked SORs in one address pass its length limit.
  const sors = await fetchAllRowsIn(ids, (chunk) =>
    supabase
      .from("sales_opportunities")
      .select("id, sales_reference, project_title, client_name, sale_type_id, deal_owner_id, flow_stage_id, flow_snapshot_id")
      .in("id", chunk)
      .order("id"),
  );
  // The Sale Type is its own row; the action templates want its name (#882).
  const saleTypeIds = [...new Set((sors || []).map((o) => o.sale_type_id).filter(Boolean))];
  const { data: saleTypes, error: saleTypeError } = saleTypeIds.length
    ? await supabase.from("sale_types").select("id, name").in("id", saleTypeIds)
    : { data: [], error: null };
  if (saleTypeError) throw saleTypeError;
  const saleTypeNameById = new Map((saleTypes || []).map((t) => [t.id, t.name]));
  const sorRows = (sors || []).map((o) => ({ ...o, sale_type: saleTypeNameById.get(o.sale_type_id) || null }));
  const sourceIds = [...new Set(sorRows.map((o) => o.flow_snapshot_id).filter(Boolean))];
  const { data: sources, error: sourceError } = sourceIds.length
    ? await supabase.from("flow_snapshots").select("id, version, version_minor, snapshot_data").in("id", sourceIds)
    : { data: [], error: null };
  if (sourceError) throw sourceError;
  const sourceById = new Map((sources || []).map((s) => [s.id, s]));
  const targetStages = target.snapshot_data?.stages || [];
  const items = sorRows.map((sor) => ({
    sor,
    stage: targetStages.find((st) => st.id === sor.flow_stage_id) || { id: sor.flow_stage_id, name: "" },
    added: addedActionsForStage({
      source: sourceById.get(sor.flow_snapshot_id),
      target,
      stageId: sor.flow_stage_id,
    }),
  }));
  return { items };
}

function currentStageId(opportunity) {
  return opportunity?.flow_stage_id || opportunity?.status;
}

/**
 * D42 — a `deadline` condition's "entry into the Stage" timestamp: the
 * most recent STAGE_CHANGED note landing this opportunity on its current
 * Stage (`metadata.to`), the same note `updateStatus` already writes on
 * every move. A deal still sitting on its very first Stage never got one —
 * nothing moved it there — so its own `created_at` stands in. No new
 * timestamp column, per D42.
 */
function stageEnteredAt(opportunity, logs) {
  const entries = (logs || [])
    .filter(
      (log) => log.metadata?.event === "STAGE_CHANGED" && log.metadata?.to === currentStageId(opportunity),
    )
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  return entries[0]?.created_at || opportunity.created_at;
}

/**
 * Every active `deadline` condition on each of the given opportunities'
 * own current Stage, evaluated against "now" (`deadlineStatus`, ticket 1).
 * Shared by the board countdown (`getDeadlineStatuses`) and the
 * approach/breach notification check (`checkDeadlineNotifications`, ticket
 * 7) so both read the same evaluation rather than each re-deriving it —
 * same reasoning as `gateContext` for the blocking kinds.
 *
 * Returns `{ [opportunityId]: Array<{ condition, daysRemaining, isBreached,
 * isApproaching }> }` — a Stage carrying more than one `deadline`
 * condition is unusual (the spec's own examples never configure two on
 * the same Stage) but not disallowed, so this returns all of them rather
 * than assuming one.
 */
async function deadlineEvaluations(opportunities) {
  if (opportunities.length === 0) return {};
  // Stage Conditions only ever hang off Sales Flow Stages, so only a deal
  // carrying a `flow_stage_id` can have one. A legacy pipeline deal's
  // `status` is a code ("LEAD"), never a `flow_stages.id`, and feeding it
  // into this uuid IN-list is what made the board's first read 22P02 —
  // same reasoning as `getBlockedDeals`. Legacy deals fall through with no
  // deadline entry, which is what "no Stage Conditions" already means.
  const stageIds = [...new Set(opportunities.map((o) => o.flow_stage_id).filter(Boolean))];
  if (stageIds.length === 0) return {};

  const { conditions, conditionsByStage } = await conditionsByStageFor(stageIds, (query) =>
    query.eq("kind", CONDITION_KINDS.DEADLINE),
  );
  if (conditions.length === 0) return {};

  const opportunityIds = opportunities.map((o) => o.id);
  // Only the move notes: `stageEnteredAt` reads nothing else.
  const logs = await logsForSors(opportunityIds, (query) => query.eq("metadata->>event", "STAGE_CHANGED"));

  const logsByOpportunity = groupBy(logs, "opportunity_id");

  // The notice names the Stage the deal is on (SA8); its status is the old
  // pipeline's and says "Lead" on every Flow Canvas deal.
  const { data: stageRows, error: stageError } = await supabase.from("flow_stages").select("id, name").in("id", stageIds);
  if (stageError) throw stageError;
  const stageNameById = new Map((stageRows || []).map((row) => [row.id, row.name]));

  const now = new Date().toISOString();
  const result = {};
  for (const opportunity of opportunities) {
    const stageConditions = conditionsByStage[currentStageId(opportunity)];
    if (!stageConditions || stageConditions.length === 0) continue;

    const enteredAt = stageEnteredAt(opportunity, logsByOpportunity[opportunity.id]);
    const stageName = stageNameById.get(opportunity.flow_stage_id) || null;
    result[opportunity.id] = stageConditions.map((condition) => ({
      condition,
      enteredAt,
      stageName,
      ...deadlineStatus(condition, { enteredAt, asOf: now }),
    }));
  }
  return result;
}

// The register asks for the deadline statuses and the notification check at the
// same moment; they share one read. Keyed by the SOR ids and their current
// stage, so a moved SOR reads fresh.
const DEADLINE_SHARE_MS = 30_000;
const sharedDeadlineReads = new Map(); // key -> { at, promise }
function sharedDeadlineEvaluations(opportunities) {
  const key = opportunities
    .map((o) => `${o.id}:${o.flow_stage_id ?? o.status}`)
    .sort()
    .join(",");
  const hit = sharedDeadlineReads.get(key);
  if (hit && Date.now() - hit.at < DEADLINE_SHARE_MS) return hit.promise;
  const promise = deadlineEvaluations(opportunities);
  sharedDeadlineReads.set(key, { at: Date.now(), promise });
  promise.catch(() => sharedDeadlineReads.delete(key)); // a failed read is not reused
  if (sharedDeadlineReads.size > 20) sharedDeadlineReads.delete(sharedDeadlineReads.keys().next().value);
  return promise;
}

/** Test-only: forget shared deadline reads. */
export function __resetSharedDeadlineReads() {
  sharedDeadlineReads.clear();
}

/** The two milestones `checkDeadlineNotifications` can fire, and how each reads — one place instead of branching on `isBreached` three separate times. */
const DEADLINE_MILESTONES = {
  BREACHED: {
    title: "Deadline passed",
    describe: (label, stageLabel, daysRemaining) =>
      `Deadline passed: "${label}" (${stageLabel}), ${Math.abs(daysRemaining)} day(s) ago.`,
  },
  APPROACHING: {
    title: "Deadline approaching",
    describe: (label, stageLabel, daysRemaining) =>
      `Deadline approaching: "${label}" (${stageLabel}), ${daysRemaining} day(s) left.`,
  },
};

/**
 * How an opportunity is named in the GLOBAL audit log, which mixes records
 * from every module and so needs to identify which one it is talking about.
 *
 * The Odoo Sales Reference is the only external number this product carries —
 * the retired opportunity_no shared its S0#### format and pointed at unrelated
 * Odoo orders (see migration 0012). A deal has no reference until it leaves
 * the Lead stage, so before then it is named by client instead.
 *
 * Per-opportunity timeline notes deliberately carry no identifier at all:
 * they are already displayed inside the record they describe.
 */
function auditLabel({ sales_reference, client_name }) {
  return sales_reference
    ? `Sales opportunity ${sales_reference}`
    : `Sales opportunity for ${client_name}`;
}

/** SORs per `move_opportunities_to_flow_snapshot` call — see moveOpportunitiesToVersion. */
const VERSION_MOVE_BATCH_SIZE = 10;

/**
 * Every non-deleted SOR on an earlier Flow Snapshot of the same flow whose
 * current Stage still exists in `targetSnapshotId` — the candidate set for the
 * post-publish "Move N SORs up to vX.Y" offer (issue #190). Scratch SORs are
 * deliberately included: they run identical Sales Flow code, so the
 * `is_scratch` exclusion this file applies elsewhere does not apply here.
 *
 * Earlier majors count too. A major publish used to offer nothing, so after
 * Project went 5.9 -> 6.0 (Won Stage changed) -> 6.1, all 83 SORs sat on 5.9
 * with no way to move them in bulk. An SOR whose Stage the target dropped is
 * left out rather than stranded. `wonStageChanged` says whether any candidate
 * comes from a version with a different Won Stage, so the offer can warn.
 */
async function versionMoveCandidates(targetSnapshotId) {
  const none = { ids: [], crossesMajor: false, wonStageChanged: false };
  const { data: targetSnapshot, error: snapshotError } = await supabase
    .from("flow_snapshots")
    .select("id, flow_id, version, version_minor, snapshot_data")
    .eq("id", targetSnapshotId)
    .single();
  if (snapshotError) throw snapshotError;

  const { data: flowSnapshots, error: earlierError } = await supabase
    .from("flow_snapshots")
    .select("id, version, version_minor")
    .eq("flow_id", targetSnapshot.flow_id);
  if (earlierError) throw earlierError;

  const targetMinor = targetSnapshot.version_minor ?? 0;
  const earlier = (flowSnapshots || []).filter(
    (s) =>
      s.version < targetSnapshot.version ||
      (s.version === targetSnapshot.version && (s.version_minor ?? 0) < targetMinor),
  );
  if (earlier.length === 0) return none;
  const majorOf = new Map(earlier.map((s) => [s.id, s.version]));

  // Paged: an older version can hold more than the 1,000 SORs one read returns.
  const deals = await fetchAllRows(() =>
    supabase
      .from("sales_opportunities")
      .select("id, flow_snapshot_id, flow_stage_id")
      .in("flow_snapshot_id", [...majorOf.keys()])
      .neq("is_deleted", true)
      .order("id"),
  );

  const targetStageIds = new Set((targetSnapshot.snapshot_data?.stages || []).map((st) => st.id));
  const eligible = (deals || []).filter((d) => targetStageIds.has(d.flow_stage_id));
  if (eligible.length === 0) return none;

  const sourceIds = [...new Set(eligible.map((d) => d.flow_snapshot_id))];
  const crossesMajor = sourceIds.some((id) => majorOf.get(id) !== targetSnapshot.version);
  let wonStageChanged = false;
  if (crossesMajor) {
    const { data: sources, error: sourcesError } = await supabase
      .from("flow_snapshots")
      .select("id, snapshot_data")
      .in("id", sourceIds);
    if (sourcesError) throw sourcesError;
    const targetWon = targetSnapshot.snapshot_data?.wonStageId ?? null;
    wonStageChanged = (sources || []).some((s) => (s.snapshot_data?.wonStageId ?? null) !== targetWon);
  }

  return { ids: eligible.map((d) => d.id), crossesMajor, wonStageChanged };
}

async function eligibleOpportunityIdsForVersionMove(targetSnapshotId) {
  return (await versionMoveCandidates(targetSnapshotId)).ids;
}

/**
 * Turns raw `sor_stage_participants` rows into the shape both My SORs and the
 * SOR modal's own banner render: the Stage that CALLED the person in (the
 * Stage the opening visit sits on, not the Stage the deal is on now — those
 * differ the moment it moves, and the first is the answer to "why am I here"),
 * and the end Stage a longer window names.
 *
 * Returns a mapper rather than mapped rows so both callers resolve their Stage
 * names in one round trip each instead of one per window.
 */
async function shapeAccessWindows(windows) {
  // Chunks of ids: someone called into a few hundred SORs sent too long an address, and the
  // failed read left every "called in at" Stage blank. A failed read still leaves them blank.
  const visitIds = [...new Set(windows.map((w) => w.opened_visit_id).filter(Boolean))];
  const visits = await fetchAllRowsIn(visitIds, (ids) =>
    supabase.from("sor_stage_visits").select("id, flow_stage_id").in("id", ids).order("id"),
  ).catch(() => []);
  const stageIdByVisit = Object.fromEntries(visits.map((v) => [v.id, v.flow_stage_id]));

  const stageIds = [
    ...new Set([
      ...Object.values(stageIdByVisit).filter(Boolean),
      ...windows.map((w) => w.until_stage_id).filter(Boolean),
    ]),
  ];
  const stages = await fetchAllRowsIn(stageIds, (ids) =>
    supabase.from("flow_stages").select("id, name").in("id", ids).order("id"),
  ).catch(() => []);
  const stageNameById = Object.fromEntries(stages.map((s) => [s.id, s.name]));

  return (w) => {
    // `accessWindowSummary` is the Flow Canvas Access tab's own wording, and
    // its fallback when an end Stage no longer resolves is the rule the
    // database actually applies. Reusing it is what keeps the screen a person
    // reads and the canvas an admin configures from drifting apart.
    const summary = accessWindowSummary(
      { until: w.until_rule, stageId: w.until_stage_id },
      stageNameById,
    );
    return {
      id: w.id,
      source: w.source,
      calledInAtStageName: stageNameById[stageIdByVisit[w.opened_visit_id]] ?? null,
      untilRule: w.until_rule,
      untilStageName: w.until_stage_id ? stageNameById[w.until_stage_id] ?? null : null,
      reachLabel: summary.reachLabel,
      closedAt: w.closed_at ?? null,
      createdAt: w.created_at ?? null,
    };
  };
}

/**
 * Auto-move (#757): after a write that can change whether a Stage Condition is
 * met, moves the SOR on by itself when its Stage has Auto-move and every
 * condition is met. A normal move, so Stage Actions fire. A blocked move is
 * not an error here: the SOR just stays put. Never throws.
 */
async function autoMoveIfReady(opportunityId, actorId) {
  try {
    const { data: existing, error } = await supabase
      .from("sales_opportunities")
      .select("*")
      .eq("id", opportunityId)
      .single();
    if (error || !existing?.flow_snapshot_id || !existing.flow_stage_id) return null;

    const { stages, edges } = await snapshotContextFor(existing);
    const from = stages.find((s) => s.id === existing.flow_stage_id);
    if (!from?.auto_move || from.is_terminal) return null;

    const next = edges.filter((e) => e.from_stage_id === from.id);
    if (next.length !== 1) return null;

    return await moveAlongFlow(existing, next[0].to_stage_id, actorId, { auto: true });
  } catch (err) {
    if (!err?.isGateBlock) console.error("Auto-move failed:", err);
    return null;
  }
}

// A decided run whose "open" step never finished: the database's open functions accept it again.
const OPEN_ACTION_LINK = {
  open_purchase_request: "purchase_request_id",
  open_costing_matrix: "costing_matrix_id",
  evaluate_specification: "costing_matrix_id",
};
const isStuckOpenRun = (run, action) =>
  run.outcome === "created" &&
  run.decided_by != null &&
  Boolean(OPEN_ACTION_LINK[action?.kind]) &&
  run[OPEN_ACTION_LINK[action.kind]] == null;

export const opportunityService = {
  /**
   * The SOR Register. Every register count, the board, the matrix, and the
   * batched blocked-deal and deadline reads all take this list as their
   * input, which makes it the one place the Scratch SOR exclusion has to be
   * right (issue #36, migration 0046). A Scratch SOR runs identical code
   * paths to a real deal, so nothing else here can tell them apart.
   *
   * `getOpportunityById` deliberately does NOT filter: the canvas opens a
   * Scratch SOR to watch it, and a record that cannot be opened cannot be
   * watched.
   */
  async getOpportunities() {
    // Read in pages: the server stops a list at 1,000 rows without an error.
    return fetchAllRows(() =>
      supabase
        .from("sales_opportunities")
        .select(PARTICIPANT_SELECT)
        .neq("is_deleted", true)
        .eq("is_scratch", false)
        .eq("is_retail", false)
        .order("registration_date", { ascending: false })
        .order("created_at", { ascending: false })
        .order("id", { ascending: true }),
    );
  },

  /**
   * The same rows as getOpportunities, for a few ids only, so a change signal can refresh
   * just the SORs it names (useSorRegisterRealtime). Same filters, so an SOR that has
   * been deleted, or is Scratch or Retail, comes back missing and leaves the register.
   */
  async getOpportunitiesByIds(ids) {
    if (!ids?.length) return [];
    const { data, error } = await supabase
      .from("sales_opportunities")
      .select(PARTICIPANT_SELECT)
      .in("id", ids)
      .neq("is_deleted", true)
      .eq("is_scratch", false)
      .eq("is_retail", false);
    if (error) throw error;
    return data ?? [];
  },

  /**
   * The Retail tab (issue #174) — the same table as getOpportunities, flag
   * inverted. No new table: a retail record is a real SOR with a real
   * sales_reference and amount, just excluded from the pipeline (#171).
   */
  /** Live SORs already registered under this Sales Reference (A38), for a duplicate warning. */
  async findBySalesReference(salesReference) {
    const ref = cleanSalesReference(salesReference);
    if (!ref) return [];
    const { data, error } = await supabase
      .from("sales_opportunities")
      .select("id, opportunity_no, sales_reference, client_name")
      .neq("is_deleted", true)
      .eq("sales_reference", ref);
    if (error) throw error;
    return data || [];
  },

  async getRetailOpportunities() {
    return fetchAllRows(() =>
      supabase
        .from("sales_opportunities")
        .select(
          "id, sales_reference, client_name, project_title, expected_value, registration_date, lead_source, created_at",
        )
        .neq("is_deleted", true)
        .eq("is_retail", true)
        .order("registration_date", { ascending: false })
        .order("id", { ascending: true }),
    );
  },

  async getOpportunityById(id) {
    if (!id) return null;
    const { data, error } = await supabase
      .from("sales_opportunities")
      .select(PARTICIPANT_SELECT)
      .eq("id", id)
      .maybeSingle();

    if (error) throw error;
    // A row that isn't there (or isn't readable) is a fact worth stating, not
    // a PGRST116 coercion error to decode (main's 0b73ff6 hotfix).
    if (!data) {
      throw new Error("This opportunity could not be found — it may have been deleted.");
    }
    return data;
  },

  /**
   * How a task names the SOR it was created for: the Sales Reference, else the
   * Company (issue #199). Null when the SOR can't be read. Kept narrow so a
   * task modal can resolve it without depending on how the task was loaded.
   */
  /**
   * A plain Stage Participant (a task's assignee with no deal-team role)
   * cannot select `sales_opportunities` directly — `sor_read` carries no
   * Participant clause. `sor_link_label` is a SECURITY DEFINER RPC scoped to
   * exactly this: the one-column label a task's SOR link renders (#199).
   */
  async getOpportunityLinkLabel(id) {
    if (!id) return null;
    const { data, error } = await supabase.rpc("sor_link_label", { p_opportunity_id: id });
    if (error) throw error;
    return data || null;
  },

  /**
   * Registers a new opportunity. `opportunity_no` is deliberately NOT sent —
   * a BEFORE INSERT trigger assigns it from a Postgres sequence so concurrent
   * registrations cannot collide.
   */
  async createOpportunity(payload, actorId) {
    // #820: registering runs the same checks as the S0 save step (format, duplicates, Odoo). They
    // run FIRST, before anything is written, so a refused S0 never leaves a half-registered SOR.
    // The SOR is then created without its S0 and the S0 goes in through the save step itself
    // (below), which pulls the products and records the Odoo state.
    const salesReference = cleanSalesReference(payload.sales_reference);
    if (salesReference) await opportunityService.checkSalesReference(salesReference);

    // Issue #36 — a deal registered against a Sale Type enters that Sale
    // Type's flow at its first Stage. Both columns are set together or neither
    // is (migration 0049's CHECK), because a deal with a Sale Type and no
    // Stage in its flow is a deal nothing can move.
    //
    // Issue #83 — that flow is its Sale Type's most recently locked Flow
    // Snapshot, not the live tables: registering against a flow that has
    // never been locked fails clearly (entryStageFor/latestSnapshotFor)
    // rather than silently pinning to nothing.
    const flowEntry = payload.sale_type_id ? await entryStageFor(payload.sale_type_id) : null;

    const { data, error } = await supabase
      .from("sales_opportunities")
      .insert({
        sale_type_id: payload.sale_type_id || null,
        flow_stage_id: flowEntry?.entry?.id || null,
        flow_snapshot_id: flowEntry?.snapshot?.id || null,
        registration_date: payload.registration_date,
        registered_by: actorId,
        lead_source: payload.lead_source,
        lead_source_detail: payload.lead_source_detail || null,
        client_name: payload.client_name,
        odoo_partner_id: payload.odoo_partner_id ?? null,
        contact_person: payload.contact_person || null,
        project_title: payload.project_title,
        project_type: deriveProjectType({
          supportSales1Id: payload.support_sales_1_id,
          supportSales2Id: payload.support_sales_2_id,
          currentProjectType: payload.project_type,
        }),
        // The S0 is NOT part of the insert: it goes in through setSalesReference below.
        sales_reference: null,
        metadata: payload.metadata || null,
        expected_award_date: payload.expected_award_date || null,
        po_date: payload.po_date || null,
        // #793: an SOR is never left without a Deal Owner. When none is
        // named, the person registering it owns it.
        deal_owner_id: payload.deal_owner_id || actorId || null,
        closing_sales_id: payload.closing_sales_id || null,
        support_sales_1_id: payload.support_sales_1_id || null,
        support_sales_2_id: payload.support_sales_2_id || null,
        sales_director_id: payload.sales_director_id || null,
        status: payload.status || "LEAD",
      })
      .select(PARTICIPANT_SELECT)
      .single();

    if (error) throw error;

    // From here, any failure soft-deletes the new SOR (the normal way: salespeople may not
    // hard-delete a row) and shows the error, so the person can register again without leaving a
    // half-made SOR behind.
    try {
      // expected_value is trigger-maintained from the product list — insert the
      // items first, then re-read the row to pick up the computed total before
      // it's quoted in the notes below.
      await opportunityService.replaceItems(data.id, payload.items);

      // The S0, through the one save step: Odoo is asked again (the SOR did not exist for the
      // pre-check), duplicates are refused, and Odoo's product lines replace the form's list. Only a
      // race can refuse here (someone took the S0 in the last moment).
      if (salesReference) {
        await opportunityService.setSalesReference(data.id, salesReference);
      }

      // The flow's custom registration fields, answered on the form that this
      // Sale Type's Flow Snapshot defines. Written separately for the same
      // reason `items` is: the insert above is an explicit column whitelist, so
      // anything not a column on sales_opportunities has to be persisted on its
      // own or it is silently dropped. A default-source field is NOT written
      // here — it already went in above, as the column it is.
      if (payload.formValues && Object.keys(payload.formValues).length > 0) {
        const { formFieldService } = await import("./formFieldService");
        await formFieldService.saveValues(data.id, payload.formValues, actorId);
      }
    } catch (err) {
      await opportunityService.deleteOpportunity(data.id, actorId).catch(() => {});
      throw err;
    }

    // Issue #294: entry-Stage Assignment conditions render as People Pickers
    // on this same form (RegistrationField's "assignment" case) — answering
    // one is the same call-in `addMember` already handles for a checklist
    // row, just made on day one instead of later on the SOR. Reuses that one
    // path rather than a second "day-one participant" writer, so the window
    // it opens and the notification it sends are the same either way.
    if (payload.dayOneAssignments && Object.keys(payload.dayOneAssignments).length > 0) {
      for (const [conditionId, employeeId] of Object.entries(payload.dayOneAssignments)) {
        if (!employeeId) continue;
        await opportunityService.addMember(data.id, employeeId, actorId, { conditionId }).catch((err) =>
          console.error("Day-one Assignment addMember failed:", err),
        );
      }
    }

    const final = await opportunityService.getOpportunityById(data.id);

    // SOR-245: a deal lands on its entry Stage with no action run, so that
    // Stage's Actions (a Purchase Request, a task) never fired. Run them here,
    // from the same snapshot the deal was registered under.
    let failedStageActions = [];
    if (flowEntry) {
      failedStageActions = await runStageActionsOnEntry({
        existing: final,
        to: flowEntry.entry,
        snapshotActions: flowEntry.snapshot.snapshot_data?.actions || [],
        actorId,
      });
    }

    await opportunityService.addSystemNote(
      final.id,
      `Registered — ${final.client_name}, ${formatPHP(final.expected_value)}.`,
      { event: "OPPORTUNITY_REGISTERED", employeeId: actorId },
      actorId,
    );

    systemAuditLogService.addSystemEvent(
      "OPPORTUNITY",
      final.id,
      `Sales opportunity registered for ${final.client_name} (${formatPHP(final.expected_value)}).`,
      { event: "OPPORTUNITY_REGISTERED", employeeId: actorId },
      actorId,
    ).catch(console.error);

    return { ...final, failedStageActions };
  },

  /**
   * `bySystem` marks a save nobody chose to make — the Odoo auto-sync on open.
   * The write still runs as the signed-in caller (RLS), but the timeline and
   * audit entries it produces carry no author, so they read "System" instead
   * of blaming whoever happened to open the SOR first.
   */
  async updateOpportunity(id, payload, actorId, { bySystem = false } = {}) {
    const noteActorId = bySystem ? null : actorId;
    const existing = await opportunityService.getOpportunityById(id);
    const existingItems = await opportunityService.getItems(id);

    // Issue #199 — a patch, not a replacement. A field left out of `payload`
    // is left alone; a field sent empty is cleared. The full-replace contract
    // was invisible at the call site, and a one-field Stage Checklist Save
    // wiped the Deal Team, the Product List and every date with it.
    // `undefined` reads as absent — JSON drops it on the wire anyway.
    const has = (key) => payload[key] !== undefined;
    const patch = {};
    for (const [key, write] of Object.entries(RECORD_FIELD_WRITERS)) {
      if (has(key)) patch[key] = write(payload[key]);
    }
    // The S0 (#822): an unchanged value is ignored (saveOdooLines re-sends it on every sync); a
    // changed one goes through the save step first, so its checks, lock and history apply and
    // a refusal stops the whole update.
    let s0Changed = false;
    if (has("sales_reference")) {
      const nextRef = cleanSalesReference(payload.sales_reference);
      const currentRef = cleanSalesReference(existing.sales_reference);
      if (nextRef !== currentRef) {
        await opportunityService.setSalesReference(id, nextRef);
        s0Changed = true;
      }
    }
    if (has("client_name") || s0Changed) {
      patch.odoo_partner_id = resolveOdooPartner(existing, {
        client_name: existing.client_name,
        ...payload,
      });
    }
    if (has("project_type") || has("support_sales_1_id") || has("support_sales_2_id")) {
      const pick = (key) => (has(key) ? payload[key] : existing[key]);
      patch.project_type = deriveProjectType({
        supportSales1Id: pick("support_sales_1_id"),
        supportSales2Id: pick("support_sales_2_id"),
        currentProjectType: pick("project_type"),
      });
    }
    if (has("metadata")) patch.metadata = payload.metadata;

    let data = existing;
    if (Object.keys(patch).length > 0) {
      const result = await supabase
        .from("sales_opportunities")
        .update(patch)
        .eq("id", id)
        .select(PARTICIPANT_SELECT)
        .maybeSingle();
      if (result.error) throw result.error;
      // No row back means the UPDATE matched nothing: a refused write (the
      // caller isn't on the Deal Team), not a broken one. `.single()` turned
      // that into PGRST116, which reads as a bug (main's 0b73ff6 hotfix).
      if (!result.data) {
        throw new Error("You can't save this opportunity: only its Deal Team can edit it.");
      }
      data = result.data;
    }

    const replacesItems = has("items");
    // sor_replace_items hands back the rows it just deleted, captured inside
    // the same SECURITY DEFINER call that performs the write — the diff
    // below needs that, not a separate `existingItems` select, because a
    // caller who can edit the Product List (e.g. via is_head) isn't
    // necessarily covered by sor_items_read's narrower visibility rules; a
    // plain select from this client would silently come back empty for
    // them and every product would misreport as newly "added" (see
    // 20260929040000_sor_replace_items_returns_previous.sql).
    const previousItems = replacesItems
      ? await opportunityService.replaceItems(id, payload.items)
      : existingItems;
    const final = await opportunityService.getOpportunityById(id);

    // Change notes compare only what the payload carried, plus the derived
    // fields that follow it.
    const touched = new Set(Object.keys(patch));
    const changes = [];
    const checkField = (field, label) => {
      if (touched.has(field) && existing[field] !== final[field]) {
        changes.push(`${label} changed from "${existing[field] || 'None'}" to "${final[field] || 'None'}"`);
      }
    };

    checkField('lead_source', 'Lead Source');
    checkField('lead_source_detail', 'Referral');
    checkField('client_name', 'Company');
    checkField('contact_person', 'Contact Person');
    checkField('project_title', 'Project');
    checkField('project_type', 'Sales Division');
    // Sales Reference: its own history entry comes from the save step (#822).

    // Check metadata fields dynamically
    const oldMeta = touched.has("metadata") ? existing.metadata || {} : {};
    const newMeta = touched.has("metadata") ? final.metadata || {} : {};
    const allMetaKeys = new Set([...Object.keys(oldMeta), ...Object.keys(newMeta)]);
    for (const key of allMetaKeys) {
      if (oldMeta[key] !== newMeta[key]) {
        const from = oldMeta[key] ? `"${oldMeta[key]}"` : "nothing";
        const to = newMeta[key] ? `"${newMeta[key]}"` : "nothing";
        changes.push(`${key} from ${from} to ${to}`);
      }
    }

    checkField('expected_award_date', 'Expected Award Date');
    checkField('po_date', 'PO Date');
    checkField('contract_date', 'Contract Date');
    checkField('date_of_award', 'Date of Award');
    checkField('date_of_pdi', 'Date of PDI');
    checkField('date_of_delivery', 'Date of Delivery');

    const checkEmployee = (idField, objField, label) => {
      if (touched.has(idField) && existing[idField] !== final[idField]) {
        const oldName = existing[objField]?.name || 'None';
        const newName = final[objField]?.name || 'None';
        changes.push(`${label} changed from "${oldName}" to "${newName}"`);
      }
    };

    checkEmployee('deal_owner_id', 'deal_owner', 'Deal Owner');
    checkEmployee('closing_sales_id', 'closing_sales', 'Closing Salesperson');
    checkEmployee('sales_director_id', 'sales_director', 'Sales Director');
    checkEmployee('support_sales_1_id', 'support_1', 'Support Sales 1');
    checkEmployee('support_sales_2_id', 'support_2', 'Support Sales 2');

    const newItems = replacesItems ? payload.items || [] : existingItems;
    // A line the S0 already dropped (kept, marked removed) is not on the list the
    // person sees, so it is neither "removed" nor "added" again on the next read (#677).
    const livePrevious = previousItems.filter((i) => !i.removed_from_s0);
    const oldProducts = livePrevious.map((i) => i.product_name?.trim()).filter(Boolean);
    const newProducts = newItems.map((i) => i.product_name?.trim()).filter(Boolean);

    // A product Odoo renamed keeps its odoo_product_id, so it pairs a
    // "removed" old name with an "added" new one — that is one rename, not
    // two changes. Only a non-null id can vouch for it.
    const idOf = (rows, name) => rows.find((i) => i.product_name?.trim() === name)?.odoo_product_id ?? null;
    const renamedProducts = [];
    const addedProducts = [];
    for (const name of newProducts.filter((p) => !oldProducts.includes(p))) {
      const productId = idOf(newItems, name);
      const from = productId == null ? undefined : oldProducts.find(
        (o) => !newProducts.includes(o) && idOf(livePrevious, o) === productId && !renamedProducts.some((r) => r.from === o),
      );
      if (from) renamedProducts.push({ from, to: name });
      else addedProducts.push(name);
    }
    const removedProducts = oldProducts.filter(
      (p) => !newProducts.includes(p) && !renamedProducts.some((r) => r.from === p),
    );
    const modifiedProducts = [];

    newProducts.forEach((p) => {
      const oldItem = livePrevious.find((i) => i.product_name?.trim() === p);
      const newItem = newItems.find((i) => i.product_name?.trim() === p);
      if (oldItem && newItem) {
        if (
          Number(oldItem.quantity) !== Number(newItem.quantity) ||
          Number(oldItem.unit_price) !== Number(newItem.unit_price) ||
          (oldItem.unit || "") !== (newItem.unit || "").trim()
        ) {
          modifiedProducts.push(p);
        }
      }
    });

    const addedNames = addedProducts.map(stripProductCode);
    const removedNames = removedProducts.map(stripProductCode);
    const modifiedNames = modifiedProducts.map(stripProductCode);
    const renames = renamedProducts.map((r) => ({ from: stripProductCode(r.from), to: stripProductCode(r.to) }));

    if (renames.length > 0) {
      changes.push(`Odoo renamed product(s): ${renames.map((r) => `${r.from} → ${r.to}`).join(", ")}`);
    }
    if (addedNames.length > 0) changes.push(`Added product(s): ${addedNames.join(', ')}`);
    if (removedNames.length > 0) changes.push(`Removed product(s): ${removedNames.join(', ')}`);
    if (modifiedNames.length > 0) changes.push(`Modified product(s): ${modifiedNames.join(', ')}`);

    if (Number(existing.expected_value) !== Number(final.expected_value)) {
      changes.push(`Expected Value changed from ₱${Number(existing.expected_value).toLocaleString()} to ₱${Number(final.expected_value).toLocaleString()}`);
    }

    if (changes.length > 0) {
      const diffString = changes.join(", ");
      const productChanges = [
        ...addedNames.map((name) => ({ type: "added", name })),
        ...removedNames.map((name) => ({ type: "removed", name })),
        ...modifiedNames.map((name) => ({ type: "modified", name })),
        ...renames.map(({ from, to }) => ({ type: "renamed", name: to, from })),
      ];

      await opportunityService.addSystemNote(
        id,
        `Details updated: ${diffString}`,
        { event: "OPPORTUNITY_UPDATED", employeeId: noteActorId, changes, productChanges },
        noteActorId,
      );

      systemAuditLogService.addSystemEvent(
        "OPPORTUNITY",
        id,
        `${auditLabel(data)} details updated: ${diffString}`,
        { event: "OPPORTUNITY_UPDATED", employeeId: noteActorId, changes },
        noteActorId,
      ).catch(console.error);
    }

    // A `field`-kind condition on the Stage this deal is still sitting on
    // (e.g. po_date at PMS) is satisfied the moment the field is saved —
    // this call is "the existing field-save path" ticket 5 hooks into, not
    // a separate satisfaction action.
    await narrateNewlySatisfied(
      id,
      existing.flow_stage_id,
      existing.flow_snapshot_id,
      { opportunity: existing },
      { opportunity: final },
      actorId,
    );

    return final;
  },

  /**
   * The Save on a *Field on record* Stage Condition (issue #199). A real SOR
   * field is written to its column; any other key is merged into metadata
   * read fresh here, so a stale modal copy can't overwrite custom fields
   * saved elsewhere. Goes through `updateOpportunity`'s patch path, so
   * validation, derived fields and change notes match an edit-form change.
   */
  async saveRecordField(id, column, value, actorId) {
    // The S0 is a real column but not in RECORD_FIELD_WRITERS (#822): updateOpportunity sends it
    // through the save step.
    if (column === "sales_reference" || Object.prototype.hasOwnProperty.call(RECORD_FIELD_WRITERS, column)) {
      return opportunityService.updateOpportunity(id, { [column]: value }, actorId);
    }
    const { data: fresh, error } = await supabase
      .from("sales_opportunities")
      .select("metadata")
      .eq("id", id)
      .single();
    if (error) throw error;
    return opportunityService.updateOpportunity(
      id,
      { metadata: { ...(fresh?.metadata || {}), [column]: value } },
      actorId,
    );
  },

  /**
   * What the S0 card shows (#815): the S0, its lock, the first Stage's name, whether the caller may
   * change it now, the Odoo state and last read, and the product count.
   */
  async getSalesReferenceCard(id) {
    const { data, error } = await supabase.rpc("sales_reference_card", { p_opportunity_id: id });
    if (error) throw error;
    return data;
  },

  /**
   * What saving this S0 (or clearing it, `salesReference` empty) would do to the products (#818):
   * `{ removed_products, requested_items, tender_lines }`, or null when Odoo could not be asked, in
   * which case the save goes ahead without a preview. Read-only.
   */
  async previewSalesReferenceChange(id, salesReference) {
    const { data, error } = await supabase.functions.invoke("sor-sales-reference", {
      body: { action: "preview", opportunityId: id, salesReference: salesReference || null },
    });
    if (error || !data?.success) return null;
    return data.preview || null;
  },

  /**
   * Re-checks the SOR's current S0 against Odoo (#817), in the background when the SOR opens. Only
   * the Odoo state moves (found, or gone with one history entry). Never throws: a failed re-check
   * leaves the card as it was.
   */
  async recheckSalesReference(id) {
    try {
      const { data, error } = await supabase.functions.invoke("sor-sales-reference", {
        body: { action: "recheck", opportunityId: id },
      });
      if (error || !data?.success) return null;
      return data;
    } catch {
      return null;
    }
  },

  /**
   * Registration's pre-flight (#820): the save step's checks (format, duplicates, Odoo) without
   * saving, because the SOR does not exist yet. Throws the refusal (message and `hint`); an Odoo
   * outage is not a refusal (the S0 registers as Not checked).
   */
  async checkSalesReference(salesReference) {
    const { data, error } = await supabase.functions.invoke("sor-sales-reference", {
      body: { action: "check", salesReference: salesReference || null },
    });
    if (error) {
      // #889: say which step failed, and what to do, rather than the raw transport text.
      throw new Error(
        await functionErrorMessage(
          error,
          `Couldn't check ${salesReference} against Odoo. Try again, or register without a Sales Reference.`,
        ),
      );
    }
    if (!data?.success) {
      const refusal = new Error(data?.message || "The S0 could not be checked.");
      refusal.hint = data?.hint;
      throw refusal;
    }
    return data;
  },

  /**
   * The one way the S0 changes after registration (#815): set, change or clear (`salesReference`
   * empty). The edge function checks Odoo and calls the database function as the caller. A refusal
   * (format, lock, duplicate, ...) throws an Error carrying the text to show and a `hint` code.
   */
  async setSalesReference(id, salesReference, reason = null) {
    const { data, error } = await supabase.functions.invoke("sor-sales-reference", {
      body: { opportunityId: id, salesReference: salesReference || null, reason: reason || null },
    });
    if (error) {
      throw new Error(await functionErrorMessage(error, "The S0 could not be saved. Try again."));
    }
    if (!data?.success) {
      const refusal = new Error(data?.message || "The S0 could not be saved.");
      refusal.hint = data?.hint;
      throw refusal;
    }
    return data;
  },

  /**
   * Whether a *Field on record* condition's column can be saved from the
   * Stage Checklist (issue #199). Estimated Value is set only by the Product
   * List, people are what Assignment conditions are for, and the ITB
   * exemption is a yes/no claim a text box can't make. Custom (metadata)
   * keys are always writable.
   */
  isChecklistWritableField(column) {
    if (!column || column === "expected_value") return false;
    return !CHECKLIST_UNWRITABLE_FIELDS.has(column);
  },


  /**
   * Moves an opportunity to a new pipeline stage and records the move on its
   * timeline. `lostReason` is required when moving to CLOSED_LOST;
   * `salesReference` is required when leaving Lead and none is on record yet
   * (mirrored by a trigger — see migration 0011). `returnChoice` is required
   * when a flow deal's move is a Return (issue #390).
   *
   * The ITB gate that used to sit at For Bidding was removed (issue #206,
   * ADR 0004 D12) — Sales Flows replaced it. Existing `itb_number`/
   * `itb_exempt` values are kept read-only on the record; nothing writes them
   * through this path any more.
   */
  async updateStatus(
    id,
    nextStatus,
    actorId,
    { lostReason = null, salesReference = null, returnChoice = null } = {},
  ) {
    const { data: existing, error: readError } = await supabase
      .from("sales_opportunities")
      // Full row, not a narrow column list: a `field`-kind condition's
      // `config.column` can name any column on this table, so the Stage Gate
      // Engine check below needs whatever a Super Admin configured it to be,
      // not a fixed set decided ahead of time.
      .select("*")
      .eq("id", id)
      .single();
    if (readError) throw readError;

    // Issue #36 / ADR 0006 — the one funnel, two spaces. A deal carrying a
    // Sale Type sits on a Stage of its own Sales Flow, so `nextStatus` is a
    // flow Stage id and the move is validated against the edges the Operations
    // Manager drew. A deal without one is on the global ordered pipeline and
    // everything below this line applies to it unchanged.
    //
    // Branching here rather than adding a second public method is deliberate:
    // two ways to move an SOR is the defect that reusing this funnel prevents.
    //
    // A deal on a flow with no version on record (Legacy Pipeline after the
    // cutover backfill, #414) is judged by its stage code everywhere else, so
    // it moves by stage code here too, as it always did.
    if (!isJudgedByStageCode(existing)) {
      return moveAlongFlow(existing, nextStatus, actorId, { returnChoice });
    }

    if (existing.status === nextStatus) return existing;

    const providedRef = cleanSalesReference(salesReference);

    if (
      requiresSalesReference(existing.status, nextStatus) &&
      !(providedRef || existing.sales_reference)
    ) {
      throw new Error(
        "A Sales Reference is required before this opportunity can leave Lead — enter the Odoo sales quotation number (e.g. S01237).",
      );
    }

    const patch = {
      status: nextStatus,
      lost_reason: isLostCode(nextStatus) ? lostReason : null,
    };
    // The S0 goes through the save step BEFORE the move (#822): the database refuses a direct
    // write, and the save step writes its own history entry (SALES_REFERENCE_SET).
    if (providedRef && providedRef !== existing.sales_reference) {
      await opportunityService.setSalesReference(id, providedRef);
    }
    if (existing.sale_type_id) patch.flow_stage_id = await legacyFlowStageFor(existing.sale_type_id, nextStatus);

    // Contract Date anchors which dated Commission Rate applies to this
    // opportunity (see commissionService.getSorCommission).
    // Set once, the first time an opportunity reaches Awarded — never
    // overwritten by a later transition, so a rate change afterward can't
    // move an already-priced opportunity's commission figure.
    if (isAnchorCode(nextStatus) && !existing.contract_date) {
      patch.contract_date = getCurrentLocalDate();
    }

    await assertStageGateSatisfied(id, existing.status, nextStatus, { ...existing, ...patch });

    const { data, error } = await supabase
      .from("sales_opportunities")
      .update(patch)
      .eq("id", id)
      .select(PARTICIPANT_SELECT)
      .single();

    if (error) throw error;

    const from = STAGE_LABELS[existing.status] || existing.status;
    const to = STAGE_LABELS[nextStatus] || nextStatus;
    const suffix = isLostCode(nextStatus) && lostReason ? ` — ${lostReason}` : "";

    await opportunityService.addSystemNote(id, `Stage moved: ${from} → ${to}${suffix}`, {
      event: "STAGE_CHANGED",
      from: existing.status,
      to: nextStatus,
      employeeId: actorId,
    }, actorId);

    systemAuditLogService.addSystemEvent(
      "OPPORTUNITY",
      id,
      // Uses the reference just recorded when there is one, so the audit line
      // carries the Odoo number rather than falling back to the client name.
      `${auditLabel({ ...existing, sales_reference: providedRef || existing.sales_reference })}: ${from} → ${to}${suffix}`,
      { event: "STAGE_CHANGED", from: existing.status, to: nextStatus, employeeId: actorId },
      actorId,
    ).catch(console.error);

    return data;
  },

  /**
   * Re-routes a deal onto a different Sale Type's flow (issue #36).
   *
   * Permitted only before the deal's first move, and refused after it — by
   * then the deal has visited Stages the other flow does not have, and since
   * Stages are private to their flow there is no mapping that could say where
   * it belongs. The check reads the deal's history rather than its position,
   * because a flow may loop back to its own entry and sitting there again is
   * not the same as never having left.
   *
   * This also covers a legacy deal being adopted onto a flow for the first
   * time: one that has never moved can be, one that has cannot.
   *
   * The deal lands on the new flow's first Stage. That is not a fallback: it
   * is the only destination a flow with private Stages can offer.
   */
  async updateSaleType(id, saleTypeId, actorId) {
    const existing = await opportunityService.getOpportunityById(id);
    if (existing.sale_type_id === saleTypeId) return existing;

    // Asked of every deal, not only of one already on a flow. A legacy deal
    // has moved too — it has a position on the global pipeline and a history
    // behind it — and adopting it onto a flow lands it on that flow's first
    // Stage, which would throw both away.
    if (await hasEverMoved(id)) {
      throw new Error(
        "This deal has already moved past its first Stage, so its Sale Type is fixed. Its history belongs to the flow it is on.",
      );
    }

    // Issue #83 — the deal is pinned to the target Sale Type's own most
    // recently locked Flow Snapshot, the same as a fresh registration.
    const { snapshot, entry } = await entryStageFor(saleTypeId);

    const { data: saleTypes, error: nameError } = await supabase
      .from("sale_types")
      .select("id, name")
      .in("id", [saleTypeId, existing.sale_type_id].filter(Boolean));
    if (nameError) throw nameError;
    const nameOf = (typeId) => saleTypes?.find((t) => t.id === typeId)?.name || "—";

    const { data, error } = await supabase
      .from("sales_opportunities")
      .update({ sale_type_id: saleTypeId, flow_stage_id: entry.id, flow_snapshot_id: snapshot.id })
      .eq("id", id)
      .select(PARTICIPANT_SELECT)
      .single();
    if (error) throw error;

    // Both values, always: a deal's history has to explain itself, and "Sale
    // Type changed" without saying from what explains nothing.
    const change = `Sale Type changed: ${nameOf(existing.sale_type_id)} → ${nameOf(saleTypeId)}`;
    await opportunityService.addSystemNote(
      id,
      `${change}. Now at ${entry.name}.`,
      {
        event: "SALE_TYPE_CHANGED",
        from: existing.sale_type_id,
        to: saleTypeId,
        flowStageId: entry.id,
        flowSnapshotId: snapshot.id,
        employeeId: actorId,
      },
      actorId,
    );

    systemAuditLogService.addSystemEvent(
      "OPPORTUNITY",
      id,
      `${auditLabel(existing)}: ${change}.`,
      { event: "SALE_TYPE_CHANGED", from: existing.sale_type_id, to: saleTypeId, employeeId: actorId },
      actorId,
    ).catch(console.error);

    return data;
  },

  /**
   * Moves an SOR onto a different Flow Snapshot of its own flow — the
   * explicit, audited alternative to a snapshot changing underneath a deal
   * as a side effect of someone editing a Stage (issue #83).
   *
   * Refuses when the deal's current Stage does not exist in the target
   * snapshot, rather than stranding it there. Touches `flow_snapshot_id`
   * only — never `flow_stage_id` or `contract_date` — so a move can never by
   * itself change where the deal sits or retroactively alter whether it is
   * Realized.
   */
  async moveOpportunitySnapshot(opportunityId, targetSnapshotId, actorId) {
    const existing = await opportunityService.getOpportunityById(opportunityId);
    if (!existing.sale_type_id) {
      throw new Error("This deal does not run a Sales Flow, so it has no Flow Snapshot to move.");
    }

    const { data: targetSnapshot, error: snapshotError } = await supabase
      .from("flow_snapshots")
      .select("*")
      .eq("id", targetSnapshotId)
      .single();
    if (snapshotError) throw snapshotError;

    const { data: flow, error: flowError } = await supabase
      .from("sales_flows")
      .select("id")
      .eq("sale_type_id", existing.sale_type_id)
      .single();
    if (flowError) throw flowError;

    if (targetSnapshot.flow_id !== flow.id) {
      throw new Error("That Flow Snapshot belongs to a different flow.");
    }

    const targetStages = targetSnapshot.snapshot_data?.stages || [];
    if (!targetStages.some((s) => s.id === existing.flow_stage_id)) {
      throw new Error(
        `This deal's current Stage does not exist in Flow Snapshot ${formatSnapshotVersion(targetSnapshot)}, so moving it would strand it. Move it to a different Stage first, or choose a different snapshot.`,
      );
    }

    let sourceLabel = "no Flow Snapshot";
    if (existing.flow_snapshot_id) {
      const { data: sourceSnapshot } = await supabase
        .from("flow_snapshots")
        .select("version, version_minor")
        .eq("id", existing.flow_snapshot_id)
        .maybeSingle();
      sourceLabel = sourceSnapshot ? formatSnapshotVersion(sourceSnapshot) : "an unknown Flow Snapshot";
    }

    const { data, error } = await supabase
      .from("sales_opportunities")
      .update({ flow_snapshot_id: targetSnapshot.id })
      .eq("id", opportunityId)
      .select(PARTICIPANT_SELECT)
      .single();
    if (error) throw error;

    const targetLabel = formatSnapshotVersion(targetSnapshot);

    await opportunityService.addSystemNote(
      opportunityId,
      `Flow Snapshot changed: ${sourceLabel} → ${targetLabel}.`,
      {
        event: "FLOW_SNAPSHOT_MOVED",
        from: existing.flow_snapshot_id,
        to: targetSnapshot.id,
        employeeId: actorId,
      },
      actorId,
    );

    systemAuditLogService.addSystemEvent(
      "OPPORTUNITY",
      opportunityId,
      `${auditLabel(existing)}: Flow Snapshot changed ${sourceLabel} → ${targetLabel}.`,
      {
        event: "FLOW_SNAPSHOT_MOVED",
        from: existing.flow_snapshot_id,
        to: targetSnapshot.id,
        employeeId: actorId,
      },
      actorId,
    ).catch(console.error);

    return data;
  },

  /**
   * How many SORs a "Move up to vX.Y" offer would move, without moving them
   * (issue #190) — the offer states N before anyone accepts it.
   */
  /**
   * Before a publish exists: how many live SORs sit on any Flow Snapshot of
   * `major` for this flow. Those are the deals a minor publish of that major
   * will offer to move up — the same set eligibleOpportunityIdsForVersionMove
   * finds afterwards, counted ahead of time for the Publish dialog.
   */
  async countOpportunitiesOnFlowMajor(flowId, major) {
    const { data: snapshots, error: snapshotError } = await supabase
      .from("flow_snapshots")
      .select("id")
      .eq("flow_id", flowId)
      .eq("version", major);
    if (snapshotError) throw snapshotError;
    const ids = (snapshots || []).map((s) => s.id);
    if (ids.length === 0) return 0;
    // Counted by the server: a list of rows would stop at 1,000.
    const { count, error } = await supabase
      .from("sales_opportunities")
      .select("id", { count: "exact", head: true })
      .in("flow_snapshot_id", ids)
      .neq("is_deleted", true);
    if (error) throw error;
    return count ?? 0;
  },

  async countOpportunitiesEligibleForVersionMove(targetSnapshotId) {
    const ids = await eligibleOpportunityIdsForVersionMove(targetSnapshotId);
    return ids.length;
  },

  /**
   * What the post-publish offer should say (issue #190): whether any SOR
   * comes from an older major, and whether the Won Stage differs, so the
   * dialog can warn instead of promising no change.
   */
  async getVersionMoveOffer(targetSnapshotId) {
    const { ids, crossesMajor, wonStageChanged } = await versionMoveCandidates(targetSnapshotId);
    return { count: ids.length, crossesMajor, wonStageChanged };
  },

  /**
   * Before a publish exists: live SORs on any Flow Snapshot of this flow. The
   * Publish dialog says "up to N" will be offered a move afterwards; the real
   * offer drops any whose Stage the new version no longer has.
   */
  async countOpportunitiesOnFlow(flowId) {
    const { data: snapshots, error: snapshotError } = await supabase
      .from("flow_snapshots")
      .select("id")
      .eq("flow_id", flowId);
    if (snapshotError) throw snapshotError;
    const ids = (snapshots || []).map((s) => s.id);
    if (ids.length === 0) return 0;
    // Counted by the server: a list of rows would stop at 1,000.
    const { count, error } = await supabase
      .from("sales_opportunities")
      .select("id", { count: "exact", head: true })
      .in("flow_snapshot_id", ids)
      .neq("is_deleted", true);
    if (error) throw error;
    return count ?? 0;
  },

  /**
   * Moves every non-deleted SOR (Scratch included) pinned to an earlier
   * Flow Snapshot of this flow, whose Stage the target still has, onto `targetSnapshotId` (issue #190).
   * Opt-in only — this runs solely when the Operations Manager accepts the
   * post-publish offer, never as a side effect of publishing itself.
   *
   * The move itself is `move_opportunities_to_flow_snapshot`, a database
   * function that works through a batch in one call and writes each SOR's
   * timeline note and audit entry beside the update. It used to loop here,
   * one SOR and about eight requests at a time, so leaving or reloading the
   * page stopped it partway: on prod two publishes in a row moved the first
   * 8 SORs and stranded 24. Batches keep a page close to losing at most the
   * batch in flight, and a re-run finds only what is left.
   *
   * `onProgress({ done, total })` fires before the first batch and after each,
   * so the offer dialog can show how far it got. `actorId` is unused: the
   * function reads the caller from the JWT.
   */
  async moveOpportunitiesToVersion(
    targetSnapshotId,
    actorId,
    { onProgress, chunkSize = VERSION_MOVE_BATCH_SIZE } = {},
  ) {
    const ids = await eligibleOpportunityIdsForVersionMove(targetSnapshotId);
    if (ids.length === 0) return { succeeded: [], failed: [] };

    const succeeded = [];
    const failed = [];
    onProgress?.({ done: 0, total: ids.length });

    for (let i = 0; i < ids.length; i += chunkSize) {
      const batch = ids.slice(i, i + chunkSize);
      const { data, error } = await supabase.rpc("move_opportunities_to_flow_snapshot", {
        p_opportunity_ids: batch,
        p_target_snapshot_id: targetSnapshotId,
      });
      if (error) {
        // The whole batch is reported rather than thrown, so the rest still run.
        batch.forEach((id) => failed.push({ id, reason: error.message }));
      } else {
        succeeded.push(...(data?.moved || []));
        failed.push(...(data?.failed || []));
      }
      onProgress?.({ done: Math.min(i + chunkSize, ids.length), total: ids.length });
    }

    return { succeeded, failed };
  },

  /**
   * The SORs a bulk update of the Flow Snapshot offers, with enough to name
   * them in a pick list (#743). Same set as the count above.
   */
  async listOpportunitiesEligibleForVersionMove(targetSnapshotId) {
    const ids = await eligibleOpportunityIdsForVersionMove(targetSnapshotId);
    if (ids.length === 0) return [];
    return fetchAllRowsIn(ids, (chunk) =>
      supabase
        .from("sales_opportunities")
        .select("id, sales_reference, client_name, project_title")
        .in("id", chunk)
        .order("id"),
    );
  },

  /**
   * What updating `ids` to `targetSnapshotId` would run (#846): the Stage
   * Actions the target added to the Stage each SOR sits at. One summary line
   * per Action, so the person sees it before confirming.
   */
  async previewVersionUpdate(ids, targetSnapshotId) {
    const plan = await planVersionUpdate(ids, targetSnapshotId);
    const entries = plan.items.flatMap((item) => item.added.map((action) => ({ action, name: describeAction(action) })));
    return { lines: summariseAddedActions(entries) };
  },

  /**
   * Updates the given SORs to `targetSnapshotId` (newer or older) through
   * `update_sor_versions` (#743). The database checks who may update which
   * SOR and refuses a version that lacks an SOR's Stage; refusals come back in
   * `failed` with a reason. Works in batches like moveOpportunitiesToVersion.
   * Clears the Stage checklist caches of the SORs it updated (#742).
   */
  async updateSorVersions(
    ids,
    targetSnapshotId,
    { onProgress, chunkSize = VERSION_MOVE_BATCH_SIZE, queryClient = null, actorId = null } = {},
  ) {
    const succeeded = [];
    const failed = [];
    // Read before the move: afterwards the old version is no longer on the row.
    // A failed read is reported back, never swallowed (#882).
    let plan = { items: [] };
    let planError = null;
    try {
      plan = await planVersionUpdate(ids, targetSnapshotId);
    } catch (err) {
      console.error("Could not work out the Stage Actions for this update:", err);
      planError = err?.message || String(err);
    }
    onProgress?.({ done: 0, total: ids.length });
    for (let i = 0; i < ids.length; i += chunkSize) {
      const batch = ids.slice(i, i + chunkSize);
      const { data, error } = await supabase.rpc("update_sor_versions", {
        p_opportunity_ids: batch,
        p_target_snapshot_id: targetSnapshotId,
      });
      if (error) {
        batch.forEach((id) => failed.push({ id, reason: error.message }));
      } else {
        succeeded.push(...(data?.moved || []));
        failed.push(...(data?.failed || []));
      }
      onProgress?.({ done: Math.min(i + chunkSize, ids.length), total: ids.length });
    }
    // Run what the new version added to each SOR's current Stage. The
    // once-per-(SOR, Stage, Action) record in sor_run_stage_actions stops doubles.
    const movedIds = new Set(succeeded.map((m) => m.id));
    const actionFailures = [];
    for (const item of plan.items) {
      if (!movedIds.has(item.sor.id) || item.added.length === 0) continue;
      const reasons = [];
      const names = await runStageActionsOnEntry({
        existing: item.sor,
        to: item.stage,
        snapshotActions: item.added,
        actorId,
        failureReasons: reasons,
      });
      names.forEach((name) => {
        const reason = reasons.find((r) => r.name === name)?.reason ?? null;
        actionFailures.push({ id: item.sor.id, name, reason });
      });
    }
    if (queryClient) {
      for (const { id } of succeeded) {
        queryClient.invalidateQueries({ queryKey: ["quickViewChecklist", id] });
        queryClient.invalidateQueries({ queryKey: ["stageChecklist", id] });
      }
      queryClient.invalidateQueries({ queryKey: ["opportunities"] });
    }
    return { succeeded, failed, actionFailures, planError };
  },

  async deleteOpportunity(id, actorId) {
    const { data, error } = await supabase
      .from("sales_opportunities")
      .update({ is_deleted: true, deleted_at: new Date().toISOString(), deleted_by: actorId })
      .eq("id", id)
      .select("id, client_name, sales_reference")
      .single();

    if (error) throw error;

    systemAuditLogService.addSystemEvent(
      "OPPORTUNITY",
      id,
      `${auditLabel(data)} deleted.`,
      { event: "OPPORTUNITY_DELETED", employeeId: actorId },
      actorId,
    ).catch(console.error);

    return data;
  },

  /**
   * The Deleted view (issue #206): every deleted, non-scratch SOR a Super
   * Admin may see, or the subset a Deal Owner or registrar left behind.
   * `deleted_by`/`deleted_at` are null on a row deleted before this column
   * existed — the view shows "Deleted before this was recorded" rather than
   * guessing.
   */
  async getDeletedOpportunities(actorId, { isSuperAdmin = false } = {}) {
    if (!isSuperAdmin && !actorId) return [];
    return fetchAllRows(() => {
      let query = supabase
        .from("sales_opportunities")
        .select(`${PARTICIPANT_SELECT}, deleted_by_employee:employees!sales_opportunities_deleted_by_fkey(id, name, avatar_path)`)
        .eq("is_deleted", true)
        .eq("is_scratch", false);
      if (!isSuperAdmin) {
        query = query.or(`deal_owner_id.eq.${actorId},registered_by.eq.${actorId}`);
      }
      return query
        .order("deleted_at", { ascending: false, nullsFirst: false })
        .order("id", { ascending: true });
    });
  },

  /**
   * Restores a deleted SOR — a Super Admin or its own Deal Owner. Clears the
   * flag and its deletion stamp. A Purchase Request is untouched by either
   * delete or restore. Goes through `restore_opportunity` (#819), which also
   * refuses when another SOR now uses this SOR's S0; the refusal text names
   * that SOR and is thrown as the Error message (`hint` is "duplicate").
   * `actorId` is unused: the database knows the caller.
   */
  // eslint-disable-next-line no-unused-vars
  async restoreOpportunity(id, actorId) {
    const { data, error } = await supabase.rpc("restore_opportunity", { p_opportunity_id: id });
    if (error) {
      const refusal = new Error(error.message || "The SOR could not be restored.");
      refusal.hint = error.hint;
      throw refusal;
    }
    return data;
  },

  /**
   * Permanently deletes an SOR — Super Admin only, via the security-definer
   * RPC (`sor_purge_opportunity`), which refuses unless `confirmText` matches
   * the Sales Reference (or the Company when there's none) and does the
   * actual authorization/rights check server-side. Nothing here is undoable.
   */
  async purgeOpportunity(id, confirmText, actorId) {
    const { data, error } = await supabase.rpc("sor_purge_opportunity", {
      p_id: id,
      p_confirm_text: confirmText,
    });
    if (error) throw error;

    systemAuditLogService.addSystemEvent(
      "OPPORTUNITY",
      id,
      `${data.sales_reference || data.client_name} permanently deleted (${data.tasks_unlinked} task(s), ${data.committee_tasks_unlinked} committee task(s) unlinked).`,
      { event: "OPPORTUNITY_PURGED", employeeId: actorId, ...data },
      actorId,
    ).catch(console.error);

    return data;
  },

  // ── Product list / items ──────────────────────────────────────────────────

  async getItems(opportunityId) {
    if (!opportunityId) return [];
    const { data, error } = await supabase
      .from("sales_opportunity_items")
      .select("*")
      .eq("opportunity_id", opportunityId)
      .order("sort_order", { ascending: true });

    if (error) throw error;
    return data || [];
  },

  /**
   * Full replace-set: deletes all existing rows for the opportunity and
   * inserts the given list. Items don't carry their own audit/dispute
   * significance the way the opportunity record does, so unlike notes there's
   * no need to track per-row history — this keeps the editor UI simple (no
   * id-diffing) at the cost of not preserving item-level created_at across
   * edits. A `sales_opportunities` trigger recomputes `expected_value` from
   * whatever ends up in the table after this runs.
   *
   * Delete-then-insert happens inside `sor_replace_items`, one DB call, not
   * two client round trips: SorModal auto-syncs an SOR's items from Odoo on
   * every open (#53), and two overlapping opens doing their own unsynchronized
   * delete-then-insert could interleave as delete_A, delete_B (no-op),
   * insert_A, insert_B — both inserts land, doubling the rows and therefore
   * `expected_value`. The function takes `FOR UPDATE` on the parent row first,
   * so a second concurrent call blocks and cleanly replaces what the first
   * call wrote instead of adding to it.
   *
   * Returns the rows that were just deleted (the "before" Product List) —
   * read from inside the same SECURITY DEFINER call, so `updateOpportunity`'s
   * change log doesn't depend on the caller's own read access to
   * sales_opportunity_items, which is narrower than who may edit it (see
   * 20260929040000_sor_replace_items_returns_previous.sql).
   */
  async replaceItems(opportunityId, items) {
    const rows = (items || []).map((it) => ({
      // The stored line this row is, and the Odoo S0 line it mirrors (#677): the
      // save matches by these and updates in place instead of deleting and re-adding.
      id: typeof it.id === "string" ? it.id : null,
      odoo_line_id: Number.isInteger(it.odoo_line_id) ? it.odoo_line_id : null,
      removed_from_s0: it.removed_from_s0 === true,
      product_name: it.product_name || "",
      unit: it.unit || "",
      quantity: Number(it.quantity) || 0,
      unit_price: Number(it.unit_price) || 0,
      // Issue #202 — lines are recreated on every save, so this only
      // survives because it's written fresh each time, not because rows
      // persist. Absent on a hand-typed line.
      odoo_product_id: Number.isInteger(it.odoo_product_id) ? it.odoo_product_id : null,
    }));

    const { data, error } = await supabase.rpc("sor_replace_items", {
      p_opportunity_id: opportunityId,
      p_items: rows,
    });
    if (error) throw error;
    return data || [];
  },

  // ── Stock availability (issue #202) ─────────────────────────────────────

  /**
   * Replaces the opportunity's stock snapshot. One row per opportunity — a
   * fetch or refresh always overwrites the previous reading, since stock is
   * never presented as live and only the latest figures matter.
   */
  async saveStockSnapshot(opportunityId, stock, actorId) {
    const { error } = await supabase.from("sor_stock_snapshots").upsert({
      opportunity_id: opportunityId,
      fetched_at: new Date().toISOString(),
      fetched_by: actorId || null,
      data: stock || {},
    });
    if (error) throw error;
  },

  async getStockSnapshot(opportunityId) {
    if (!opportunityId) return null;
    const { data, error } = await supabase
      .from("sor_stock_snapshots")
      .select("*")
      .eq("opportunity_id", opportunityId)
      .maybeSingle();
    if (error) throw error;
    return data || null;
  },

  // ── Notes / timeline ──────────────────────────────────────────────────────

  async getNotes(opportunityId) {
    if (!opportunityId) return [];
    // Through sor_logs_for_sors, not a table read: the table's read policy works out every
    // Stage Visit the caller may see across ALL SORs (about 7 s for a Stage Participant on prod,
    // against an 8 s timeout), so the notes came back empty. Same rule, this SOR only.
    const { data, error } = await supabase
      .rpc("sor_logs_for_sors", { p_opportunity_ids: [opportunityId] })
      .select("*, author:employees!sales_opportunity_logs_author_id_fkey(id, name, avatar_path)")
      .order("created_at", { ascending: true });

    if (error) throw error;
    return data || [];
  },

  /**
   * One page of an SOR's notes, oldest first: the `limit` newest strictly older
   * than `before` (ISO timestamp), or the newest overall when `before` is null.
   * A full page means older ones may remain.
   */
  async getNotesPage(opportunityId, { before = null, limit = 30 } = {}) {
    if (!opportunityId) return [];
    // See getNotes: the RPC, not the table, so the read stays fast for Stage Participants.
    let query = supabase
      .rpc("sor_logs_for_sors", { p_opportunity_ids: [opportunityId] })
      .select("*, author:employees!sales_opportunity_logs_author_id_fkey(id, name, avatar_path)")
      .limit(limit);
    query = olderThan(newestFirst(query), before);
    const { data, error } = await query;
    if (error) throw error;
    return (data || []).reverse();
  },

  /**
   * `attachments` are Cloudinary descriptors ({ url, name, type, bytes }) —
   * uploaded by the caller before the note is written, and stored on the log's
   * existing `metadata` column the same way task comments store theirs. A note
   * carrying files needs no text.
   */
  async addNote(opportunityId, authorId, content, attachments = [], mentions = [], references = []) {
    const trimmed = (content || "").trim();
    const files = (attachments || []).filter((a) => a?.url);
    if (!trimmed && files.length === 0 && references.length === 0)
      throw new Error("Add a note or attach a file.");

    // Only mentions whose name still appears in the posted text count. Picking
    // someone and then deleting the name is a change of mind, and notifying
    // them anyway would be a message about a note that never names them.
    const live = (mentions || []).filter(
      (m) => m?.id && m?.name && trimmed.includes(`@${m.name}`),
    );

    const metadata = {};
    if (files.length > 0) metadata.attachments = files;
    if (live.length > 0) metadata.mentions = live;
    if (references.length > 0) metadata.recordRefs = references;

    // Read the "before" evidence ahead of the insert below — once that
    // insert lands, a read of this same opportunity's logs would already
    // include the file this call is about to add, and no satisfied/
    // unsatisfied transition could ever be detected.
    let attachmentsBefore = null;
    let stageCode = null;
    let flowSnapshotId = null;
    if (files.length > 0) {
      const [{ data: opportunity }, { data: priorLogs }] = await Promise.all([
        supabase
          .from("sales_opportunities")
          .select("flow_stage_id, flow_snapshot_id")
          .eq("id", opportunityId)
          .single(),
        supabase
          .from("sales_opportunity_logs")
          .select("author_id, created_at, metadata")
          .eq("opportunity_id", opportunityId),
      ]);
      stageCode = opportunity?.flow_stage_id;
      flowSnapshotId = opportunity?.flow_snapshot_id;
      attachmentsBefore = (priorLogs || []).flatMap((log) =>
        (log.metadata?.attachments || []).map((a) => ({
          ...a,
          uploadedBy: log.author_id,
          uploadedAt: log.created_at,
        })),
      );
    }

    const { data, error } = await supabase
      .from("sales_opportunity_logs")
      .insert({
        opportunity_id: opportunityId,
        author_id: authorId,
        type: "COMMENT",
        content: trimmed,
        metadata: Object.keys(metadata).length > 0 ? metadata : null,
      })
      .select("*, author:employees!sales_opportunity_logs_author_id_fkey(id, name, avatar_path)")
      .single();

    if (error) throw error;

    if (live.length > 0) {
      const { data: author } = await supabase
        .from("employees")
        .select("name")
        .eq("id", authorId)
        .single();

      const { data: opportunity } = await supabase
        .from("sales_opportunities")
        .select("sales_reference, client_name")
        .eq("id", opportunityId)
        .single();

      const label =
        opportunity?.sales_reference || opportunity?.client_name || "an opportunity";
      const snippet = trimmed.length > 90 ? `${clipText(trimmed, 90)}…` : trimmed;

      // A mention is an invitation on any SOR: it records a read-only grant
      // (sor_grant_mention_view, a no-op for anyone who already has access)
      // and then notifies, so the click lands somewhere the person can open.
      // A failed grant must not lose the note.
      const toGrant = live.map((m) => m.id).filter((id) => id !== authorId);
      if (toGrant.length > 0) {
        const { error: grantError } = await supabase.rpc("sor_grant_mention_view", {
          p_opportunity_id: opportunityId,
          p_employee_ids: toGrant,
        });
        if (grantError) console.error("Failed to grant mention view:", grantError);
      }

      await Promise.all(
        live
          // Mentioning yourself is a way of writing, not a request for a
          // notification.
          .filter((m) => m.id !== authorId)
          .map((m) =>
            notificationService.createNotification({
              recipient_id: m.id,
              sender_id: authorId,
              // No "TASK" substring — notificationRouter's fallthrough would
              // send them to the task pages instead of the deal being
              // discussed. See src/utils/notificationRouter.js.
              type: "OPPORTUNITY_MENTION",
              title: "Mentioned on a deal",
              message: `${author?.name || "Someone"} mentioned you on ${label}: "${snippet}"`,
              reference_id: opportunityId,
            }),
          ),
      );
    }

    if (attachmentsBefore) {
      const attachmentsAfter = [
        ...attachmentsBefore,
        ...files.map((a) => ({ ...a, uploadedBy: data.author_id, uploadedAt: data.created_at })),
      ];

      await narrateNewlySatisfied(
        opportunityId,
        stageCode,
        flowSnapshotId,
        { attachments: attachmentsBefore },
        { attachments: attachmentsAfter },
        authorId,
      );
    }

    return data;
  },

  /** System-styled entries (stage moves, registration) attributed to the actor
   *  who triggered them, when known. Fire-and-forget: a failed note must never
   *  roll back the mutation that produced it. */
  async addSystemNote(opportunityId, content, metadata = null, authorId = null) {
    const { error } = await supabase.from("sales_opportunity_logs").insert({
      opportunity_id: opportunityId,
      author_id: authorId,
      type: "SYSTEM",
      content,
      metadata,
    });
    if (error) console.error("Failed to write opportunity system note:", error);
  },

  /**
   * Issue #204 Part 3 — Follow-up Cadence, "Log follow-up" (story 27/28).
   * Refuses when the SOR's current Stage carries no enabled cadence (its own
   * published Flow Snapshot's `snapshot_data.followUps`, never the live
   * `flow_stage_follow_ups` table — same "pinned to what was true at
   * registration" rule every other Flow Canvas setting follows), when the
   * actor is neither on the Deal Team nor resolves into the cadence's
   * recipients, or when proof is required and no attachment is given.
   *
   * A successful log writes a `FOLLOW_UP_LOGGED` timeline entry carrying the
   * open Stage Visit's id and the files, which both `nextFollowUpDue` (via
   * the SOR's own logs) and the server-side `sor_due_follow_ups` (via
   * `sales_opportunity_logs`) read as "the count restarted" (story 28).
   */
  async logFollowUp(opportunityId, { note, attachments = [] } = {}, actorId) {
    const opportunity = await opportunityService.getOpportunityById(opportunityId);
    if (!opportunity) throw new Error("That deal could not be found.");

    const stageId = currentStageId(opportunity);
    const currentVisit = await currentVisitFor(opportunityId);

    let followUps = [];
    if (opportunity.flow_snapshot_id) {
      const { data: snapshot, error } = await supabase
        .from("flow_snapshots")
        .select("snapshot_data")
        .eq("id", opportunity.flow_snapshot_id)
        .single();
      if (error) throw error;
      followUps = snapshot?.snapshot_data?.followUps || [];
    }

    const cadence = followUps.find((f) => f.id === stageId);
    if (!cadence || !cadence.enabled) {
      throw new Error("This Stage has no active Follow-up Cadence, so there is nothing to log against.");
    }

    const isDealTeam = dealTeamIds(opportunity).includes(String(actorId));
    if (!isDealTeam) {
      const recipientIds = await resolveSelectorIds(cadence.recipients, opportunity);
      if (!recipientIds.includes(String(actorId))) {
        throw new Error("Only the Deal Team or this cadence's recipients can log a follow-up.");
      }
    }

    const files = (attachments || []).filter((a) => a?.url);
    if (cadence.proofRequired !== false && files.length === 0) {
      throw new Error("This Follow-up Cadence requires at least one attachment as proof.");
    }

    await opportunityService.addSystemNote(
      opportunityId,
      note?.trim() ? `Follow-up logged: ${note.trim()}` : "Follow-up logged",
      {
        event: "FOLLOW_UP_LOGGED",
        stageVisitId: currentVisit?.id ?? null,
        stageId,
        attachments: files,
        employeeId: actorId,
      },
      actorId,
    );

    return true;
  },

  /**
   * Issue #204 Part 2 — resolves a pending "When confirmed" Stage Action
   * run: `"create"` builds exactly what the automatic path would have (via
   * the same `buildAndCreateActionTask` helper), `"skip"` creates nothing.
   * Refuses client-side too when `actorId` doesn't resolve into the run's
   * stored decider selectors — defense in depth; `sor_decide_action_run`'s
   * own check is the real gate.
   */
  async decideAction(runId, decision, actorId) {
    if (!["create", "skip"].includes(decision)) {
      throw new Error(`decideAction: invalid decision "${decision}".`);
    }

    const { data: run, error: runError } = await supabase
      .from("sor_action_runs")
      .select("*")
      .eq("id", runId)
      .single();
    if (runError) throw runError;

    const { data: existing, error: existingError } = await supabase
      .from("sales_opportunities")
      .select(PARTICIPANT_SELECT)
      .eq("id", run.opportunity_id)
      .single();
    if (existingError) throw existingError;

    const deciderIds = await resolveDeciderIds(run.decider || [], existing);
    if (!deciderIds.map(String).includes(String(actorId))) {
      throw new Error("You are not a Decider for this action.");
    }

    const { data: action, error: actionError } = await supabase
      .from("flow_stage_actions")
      .select("*")
      .eq("id", run.action_id)
      .single();
    if (actionError) throw actionError;

    // #788: a run whose "open" step failed is saved as failed; Create may be pressed again for it.
    // A decided run whose "open" step never finished (nothing created yet) can be created again too.
    const stuck = isStuckOpenRun(run, action);
    const retrying = decision === "create" && (run.outcome === "failed" || stuck);
    if (run.outcome !== "pending" && !retrying) {
      throw new Error("This action has already been decided.");
    }

    const { data: stage, error: stageError } = await supabase
      .from("flow_stages")
      .select("*")
      .eq("id", run.stage_id)
      .single();
    if (stageError) throw stageError;

    const templateContext = {
      salesReference: existing.sales_reference,
      projectTitle: existing.project_title,
      company: existing.client_name,
      stageName: stage.name,
      dealOwnerName: existing.deal_owner_name || existing.owner_name || null,
      saleType: existing.sale_type || null,
    };

    if (retrying) {
      // Back to the decided-and-created state the create functions accept, then run the step again.
      // A stuck run is already in that state.
      if (run.outcome === "failed") {
        const { error: reopenError } = await supabase.rpc("sor_finish_action_run", { p_run_id: runId, p_outcome: "created" });
        if (reopenError) throw reopenError;
      }
    } else {
      const { error: decideError } = await supabase.rpc("sor_decide_action_run", {
        p_run_id: runId,
        p_decision: decision,
        p_actor_id: actorId,
      });
      if (decideError) throw decideError;
      // #901: the decision notice in this Decider's inbox is resolved once the run is decided.
      await notificationService
        .resolveDecisionNotices(existing.id, actorId, decisionNoticeTitle(action, templateContext))
        .catch(() => {});
    }

    if (decision === "skip") {
      await opportunityService.addSystemNote(
        existing.id,
        `Skipped: ${stageActionName(action)} (${stage.name}).`,
        { event: "ACTION_RUN_SKIPPED", stageId: stage.id, actionId: action.id, runId },
        actorId,
      ).catch(() => {});
      return { outcome: "skipped" };
    }

    if (action.kind === "open_purchase_request") {
      const { data: requestId, error: openError } = await supabase.rpc("sor_open_purchase_request", {
        p_run_id: runId,
      });
      if (openError) {
        const { error: failError } = await supabase.rpc("sor_finish_action_run", { p_run_id: runId, p_outcome: "failed" });
        if (failError) console.error("Could not mark the Stage Action failed; it can still be created again:", failError);
        throw openError;
      }
      await notePurchaseRequestOpened(existing.id, stage, action.id, requestId, actorId).catch(() => {});
      return { outcome: "created" };
    }
    if (action.kind === "open_costing_matrix" || action.kind === "evaluate_specification") {
      const { data: matrixId, error: openError } = await supabase.rpc("sor_open_costing_matrix", {
        p_run_id: runId,
      });
      if (openError) {
        const { error: failError } = await supabase.rpc("sor_finish_action_run", { p_run_id: runId, p_outcome: "failed" });
        if (failError) console.error("Could not mark the Stage Action failed; it can still be created again:", failError);
        throw openError;
      }
      await noteCostingMatrixOpened(existing.id, stage, action.id, matrixId, actorId).catch(() => {});
      return { outcome: "created" };
    }
    // #788: a task that fails to build is saved as failed and shown to the person, so Create can be tried again.
    const failedNow = [];
    await buildAndCreateActionTask(action, existing, stage, actorId, run, templateContext, failedNow);
    if (failedNow.length) throw new Error(`Could not create "${failedNow[0]}". Please try again.`);
    return { outcome: "created" };
  },

  /**
   * Issue #204 Part 2 — the pending "When confirmed" runs on this SOR that
   * `actorId` may decide, with enough rendered detail for the Decider card
   * (title, what it would create, for whom). Never returns a run the actor
   * doesn't resolve into — `decideAction`/`sor_decide_action_run` refuse it
   * anyway, but a non-Decider should never see Create/Skip in the first
   * place (spec story 20).
   */
  async getPendingActionsForActor(opportunityId, actorId) {
    if (!opportunityId || !actorId) return [];

    const { data: runs, error: runsError } = await supabase
      .from("sor_action_runs")
      .select("*")
      .eq("opportunity_id", opportunityId)
      .in("outcome", ["pending", "failed", "created"]);
    if (runsError) throw runsError;
    if (!runs?.length) return [];

    const { data: existing, error: existingError } = await supabase
      .from("sales_opportunities")
      .select(PARTICIPANT_SELECT)
      .eq("id", opportunityId)
      .single();
    if (existingError) throw existingError;

    const actionIds = [...new Set(runs.map((r) => r.action_id))];
    const stageIds = [...new Set(runs.map((r) => r.stage_id))];
    const [{ data: actions, error: actionsError }, { data: stages, error: stagesError }, { data: employees, error: employeesError }] =
      await Promise.all([
        supabase.from("flow_stage_actions").select("*").in("id", actionIds),
        supabase.from("flow_stages").select("*").in("id", stageIds),
        supabase.from("employees").select("id, name"),
      ]);
    if (actionsError) throw actionsError;
    if (stagesError) throw stagesError;
    if (employeesError) throw employeesError;
    const actionById = new Map((actions || []).map((a) => [a.id, a]));
    const stageById = new Map((stages || []).map((s) => [s.id, s]));
    const employeeNameById = new Map((employees || []).map((e) => [String(e.id), e.name]));

    const results = [];
    for (const run of runs) {
      const action = actionById.get(run.action_id);
      const stage = stageById.get(run.stage_id);
      if (!action || !stage) continue;
      // A "created" run is listed only when its "open" step never finished.
      const stuck = isStuckOpenRun(run, action);
      if (run.outcome === "created" && !stuck) continue;

      const deciderIds = await resolveDeciderIds(run.decider || [], existing);
      if (!deciderIds.map(String).includes(String(actorId))) continue;

      const config = action.config || {};
      const templateContext = {
        salesReference: existing.sales_reference,
        projectTitle: existing.project_title,
        company: existing.client_name,
        stageName: stage.name,
        dealOwnerName: existing.deal_owner_name || existing.owner_name || null,
        saleType: existing.sale_type || null,
      };

      // Structured, not a pre-built sentence — spec: the card shows "what it
      // would create and for whom" (story 14), so the actual assignee(s) the
      // real builder would use, not a placeholder or a bare count.
      // `PendingActionDecisions.jsx` turns this into a sentence.
      const target =
        action.kind === "open_purchase_request"
          ? { kind: "purchase_request" }
          : action.kind === "open_costing_matrix" || action.kind === "evaluate_specification"
          ? { kind: "costing_matrix" }
          : action.kind === "create_group_task"
          ? {
              kind: "group",
              members: (config.members || []).map((m) => ({
                id: m.employeeId,
                name: employeeNameById.get(String(m.employeeId)) || "Former employee",
              })),
            }
          : {
              kind: "individual",
              // No configured assignee means the builder falls back to
              // whichever Decider clicks Create (`loggedById: config.loggedById
              // || actorId` in buildAndCreateActionTask) — genuinely "you",
              // not a stand-in for missing data.
              assignee: config.loggedById
                ? { id: config.loggedById, name: employeeNameById.get(String(config.loggedById)) || "Former employee" }
                : null,
            };

      results.push({
        runId: run.id,
        actionId: action.id,
        stageName: stage.name,
        title: renderActionTitle(action, templateContext),
        target,
        failed: run.outcome === "failed" || stuck,
      });
    }

    return results;
  },

  // ── SOR Members ────────────────────────────────────────────────────────────

  /** Everyone added to this deal (docs/crm-pipeline-redesign.md's SOR Member), oldest first. */
  async getMembers(opportunityId) {
    if (!opportunityId) return [];
    const { data, error } = await supabase
      .from("sales_opportunity_members")
      .select(
        "*, employee:employees!sales_opportunity_members_employee_id_fkey(id, name, avatar_path, department, sub_department)",
      )
      .eq("opportunity_id", opportunityId)
      .order("added_at", { ascending: true });
    if (error) throw error;
    return data || [];
  },

  /**
   * Adds someone as an SOR Member — additive and permanent (the glossary's
   * own words): there is no remove path, and re-adding an existing member is
   * a safe no-op rather than a duplicate row or an error, enforced by
   * `sales_opportunity_members_unique` (0044).
   *
   * This is "the existing assignment flow" ticket 5's `assignment` kind
   * satisfies itself through — assigning a purchasing officer at Proposal
   * Submitted is exactly this call.
   */
  async addMember(opportunityId, employeeId, actorId, { conditionId = null } = {}) {
    if (!employeeId) throw new Error("Choose someone to add.");

    const existingMembers = await opportunityService.getMembers(opportunityId);
    const already = existingMembers.find((m) => m.employee_id === employeeId);
    if (already) return already;

    const { data: employee, error: employeeError } = await supabase
      .from("employees")
      .select("id, name, department, sub_department")
      .eq("id", employeeId)
      .single();
    if (employeeError) throw employeeError;

    const { data: opportunity, error: opportunityError } = await supabase
      .from("sales_opportunities")
      .select("status, flow_stage_id, flow_snapshot_id")
      .eq("id", opportunityId)
      .single();
    if (opportunityError) throw opportunityError;

    // Issue #294: an Assignment condition is a call-in — the person added
    // through it becomes a Stage Participant, windowed by the condition's
    // own `config.access`.
    if (conditionId) {
      const currentVisitId = await opportunityService.getCurrentStageVisitId(opportunityId);
      if (currentVisitId) {
        const { data: condition } = await supabase
          .from("stage_conditions")
          .select("config")
          .eq("id", conditionId)
          .maybeSingle();
        await sorStageParticipantService.openWindow(
          {
            opportunityId,
            employeeId,
            source: "assignment",
            sourceId: conditionId,
            openedVisitId: currentVisitId,
            access: condition?.config?.access,
          },
          actorId,
        ).catch((err) => console.error("openWindow failed for assignment condition:", err));
      }
    }

    const { data, error } = await supabase
      .from("sales_opportunity_members")
      .insert({ opportunity_id: opportunityId, employee_id: employeeId, added_by: actorId })
      .select(
        "*, employee:employees!sales_opportunity_members_employee_id_fkey(id, name, avatar_path, department, sub_department)",
      )
      .single();
    if (error) throw error;

    await opportunityService.addSystemNote(
      opportunityId,
      `${employee.name} added as a member of this deal.`,
      { event: "SOR_MEMBER_ADDED", memberEmployeeId: employee.id, employeeId: actorId },
      actorId,
    );

    const groupsByEmployee = groupIdsByEmployee(await employeeGroupService.list());
    await narrateNewlySatisfied(
      opportunityId,
      opportunity.flow_stage_id || opportunity.status,
      opportunity.flow_snapshot_id,
      { members: membersForGate(existingMembers, groupsByEmployee) },
      { members: membersForGate([...existingMembers, data], groupsByEmployee) },
      actorId,
    );

    await autoMoveIfReady(opportunityId, actorId);

    return data;
  },

  // ── Stage conditions — tickbox satisfaction ───────────────────────────────

  /**
   * Ticks a `tickbox` condition for this deal. The one kind with no other
   * evidence (docs/stage-gate-engine-spec.md), so the status row IS the
   * certification — unlike attachment/field/assignment, there is no live
   * record to evaluate, only this direct action. Idempotent: a condition
   * once satisfied stays satisfied (D31), so ticking it again is a no-op
   * that returns the original row rather than overwriting who satisfied it.
   */
  autoMoveIfReady,

  async satisfyCondition(opportunityId, conditionId, actorId) {
    const { data: opp, error: oppError } = await supabase
      .from("sales_opportunities")
      .select("flow_snapshot_id")
      .eq("id", opportunityId)
      .single();
    if (oppError) throw oppError;

    let condition;
    if (opp.flow_snapshot_id) {
      const { data: snapshot } = await supabase
        .from("flow_snapshots")
        .select("snapshot_data")
        .eq("id", opp.flow_snapshot_id)
        .single();
      const allConditions = snapshot?.snapshot_data?.conditions || [];
      condition = allConditions.find(c => c.id === conditionId);
      if (!condition) {
        throw new Error("This condition has been archived and no longer applies.");
      }
    } else {
      const { data: liveCondition, error: conditionError } = await supabase
        .from("stage_conditions")
        .select("*")
        .eq("id", conditionId)
        .single();
      if (conditionError) throw conditionError;
      if (liveCondition.archived_at) {
        throw new Error("This condition has been archived and no longer applies.");
      }
      condition = liveCondition;
    }

    if (condition.kind !== CONDITION_KINDS.TICKBOX) {
      throw new Error("Only a tickbox condition can be satisfied this way.");
    }

    // Issue #413 — resolving "the current visit" and writing the tick used to
    // be two separate requests, so a Revert landing between them could steal
    // the write onto whatever visit opened next. sor_certify_condition does
    // both in one transaction: either this Stage is still open when the row
    // goes in, or the certify is refused outright (issue #203, story 28's
    // same visit-scoping, now race-proof).
    const { data, error } = await supabase.rpc("sor_certify_condition", {
      p_opportunity_id: opportunityId,
      p_condition_id: conditionId,
      p_stage_id: condition.stage_id,
      p_actor_id: actorId,
    });
    if (error) throw error;
    const result = data?.[0];

    if (result.was_new) {
      await noteConditionSatisfied(opportunityId, condition, actorId);
      await autoMoveIfReady(opportunityId, actorId);
    }

    return result;
  },

  /**
   * The id of the SOR's currently-open Stage Visit, or null for a legacy
   * pipeline deal. Exposed for the UI (issue #203, stories 12/28): a
   * condition-row attachment upload stamps this into the file's metadata
   * alongside `conditionId`, so evidence given now is never read back as
   * satisfying a future loop back to the same Stage.
   */
  async getCurrentStageVisitId(opportunityId) {
    const visit = await currentVisitFor(opportunityId);
    return visit?.id ?? null;
  },

  /**
   * ADR 0021 / #295: employee ids who may see `visitId` right now, per
   * `sor_visit_audience`. The SOR chat's mention roster and its
   * mention-notification routing both read through this — nothing else
   * decides who belongs in either. Returns `null` (not an empty list) when
   * there is no visit to scope by, so a legacy pipeline deal with no Stage
   * Visits is left unrestricted rather than restricted to nobody.
   */
  async getVisitAudienceIds(opportunityId, visitId) {
    if (!opportunityId || !visitId) return null;
    const { data, error } = await supabase.rpc("sor_visit_audience", {
      p_opportunity_id: opportunityId,
      p_visit_id: visitId,
    });
    if (error) throw error;
    return (data || []).map((row) => (typeof row === "string" ? row : row.sor_visit_audience));
  },

  /**
   * ADR 0021 / #297: full | participant | locked | none for the caller on
   * this opportunity, from `sor_access_level`. Drives which SOR-modal view
   * renders and gates the calls below.
   */
  async getAccessLevel(opportunityId) {
    if (!opportunityId) return "none";
    const { data, error } = await supabase.rpc("sor_access_level", { p_opportunity_id: opportunityId });
    if (error) throw error;
    return data || "none";
  },

  /**
   * #379: the database's own answer to "may I edit this SOR?" —
   * `sor_can_edit_opportunity`, the same function the update policies use.
   */
  async canEdit(opportunityId) {
    if (!opportunityId) return false;
    const { data, error } = await supabase.rpc("sor_can_edit_opportunity", { p_opportunity_id: opportunityId });
    if (error) throw error;
    return data === true;
  },

  /**
   * ADR 0021 / #297: whether the caller may open the Journey tab —
   * `sor_can_view_journey`. Always true at full access; at participant
   * access, matched against the owning flow's `journey_viewers` selectors
   * (flow_access_settings, #292).
   */
  async getCanViewJourney(opportunityId) {
    if (!opportunityId) return false;
    const { data, error } = await supabase.rpc("sor_can_view_journey", { p_opportunity_id: opportunityId });
    if (error) throw error;
    return !!data;
  },

  /**
   * ADR 0021 / #297: the locked-view summary (Sales Reference, project,
   * current Stage name, restricted flag) from `sor_locked_summary`. Used both
   * for a locked viewer's whole modal and for a full/participant viewer's
   * "This stage is restricted" banner — same call, same rule. Null below
   * locked access.
   */
  /**
   * My SORs — every deal this person was called into, open windows and closed
   * ones alike.
   *
   * ADR 0021 deliberately keeps a Stage Participant out of
   * `sales_opportunities`: `sor_read` is Super Admin, Deal Team or Always-sees,
   * so the SORS register structurally cannot list a deal someone was merely
   * called into. That left 11 people on staging holding 33 valid access
   * windows with nowhere to see them. This is that list.
   *
   * It reads `sor_stage_participants` rather than the register because that is
   * the one table whose read policy already names the person themselves
   * (`employee_id = get_employee_id()`), which is why this needs no new policy.
   * The per-deal headline comes from `sor_locked_summary`, the same
   * security-definer projection the locked modal uses — safe at every access
   * level and money-free by construction.
   *
   * One row per deal, with its windows listed under it. Two call-ins on one
   * person are two windows (CONTEXT.md, Stage Participant) and stay visible as
   * two, because "why can I see this" has two different answers.
   */
  async getMySors(employeeId) {
    if (!employeeId) return [];

    // A Mention Window (`sor_mention_viewers`) is the same kind of "you were
    // called in": one per visit the person was mentioned on, closed once the
    // SOR has left it. RLS lets a person read only their own rows.
    // #478: the SORs this person is on the Deal Team of: Full access, no window.
    // "Your move": the open work this person owes, per SOR. An SOR they owe
    // work on is always listed, even if no window names it.
    const [{ data: windows, error }, mentionRows, dealTeamIds, moves] = await Promise.all([
      supabase
        .from("sor_stage_participants")
        .select("*")
        .eq("employee_id", employeeId)
        .order("created_at", { ascending: false }),
      opportunityService.getMyMentionGrants(employeeId),
      opportunityService.getMyDealTeamSorIds(),
      opportunityService.getMySorMoves(employeeId),
    ]);
    if (error) throw error;
    if (
      (!windows || windows.length === 0) &&
      mentionRows.length === 0 &&
      dealTeamIds.length === 0 &&
      Object.keys(moves).length === 0
    )
      return [];

    const shape = windows?.length ? await shapeAccessWindows(windows) : () => null;

    const byOpportunity = new Map();
    for (const w of windows || []) {
      if (!byOpportunity.has(w.opportunity_id)) byOpportunity.set(w.opportunity_id, []);
      byOpportunity.get(w.opportunity_id).push(w);
    }

    const mentionsByOpportunity = new Map();
    for (const m of mentionRows) {
      if (!mentionsByOpportunity.has(m.opportunity_id)) mentionsByOpportunity.set(m.opportunity_id, []);
      mentionsByOpportunity.get(m.opportunity_id).push(m);
      if (!byOpportunity.has(m.opportunity_id)) byOpportunity.set(m.opportunity_id, []);
    }

    for (const id of [...dealTeamIds, ...Object.keys(moves)]) {
      if (!byOpportunity.has(id)) byOpportunity.set(id, []);
    }
    const dealTeam = new Set(dealTeamIds);

    // #1193: an archived SOR is put away from My work (it still opens from a link); so is a deleted one (SA11).
    // #478: the SOR code, client, Sales Flow and last activity the filters need.
    // All three reads are keyed by SOR id, so they run together; an archived
    // SOR's facets are simply never looked up.
    const candidateIds = [...byOpportunity.keys()];
    // The headlines come in one call for every SOR. Asking once per SOR sent
    // 151 requests per page open for one person, part of the burst that ran
    // prod out of memory on 2026-12-09. A failed read leaves the headlines blank, as before.
    const [archivedIds, facets, stageColors, summaries] = await Promise.all([
      opportunityService.getArchivedAmong(candidateIds),
      opportunityService.getMySorsFacets(candidateIds),
      opportunityService.getMySorsStageColors(candidateIds),
      opportunityService.getLockedSummaries(candidateIds).catch(() => ({})),
    ]);
    for (const archivedId of archivedIds) {
      byOpportunity.delete(archivedId);
    }

    const rows = [...byOpportunity.entries()].map(
      ([opportunityId, ownWindows]) => {
        const summary = summaries[opportunityId] ?? null;
        const mentions = mentionsByOpportunity.get(opportunityId) || [];
        const allWindows = [
          ...(dealTeam.has(opportunityId)
            ? [{ id: `deal-team-${opportunityId}`, source: SOURCE_DEAL_TEAM, closedAt: null, createdAt: null, reachLabel: "the whole SOR (Full access)" }]
            : []),
          ...ownWindows.map(shape),
          ...mentions.map((m) => ({
            id: `mention-${m.id ?? opportunityId}`,
            source: SOURCE_MENTION,
            mentionedBy: m.granted_by_name ?? null,
            calledInAtStageName: m.stage_name ?? null,
            closedAt: m.closed_at ?? null,
            createdAt: m.created_at ?? null,
            reachLabel: m.stage_visit_id ? "this Stage until it moves" : "this SOR, read-only",
          })),
        ].sort(
          (a, b) =>
            Number(b.source === SOURCE_DEAL_TEAM) - Number(a.source === SOURCE_DEAL_TEAM) ||
            new Date(b.createdAt || 0) - new Date(a.createdAt || 0),
        );
        return {
          opportunityId,
          salesReference: summary?.sales_reference ?? null,
          projectTitle: summary?.project_title ?? null,
          currentStageName: summary?.current_stage_name ?? null,
          currentStageColor: stageColors[opportunityId] ?? null,
          sorCode: facets[opportunityId]?.sorCode ?? null,
          clientName: facets[opportunityId]?.clientName ?? null,
          saleTypeName: facets[opportunityId]?.saleTypeName ?? null,
          lastActivityAt: facets[opportunityId]?.lastActivityAt ?? null,
          // Owing work keeps an SOR current even when no window is open on it.
          isOpen: allWindows.some((w) => !w.closedAt) || (moves[opportunityId] || []).length > 0,
          windows: allWindows,
          moves: moves[opportunityId] || [],
        };
      },
    );

    // Open work first; within each group the most recent call-in leads.
    return rows.sort((a, b) => Number(b.isOpen) - Number(a.isOpen));
  },

  /**
   * The My SORs badge: how many SORs this person still has an OPEN window on.
   * Closed windows are listed on the screen but never counted — the badge is
   * "work waiting", not "SORs I have touched".
   *
   * Counts distinct SORs, not windows, even though two call-ins on one SOR are
   * deliberately two windows (CONTEXT.md, Stage Participant). The badge has to
   * match what the screen shows when it is clicked, and the screen shows one
   * row per SOR; a badge of 2 over a list of 1 reads as a bug.
   */
  /**
   * This person's own access windows on ONE deal, for the banner the SOR modal
   * shows a Stage Participant. Same shaping as My SORs, so the two cannot
   * describe the same window differently.
   */
  async getMyWindowsOn(opportunityId, employeeId) {
    if (!opportunityId || !employeeId) return [];
    const { data, error } = await supabase
      .from("sor_stage_participants")
      .select("*")
      .eq("opportunity_id", opportunityId)
      .eq("employee_id", employeeId)
      .order("created_at", { ascending: true });
    if (error) throw error;
    if (!data || data.length === 0) return [];
    const shape = await shapeAccessWindows(data);
    return data.map(shape);
  },

  /**
   * This person's Mention Windows, with who mentioned them, on which Stage,
   * and when the SOR left it (`closed_at`, null while open or on an SOR with
   * no visit). Never throws: My SORs must still list the windows if this fails.
   */
  async getMyMentionGrants(employeeId) {
    if (!employeeId) return [];
    const { data, error } = await supabase
      .from("sor_mention_viewers")
      .select(
        "id, opportunity_id, granted_by, created_at, stage_visit_id, granter:employees!sor_mention_viewers_granted_by_fkey(name), visit:sor_stage_visits(left_at, undone_at, flow_stages(name))",
      )
      .eq("employee_id", employeeId);
    if (error) return [];
    return (data || []).map((r) => ({
      ...r,
      granted_by_name: r.granter?.name ?? null,
      stage_name: r.visit?.flow_stages?.name ?? null,
      closed_at: r.stage_visit_id ? (r.visit?.left_at ?? r.visit?.undone_at ?? null) : null,
    }));
  },

  /**
   * #478: the SORs this person is on the Deal Team of (`sor_my_deal_team_sor_ids`,
   * the one Deal Team definition). Throws on failure: a silent empty list would
   * hide the person's own SORs.
   */
  async getMyDealTeamSorIds() {
    // A `setof uuid` function comes back as a plain array of uuid strings. Paged: someone can be on
    // more than the 1,000 Deal Teams one call returns; the function lists them by SOR id, so the
    // pages line up.
    return fetchAllRows(() => supabase.rpc("sor_my_deal_team_sor_ids"));
  },

  /** #478: `sor_my_sors_facets` keyed by SOR — the SOR code, client, Sales Flow and last activity. */
  async getMySorsFacets(opportunityIds) {
    if (!opportunityIds?.length) return {};
    // Paged: one row per SOR, and someone can be on more than the 1,000 rows one call returns.
    const data = await fetchAllRows(() =>
      supabase.rpc("sor_my_sors_facets", { p_opportunity_ids: opportunityIds }).order("opportunity_id"),
    );
    return Object.fromEntries(
      data.map((r) => [
        r.opportunity_id,
        { sorCode: r.sor_code ?? null, clientName: r.client_name ?? null, saleTypeName: r.sale_type_name ?? null, lastActivityAt: r.last_activity_at ?? null },
      ]),
    );
  },

  /**
   * #739: each SOR's current Stage colour, read from the SOR's own pinned Flow
   * Snapshot (the same `color` key the Flow Canvas paints). A Stage with no
   * colour, or no snapshot, is simply absent so the badge stays neutral.
   */
  async getMySorsStageColors(opportunityIds) {
    if (!opportunityIds?.length) return {};
    const opps = await fetchAllRowsIn(opportunityIds, (chunk) =>
      supabase.from("sales_opportunities").select("id, flow_stage_id, flow_snapshot_id").in("id", chunk).order("id"),
    );
    const snapshotIds = [...new Set((opps || []).map((o) => o.flow_snapshot_id).filter(Boolean))];
    if (!snapshotIds.length) return {};
    const { data: snaps, error: snapError } = await supabase
      .from("flow_snapshots")
      .select("id, snapshot_data")
      .in("id", snapshotIds);
    if (snapError) throw snapError;
    const stagesBySnapshot = new Map((snaps || []).map((s) => [s.id, s.snapshot_data?.stages || []]));
    const colors = {};
    for (const o of opps || []) {
      const stage = (stagesBySnapshot.get(o.flow_snapshot_id) || []).find((st) => st.id === o.flow_stage_id);
      if (stage?.color) colors[o.id] = stage.color;
    }
    return colors;
  },

  /**
   * "Your move" on My SOR Work: the open work this person owes on each SOR,
   * keyed by SOR. Three kinds, each read through a policy that already names
   * the person: their own individual tasks, their unfinished part of an
   * active group task, and Purchase Requests they are the Buyer of that still
   * have an unsettled item. A mention is not a move: it is listed under
   * Watching. Oldest first, so the first move is the one waiting longest.
   */
  async getMySorMoves(employeeId) {
    if (!employeeId) return {};
    const [tasksRes, partsRes, requestsRes] = await Promise.all([
      supabase
        .from("tasks")
        .select("id, opportunity_id, project_title, task_description, status, created_at, end_at")
        .eq("logged_by", employeeId)
        .not("opportunity_id", "is", null)
        .in("status", [TASK_STATUS.INCOMPLETE, TASK_STATUS.NOT_APPROVED]),
      supabase
        .from("committee_task_members")
        .select("id, task_description, status, created_at, task:committee_tasks!inner(id, title, status, due_date, opportunity_id)")
        .eq("employee_id", employeeId)
        .neq("status", GROUP_MEMBER_STATUS.DONE)
        .eq("task.status", GROUP_TASK_STATUS.ACTIVE)
        .not("task.opportunity_id", "is", null),
      // Every SOR request this person ever bought for, in pages: the server
      // stops at 1,000 rows without an error, so a long-serving buyer's open
      // requests could fall off the list.
      fetchAllRows(() =>
        supabase
          .from("purchase_requests")
          .select("id, opportunity_id, pr_number, title, created_at, items:purchase_request_items(status)")
          .eq("buyer_id", employeeId)
          .not("opportunity_id", "is", null)
          .order("id", { ascending: true }),
      ).then((data) => ({ data, error: null })),
    ]);
    for (const res of [tasksRes, partsRes, requestsRes]) if (res.error) throw res.error;

    const moves = {};
    const add = (sorId, move) => {
      if (!sorId) return;
      (moves[sorId] ||= []).push(move);
    };
    for (const t of tasksRes.data || []) {
      add(t.opportunity_id, {
        id: t.id,
        entityType: "TASK",
        kind: t.status === TASK_STATUS.NOT_APPROVED ? "Redo task" : "Task",
        label: t.project_title || t.task_description?.split("\n")[0] || "Task",
        since: t.created_at,
        dueAt: t.end_at || null,
      });
    }
    for (const m of partsRes.data || []) {
      add(m.task?.opportunity_id, {
        id: m.task.id,
        entityType: "GROUP_TASK",
        kind: "Group task",
        label: m.task_description?.split("\n")[0] || m.task.title || "Your part",
        since: m.created_at,
        dueAt: m.task.due_date || null,
      });
    }
    for (const r of requestsRes.data || []) {
      const open = (r.items || []).filter((i) => !isClosedStatus(i.status)).length;
      if (open === 0) continue;
      add(r.opportunity_id, {
        id: r.id,
        entityType: "PURCHASE_REQUEST",
        kind: "Purchase Request",
        label: `${open} item${open === 1 ? "" : "s"} to buy${r.pr_number ? ` · ${r.pr_number}` : ""}`,
        since: r.created_at,
        dueAt: null,
      });
    }
    for (const list of Object.values(moves)) {
      list.sort((a, b) => new Date(a.since || 0) - new Date(b.since || 0));
    }
    return moves;
  },

  /**
   * The My SOR Work badge: how many SORs have a move waiting on this person.
   * Counts SORs, not moves, to match the "Needs you" group the badge opens.
   */
  async countMyOpenSors(employeeId) {
    if (!employeeId) return 0;
    const moves = await opportunityService.getMySorMoves(employeeId);
    const ids = Object.keys(moves);
    const archived = new Set(await opportunityService.getArchivedAmong(ids));
    return ids.filter((id) => !archived.has(id)).length;
  },

  /** #1193: which of these SORs are archived. Archived SORs leave My work, the List and the Board. */
  async getArchivedAmong(opportunityIds) {
    if (!opportunityIds?.length) return [];
    // SA11: archived or deleted, read through `sor_put_away_among`. A plain read of
    // sales_opportunities came back empty for anyone not on the Deal Team (the SOR read
    // rule), so archived SORs stayed on a Stage Participant's list, and deleted SORs
    // were never checked at all. A chunk of ids at a time: someone on hundreds of SORs
    // would pass the request size limit.
    const out = [];
    for (let i = 0; i < opportunityIds.length; i += 200) {
      const chunk = opportunityIds.slice(i, i + 200);
      const rows = await fetchAllRows(() => supabase.rpc("sor_put_away_among", { p_opportunity_ids: chunk }));
      out.push(...rows);
    }
    return out;
  },

  /** #1193: archives or un-archives an SOR. Super Admin only; the database refuses anyone else. */
  async setArchived(id, archived) {
    const { data, error } = await supabase.rpc("sor_set_archived", {
      p_opportunity_id: id,
      p_archived: Boolean(archived),
    });
    if (error) throw error;
    return data;
  },

  /** #1193: the Archived tab. Live (not deleted, not scratch) archived SORs, newest archive first. */
  async getArchivedOpportunities() {
    return fetchAllRows(() =>
      supabase
        .from("sales_opportunities")
        .select(`${PARTICIPANT_SELECT}, archived_by_employee:employees!sales_opportunities_archived_by_fkey(id, name, avatar_path)`)
        .not("archived_at", "is", null)
        .neq("is_deleted", true)
        .eq("is_scratch", false)
        .order("archived_at", { ascending: false })
        .order("id", { ascending: true }),
    );
  },

  /**
   * #474: the prohibited screen's one fact — the Deal Owner to ask — from
   * `sor_access_contact`. `found: false` when the SOR does not exist.
   */
  async getAccessContact(opportunityId) {
    if (!opportunityId) return { found: false, dealOwnerName: null };
    const { data, error } = await supabase.rpc("sor_access_contact", { p_opportunity_id: opportunityId });
    if (error) throw error;
    const row = data?.[0];
    return row ? { found: true, dealOwnerName: row.deal_owner_name ?? null } : { found: false, dealOwnerName: null };
  },

  /**
   * #475: every live Stage Visit on the SOR beside the ones this viewer can
   * read, so the timeline can mark the hidden ones instead of leaving a gap.
   */
  async getVisitVisibility(opportunityId) {
    if (!opportunityId) return { visits: [], visibleIds: [] };
    const [{ data: visits, error }, { data: idRows, error: idErr }] = await Promise.all([
      supabase
        .from("sor_stage_visits")
        .select("id, sequence, entered_at, left_at, flow_stages(name)")
        .eq("opportunity_id", opportunityId)
        .is("undone_at", null)
        .order("sequence", { ascending: true }),
      supabase.rpc("sor_visible_visit_ids", { p_opportunity_id: opportunityId }),
    ]);
    if (error) throw error;
    if (idErr) throw idErr;
    const visibleIds = (idRows || []).map((row) => (typeof row === "string" ? row : row.sor_visible_visit_ids));
    return { visits: visits || [], visibleIds };
  },

  /**
   * #475: this person's Mention Windows on one SOR — who mentioned them, on
   * which Stage, and whether the SOR has since left it. RLS returns only the
   * caller's own rows.
   */
  async getMyMentionWindowsOn(opportunityId, employeeId) {
    if (!opportunityId || !employeeId) return [];
    const { data, error } = await supabase
      .from("sor_mention_viewers")
      .select(
        "id, created_at, stage_visit_id, granter:employees!sor_mention_viewers_granted_by_fkey(name), visit:sor_stage_visits(left_at, undone_at, flow_stages(name))",
      )
      .eq("opportunity_id", opportunityId)
      .eq("employee_id", employeeId)
      .order("created_at", { ascending: true });
    if (error) throw error;
    return (data || []).map((r) => ({
      id: r.id,
      mentionedBy: r.granter?.name ?? null,
      stageName: r.visit?.flow_stages?.name ?? null,
      hasVisit: !!r.stage_visit_id,
      closed: !!r.stage_visit_id && !!(r.visit?.left_at || r.visit?.undone_at),
    }));
  },

  /**
   * #476: which of these people a Mention would open a Mention Window for —
   * `sor_mention_window_candidates`, the same rule the grant applies, so the
   * composer's hint never promises access the grant would not give.
   */
  async getMentionWindowCandidates(opportunityId, employeeIds) {
    if (!opportunityId || !employeeIds?.length) return [];
    const { data, error } = await supabase.rpc("sor_mention_window_candidates", {
      p_opportunity_id: opportunityId,
      p_employee_ids: employeeIds,
    });
    if (error) throw error;
    return (data || []).map((row) => (typeof row === "string" ? row : row.sor_mention_window_candidates));
  },

  /**
   * #477: who this SOR has been shared with by Mention — `sor_mention_shares`,
   * full access only (empty below it).
   */
  async getMentionShares(opportunityId) {
    if (!opportunityId) return [];
    const { data, error } = await supabase.rpc("sor_mention_shares", { p_opportunity_id: opportunityId });
    if (error) throw error;
    return data || [];
  },

  async getLockedSummary(opportunityId) {
    if (!opportunityId) return null;
    const { data, error } = await supabase.rpc("sor_locked_summary", { p_opportunity_id: opportunityId });
    if (error) throw error;
    return data?.[0] || null;
  },

  /**
   * `getLockedSummary` for many SORs in one call (`sor_locked_summaries`, the
   * same rule), keyed by SOR. An SOR the person cannot see is simply absent.
   */
  async getLockedSummaries(opportunityIds) {
    if (!opportunityIds?.length) return {};
    const data = await fetchAllRows(() =>
      supabase.rpc("sor_locked_summaries", { p_opportunity_ids: opportunityIds }).order("opportunity_id"),
    );
    return Object.fromEntries(data.map((r) => [r.opportunity_id, r]));
  },

  /**
   * ADR 0021 / #297: the money-free SOR projection (`sor_participant_record`)
   * a Stage Participant's modal renders from. Null below participant access.
   */
  async getParticipantRecord(opportunityId) {
    if (!opportunityId) return null;
    const { data, error } = await supabase.rpc("sor_participant_record", { p_opportunity_id: opportunityId });
    if (error) throw error;
    return data?.[0] || null;
  },

  /**
   * ADR 0021 / #297: sales_opportunity_items with no unit_price column
   * reachable, for a Participant's Items tab.
   */
  async getParticipantItems(opportunityId) {
    if (!opportunityId) return [];
    const { data, error } = await supabase.rpc("sor_participant_items", { p_opportunity_id: opportunityId });
    if (error) throw error;
    return data || [];
  },

  /**
   * ADR 0021 / #297: the read-only "Your visits" list a locked viewer sees —
   * every Stage Visit `sor_visible_visit_ids` still returns them (their own
   * past window), joined to its Stage's name. `sor_stage_visits` reads by
   * SOR access level (#327), not per visit, so this filters client-side against the id set the function returns rather than
   * relying on RLS to narrow the table select.
   */
  async getMyVisits(opportunityId) {
    if (!opportunityId) return [];
    const { data: idRows, error: idErr } = await supabase.rpc("sor_visible_visit_ids", {
      p_opportunity_id: opportunityId,
    });
    if (idErr) throw idErr;
    const ids = (idRows || []).map((row) => (typeof row === "string" ? row : row.sor_visible_visit_ids));
    if (!ids.length) return [];
    const { data, error } = await supabase
      .from("sor_stage_visits")
      .select("id, entered_at, left_at, sequence, flow_stages(name)")
      .in("id", ids)
      .order("sequence", { ascending: true });
    if (error) throw error;
    return data || [];
  },

  /**
   * ADR 0021 / #297: what GlobalDetailManager fetches to open the SOR modal
   * by id alone — the one path a Stage Participant or locked viewer reaches,
   * via a task link or notification. The register and Board query
   * `sales_opportunities` directly, where RLS already excludes anyone below
   * full access, so only this single-record path needs to branch on access
   * level.
   */
  async getOpportunityForModal(opportunityId) {
    if (!opportunityId) return { accessLevel: "none", opportunity: null };
    let accessLevel;
    try {
      accessLevel = await opportunityService.getAccessLevel(opportunityId);
    } catch {
      // `sor_access_level` predates every caller of this function; a caller
      // that cannot reach it (offline, an older Postgres without the
      // function yet) should not lose the record it could always open
      // before — fall back to the pre-#297 full fetch rather than refuse.
      accessLevel = "full";
    }
    if (accessLevel === "full") {
      return { accessLevel, opportunity: await opportunityService.getOpportunityById(opportunityId) };
    }
    if (accessLevel === "participant") {
      return { accessLevel, opportunity: await opportunityService.getParticipantRecord(opportunityId) };
    }
    if (accessLevel === "locked") {
      return { accessLevel, opportunity: null, lockedSummary: await opportunityService.getLockedSummary(opportunityId) };
    }
    return { accessLevel: "none", opportunity: null };
  },

  /**
   * The current Stage Visit's window, shaped the way `visitOwnsTask` reads a
   * visit — the Now tab scopes its task rows with it (#299), by the same rule
   * the Journey uses. Null for a pipeline deal, which never opens one.
   */
  async getCurrentStageVisit(opportunityId) {
    const visit = await currentVisitFor(opportunityId);
    if (!visit) return null;
    return { id: visit.id, enteredAt: visit.entered_at, leftAt: visit.left_at };
  },

  /**
   * Issue #204 Part 3 — the SOR view's "Next reminder …" line: the current
   * Stage's cadence (from the SOR's own Flow Snapshot, never the live
   * `flow_stage_follow_ups` table), plus when the next reminder is due per
   * `nextFollowUpDue`, computed from the same timeline entries
   * `sor_due_follow_ups` reads server-side. Null when the Stage carries no
   * enabled cadence.
   */
  async getFollowUpStatus(opportunityId) {
    const opportunity = await opportunityService.getOpportunityById(opportunityId);
    if (!opportunity?.flow_snapshot_id) return null;

    const stageId = currentStageId(opportunity);
    const { data: snapshot, error } = await supabase
      .from("flow_snapshots")
      .select("snapshot_data")
      .eq("id", opportunity.flow_snapshot_id)
      .single();
    if (error) throw error;

    const cadence = (snapshot?.snapshot_data?.followUps || []).find((f) => f.id === stageId);
    if (!cadence || !cadence.enabled) return null;

    const [visit, logs] = await Promise.all([
      currentVisitFor(opportunityId),
      supabase
        .from("sales_opportunity_logs")
        .select("created_at, metadata")
        .eq("opportunity_id", opportunityId),
    ]);
    if (logs.error) throw logs.error;

    const forThisVisit = (event) =>
      (logs.data || [])
        .filter((l) => l.metadata?.event === event && l.metadata?.stageVisitId === visit?.id)
        .map((l) => l.created_at)
        .sort()
        .pop() || null;

    const nextDue = nextFollowUpDue({
      enteredAt: visit?.entered_at,
      lastLoggedAt: forThisVisit("FOLLOW_UP_LOGGED"),
      lastReminderAt: forThisVisit("FOLLOW_UP_REMINDER"),
      everyDays: cadence.everyDays,
      leftAt: visit?.left_at,
    });

    return { cadence, nextDue, stageVisitId: visit?.id ?? null };
  },

  /**
   * The id of the closed Stage Visit immediately before the SOR's current
   * one on the same Stage, or null on a first visit. Issue #203, story 26:
   * a custom Stage Field renders blank on a loop back, with the previous
   * visit's value shown only for reference — this is how the UI finds that
   * prior visit's id to read its `sor_stage_field_values` through
   * `stageFieldService.getValuesForVisit`.
   */
  async getPreviousStageVisitId(opportunityId, flowStageId) {
    if (!opportunityId || !flowStageId) return null;
    const { data, error } = await supabase
      .from("sor_stage_visits")
      .select("id")
      .eq("opportunity_id", opportunityId)
      .eq("flow_stage_id", flowStageId)
      .is("undone_at", null)
      .not("left_at", "is", null)
      .order("sequence", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data?.id ?? null;
  },

  /**
   * Issue #386 — the SOR's Stage Visits as the Revert action needs them
   * (see `canRevertStage`). Undone visits are included: "straight after a
   * Revert" is read off them.
   */
  async getVisitsForRevert(opportunityId) {
    if (!opportunityId) return [];
    const { data, error } = await supabase
      .from("sor_stage_visits")
      .select("id, sequence, left_at, undone_at, entered_by, opened_by_revert")
      .eq("opportunity_id", opportunityId)
      .order("sequence", { ascending: false });
    if (error) throw error;
    return data || [];
  },

  /**
   * Issue #386 — "Revert to last stage": takes the SOR back to the Stage its
   * latest move came from. All rules live in `sor_revert_stage` (ADR 0013);
   * this only names its refusals. `progressChoice` (issue #392) is "keep" or
   * "remove", needed only when Stage Work was done on the Stage being left.
   */
  /**
   * Issue #392 — whether Revert would open the Keep/Remove progress dialog:
   * Stage Work was done on the Stage being left, and the caller is not shut
   * out of it. Asked up front, the same way `getReturnStageIds` lets #390's
   * Return prompt decide before calling `move`.
   */
  async revertNeedsProgressChoice(opportunityId) {
    const { data, error } = await supabase.rpc("sor_revert_needs_progress_choice", {
      p_opportunity_id: opportunityId,
    });
    if (error) throw error;
    return Boolean(data);
  },

  /**
   * Mark as Lost (#810): the only way to lose a deal. The database checks the
   * reason list, the note for "Other", the permission and the flow's Lost Stage.
   * `lostStageId` is only needed when the flow has more than one Lost Stage.
   */
  async markLost(opportunityId, reasonCode, note = null, lostStageId = null, tryAgainOn = null) {
    const args = {
      p_opportunity_id: opportunityId,
      p_reason_code: reasonCode,
      p_note: note,
      p_lost_stage_id: lostStageId,
    };
    // #1985: with a day to try again, one database call does both or neither.
    const { data, error } = tryAgainOn
      ? await supabase.rpc("mark_opportunity_lost_try_again", { ...args, p_try_again_on: tryAgainOn })
      : await supabase.rpc("mark_opportunity_lost", args);
    if (error) throw new Error(error.message.replace(/^Mark as Lost: /, ""));
    return Array.isArray(data) ? data[0] : data;
  },

  /** #1985: the day to try a Lost SOR again (also "Remind me later"). */
  async setTryAgain(opportunityId, day) {
    const { error } = await supabase.rpc("sor_set_try_again", { p_opportunity_id: opportunityId, p_day: day });
    if (error) throw error;
  },

  /** #1985: stop asking; the SOR stays Lost. */
  async closeForGood(opportunityId) {
    const { error } = await supabase.rpc("sor_close_for_good", { p_opportunity_id: opportunityId });
    if (error) throw error;
  },

  /** #1985: why a Lost SOR was lost, its day and the work done; null when not Lost. */
  async getTryAgainCard(opportunityId) {
    const { data, error } = await supabase.rpc("sor_try_again_card", { p_opportunity_id: opportunityId });
    if (error) throw error;
    return data ?? null;
  },

  /** #1985: ids of the SORs to try again today, for the signed-in person. */
  async getTryAgainDue() {
    return fetchAllRows(() => supabase.rpc("sor_try_again_due"));
  },

  /**
   * Reopen (#813): the only way out of a Lost Stage or status. The database
   * checks the deal is Lost, the permission, and where it goes back to.
   */
  async reopen(opportunityId) {
    const { data, error } = await supabase.rpc("reopen_opportunity", {
      p_opportunity_id: opportunityId,
    });
    if (error) {
      const refused = new Error(error.message.replace(/^Reopen: /, ""));
      // The Deal Owner has left, or there is none: a new one is asked for (reopenWithOwner).
      refused.needsDealOwner = error.hint === "NEEDS_DEAL_OWNER";
      throw refused;
    }
    return Array.isArray(data) ? data[0] : data;
  },

  /** #1985: reopens a Lost SOR whose Deal Owner has left, naming the new one in the same step. */
  async reopenWithOwner(opportunityId, dealOwnerId) {
    const { data, error } = await supabase.rpc("sor_reopen_with_owner", {
      p_opportunity_id: opportunityId,
      p_deal_owner_id: dealOwnerId,
    });
    if (error) throw new Error(error.message.replace(/^Reopen: /, ""));
    return Array.isArray(data) ? data[0] : data;
  },

  async revertStage(opportunityId, progressChoice = null) {
    const { data, error } = await supabase.rpc("sor_revert_stage", {
      p_opportunity_id: opportunityId,
      p_progress_choice: progressChoice,
    });
    if (error) throw new Error(error.message.replace(/^Revert: /, ""));
    return Array.isArray(data) ? data[0] : data;
  },

  /**
   * Stage ids a move to which is a Return (issue #390): every Stage the SOR has
   * an earlier visit on that was neither undone nor had its progress removed
   * by a Revert (a removed visit holds nothing to resume).
   */
  async getReturnStageIds(opportunityId) {
    const { data, error } = await supabase
      .from("sor_stage_visits")
      .select("flow_stage_id, revert_choice")
      .eq("opportunity_id", opportunityId)
      .is("undone_at", null);
    if (error) throw error;
    return [
      ...new Set((data || []).filter((v) => v.revert_choice !== REVERT_CHOICE.REMOVE).map((v) => v.flow_stage_id)),
    ];
  },

  // ── Deal Owner visibility (ticket 6) ────────────────────────────────────────

  /**
   * What the deal's current Stage owes, right now — every one of its live
   * (non-archived, non-`deadline`) conditions alongside `evaluateCondition`'s
   * verdict, so a Deal Owner can see the whole list before trying to move
   * instead of being refused one item at a time. Deadline conditions never
   * block and have their own display surface (ticket 7), so they're left out.
   *
   * `opportunity` can be passed in when the caller already has it (the
   * details modal always does) to skip a redundant read.
   */
  async getStageChecklist(opportunityId, opportunity = null) {
    const target = opportunity || (await opportunityService.getOpportunityById(opportunityId));
    if (!target) return [];
    // A versionless Legacy Pipeline deal is gated by its stage code (#414), as
    // the move itself is, not by whatever its live flow Stage carries.
    const judgedByCode = isJudgedByStageCode(target);
    const stageCode = judgedByCode ? target.status : target.flow_stage_id;

    let conditions = [];
    if (judgedByCode && !target.flow_snapshot_id) {
      // No conditions are kept against a stage code (stage_conditions.stage_id is a
      // Flow Stage uuid), so there is nothing to read. Asking with the code made
      // PostgREST answer 400 on every Legacy SOR opened (prod, 2026-11-10).
    } else if (target.flow_snapshot_id) {
      const { data: snapshot } = await supabase
        .from("flow_snapshots")
        .select("snapshot_data")
        .eq("id", target.flow_snapshot_id)
        .single();
      
      conditions = conditionsForSnapshotStage(snapshot?.snapshot_data?.conditions || [], stageCode)
        .filter((r) => r.kind !== CONDITION_KINDS.DEADLINE);
    } else {
      const { data: liveConditions } = await supabase
        .from("stage_conditions")
        .select("*")
        .eq("stage_id", stageCode)
        .is("archived_at", null)
        .neq("kind", CONDITION_KINDS.DEADLINE);
      
      conditions = liveConditions || [];
    }

    const currentVisit = await currentVisitFor(opportunityId);
    const { attachments, members, statusRowsByCondition } = await gateEvidenceFor(
      opportunityId,
      conditions,
      { stageVisitId: currentVisit?.id },
    );

    conditions.sort((a, b) => a.sort_order - b.sort_order);

    const hasInclusions = await resolveHasInclusions(conditions, target.id);
    const hasPurchasing = await resolveHasPurchasing(conditions, target.id);
    const purchaseRequestItems = await resolvePurchaseRequestItems(conditions, target.id);
    const costingInputs = await resolveCostingInputs(conditions, target.id);
    const orderInputs = await resolveOrderInputs(conditions, target.id);

    return conditions
      .map((condition) => ({
        condition,
        ...evaluateCondition(condition, {
          opportunity: target,
          attachments,
          members,
          statusRow: statusRowsByCondition[condition.id] ?? null,
          hasInclusions,
          hasPurchasing,
          purchaseRequestItems,
          costingInputs,
          orderInputs,
        }),
        // #1601: the files that met an Attachment condition, so Now can open them.
        files: conditionFilesFor(condition, attachments),
      }))
      // Issue #203: a removed kind (field, project_evaluation) always reads
      // not_applicable — leave it off the checklist entirely rather than
      // show a row nothing can ever satisfy.
      .filter((row) => row.status !== CONDITION_STATUS.NOT_APPLICABLE);
  },

  /**
   * A Sales Director's register-level read (story 25): every one of the
   * given deals that is blocked on its own current Stage, and what it's
   * missing. One bulk read instead of one checklist call per row — `opportunities`
   * is whatever the register already has loaded, not re-fetched here.
   *
   * Returns `{ [opportunityId]: condition[] }`, present only for a deal
   * that actually has something outstanding.
   */
  async getBlockedDeals(opportunities = []) {
    if (opportunities.length === 0) return {};

    // Stage Conditions only ever exist on a Sales Flow Stage (stage_conditions.
    // stage_id is a uuid FK into flow_stages, never a legacy pipeline code) —
    // a legacy deal running the global pipeline, no Sale Type, has no Stage
    // Conditions to be blocked by, full stop. Querying stage_conditions with
    // legacy stage codes like "LEAD" instead of a uuid used to throw outright
    // (22P02, invalid uuid syntax) the moment any legacy deal was in view.
    const flowBuilt = opportunities.filter((o) => o.flow_snapshot_id);

    const snapshotIds = [...new Set(flowBuilt.map((o) => o.flow_snapshot_id))];
    let snapshotConditions = [];
    let snapshotsById = {};
    if (snapshotIds.length > 0) {
      const { data: snapshots } = await supabase
        .from("flow_snapshots")
        .select("id, snapshot_data")
        .in("id", snapshotIds);

      for (const snap of snapshots || []) {
        snapshotsById[snap.id] = snap;
        const conds = (snap.snapshot_data?.conditions || []).filter(
          (c) => c.is_required && c.kind !== CONDITION_KINDS.DEADLINE,
        );
        snapshotConditions.push(...conds);
      }
    }

    // Deduplicate conditions by id, since multiple deals on the same snapshot
    // might have added the same condition objects to the list.
    const uniqueConditions = Array.from(new Map(snapshotConditions.map((c) => [c.id, c])).values());

    if (uniqueConditions.length === 0) return {};

    const opportunityIds = opportunities.map((o) => o.id);
    const conditionIds = uniqueConditions.map((r) => r.id);

    // The register can hold hundreds of moving SORs: their ids go a chunk at a
    // time (one address would pass its length limit) and each chunk is paged.
    // The condition ids are matched here, so they don't lengthen the address.
    const wantedConditions = new Set(conditionIds);
    const [statusRows, logs, memberRows, groups] = await Promise.all([
      fetchAllRowsIn(opportunityIds, (chunk) =>
        supabase.from("sor_condition_status").select("*").in("opportunity_id", chunk).order("id"),
      ).then((rows) => rows.filter((row) => wantedConditions.has(row.condition_id))),
      // Only notes that carry a file: `attachmentsFromLog` reads nothing else.
      logsForSors(opportunityIds, (query) => query.not("metadata->attachments", "is", null)),
      fetchAllRowsIn(opportunityIds, (chunk) =>
        supabase
          .from("sales_opportunity_members")
          .select(
            "opportunity_id, employee_id, added_at, employee:employees!sales_opportunity_members_employee_id_fkey(department, sub_department)",
          )
          .in("opportunity_id", chunk)
          .order("id"),
      ),
      employeeGroupService.list(),
    ]);

    const attachmentsByOpportunity = {};
    for (const log of logs || []) {
      const attachments = attachmentsFromLog(log);
      if (attachments.length === 0) continue;
      (attachmentsByOpportunity[log.opportunity_id] ??= []).push(...attachments);
    }

    const groupsByEmployee = groupIdsByEmployee(groups);
    const membersByOpportunity = groupBy(memberRows, "opportunity_id");
    for (const opportunityId of Object.keys(membersByOpportunity)) {
      membersByOpportunity[opportunityId] = membersForGate(membersByOpportunity[opportunityId], groupsByEmployee);
    }

    const statusByOpportunity = {};
    for (const row of statusRows || []) {
      (statusByOpportunity[row.opportunity_id] ??= {})[row.condition_id] = row;
    }

    const blocked = {};
    const withConditions = [];
    for (const opportunity of opportunities) {
      let stageConditions = [];
      if (opportunity.flow_snapshot_id) {
        const snap = snapshotsById[opportunity.flow_snapshot_id];
        stageConditions = conditionsForSnapshotStage(
          snap?.snapshot_data?.conditions || [],
          currentStageId(opportunity),
        ).filter((c) => c.is_required && c.kind !== CONDITION_KINDS.DEADLINE);
      }
      // A legacy deal (no flow_snapshot_id) has no Stage Conditions —
      // stageConditions stays [] and it's skipped below.

      if (stageConditions.length === 0) continue;
      withConditions.push({ opportunity, stageConditions });
    }

    const evaluated = await mapWithConcurrency(withConditions, 6, async ({ opportunity, stageConditions }) => {
      const [hasInclusions, hasPurchasing, purchaseRequestItems, costingInputs, orderInputs] = await Promise.all([
        resolveHasInclusions(stageConditions, opportunity.id),
        resolveHasPurchasing(stageConditions, opportunity.id),
        resolvePurchaseRequestItems(stageConditions, opportunity.id),
        resolveCostingInputs(stageConditions, opportunity.id),
        resolveOrderInputs(stageConditions, opportunity.id),
      ]);

      const missing = stageConditions.filter(
        (condition) =>
          evaluateCondition(condition, {
            opportunity,
            attachments: attachmentsByOpportunity[opportunity.id] || [],
            members: membersByOpportunity[opportunity.id] || [],
            statusRow: (statusByOpportunity[opportunity.id] || {})[condition.id] ?? null,
            hasInclusions,
            hasPurchasing,
            purchaseRequestItems,
            costingInputs,
            orderInputs,
          }).status === CONDITION_STATUS.UNSATISFIED,
      );
      return [opportunity.id, missing];
    });
    for (const [id, missing] of evaluated) if (missing.length > 0) blocked[id] = missing;

    return blocked;
  },

  // ── Deadline kind — countdown + notifications (ticket 7) ────────────────────

  /**
   * The board card countdown, and the register's "past a deadline" read
   * (story 26): the most urgent active `deadline` condition on each
   * opportunity's own current Stage, evaluated against "now". Absent for an
   * opportunity whose Stage carries no live `deadline` condition.
   */
  async getDeadlineStatuses(opportunities = []) {
    const evaluations = await sharedDeadlineEvaluations(opportunities);
    const result = {};
    for (const [opportunityId, items] of Object.entries(evaluations)) {
      // Most urgent first — a card/badge shows one clock, not a list, so a
      // Stage that (unusually) carries two deadlines leads with whichever is
      // closer to breaching.
      result[opportunityId] = [...items].sort((a, b) => a.daysRemaining - b.daysRemaining)[0];
    }
    return result;
  },

  /**
   * D42 — fires the approach/breach notification (story 17) through the
   * existing notification service. Never a gate (D42, story 18): this only
   * ever narrates and notifies, it cannot block a move.
   *
   * There's no server-side cron in this app to trigger this on a schedule,
   * so it's called client-side, opportunistically, wherever open deals are
   * already loaded (the Opportunities register on page load). That's safe to
   * do repeatedly because it's idempotent per milestone: a
   * `STAGE_DEADLINE_APPROACHING`/`STAGE_DEADLINE_BREACHED` note on the
   * opportunity's own timeline both tells the story (D42's "through the
   * existing notification service" pairs naturally with this app's
   * everything-narrates-to-the-timeline convention) and doubles as the dedup
   * marker, so calling this on every page load never re-notifies the same
   * milestone twice.
   */
  async checkDeadlineNotifications(opportunities = []) {
    const evaluations = await sharedDeadlineEvaluations(opportunities);
    if (Object.keys(evaluations).length === 0) return [];

    const opportunityById = new Map(opportunities.map((o) => [o.id, o]));
    const notified = [];

    for (const [opportunityId, items] of Object.entries(evaluations)) {
      const opportunity = opportunityById.get(opportunityId);
      if (!opportunity?.deal_owner_id) continue; // nobody to tell

      for (const { condition, daysRemaining, isBreached, isApproaching, enteredAt, stageName } of items) {
        const milestone = isBreached ? "BREACHED" : isApproaching ? "APPROACHING" : null;
        if (!milestone) continue;

        // Once per visit to the Stage (SA8): a deal that leaves and comes back
        // starts a new deadline, so only a notice written since it last
        // entered counts.
        const event = `STAGE_DEADLINE_${milestone}`;
        let existingQuery = supabase
          .from("sales_opportunity_logs")
          .select("id")
          .eq("opportunity_id", opportunityId)
          .eq("metadata->>event", event)
          .eq("metadata->>conditionId", condition.id);
        if (enteredAt) existingQuery = existingQuery.gte("created_at", enteredAt);
        const { data: existing, error: existingError } = await existingQuery.limit(1);
        if (existingError) throw existingError;
        if (existing && existing.length > 0) continue;

        const stageLabel = stageName || STAGE_LABELS[opportunity.status] || opportunity.status;
        const { title, describe } = DEADLINE_MILESTONES[milestone];
        const content = describe(condition.label, stageLabel, daysRemaining);

        // No actorId — nobody did anything to cause this, time simply
        // passed, so there's no human to attribute it to (addSystemNote
        // defaults author_id to null for exactly this case).
        await opportunityService.addSystemNote(opportunityId, content, {
          event,
          conditionId: condition.id,
          label: condition.label,
          daysRemaining,
        });

        await notificationService.createNotification({
          recipient_id: opportunity.deal_owner_id,
          type: `OPPORTUNITY_DEADLINE_${milestone}`,
          title,
          message: content,
          reference_id: opportunityId,
        });

        notified.push({ opportunityId, conditionId: condition.id, milestone });
      }
    }

    return notified;
  },

  async getAutomationTasks(opportunityId) {
    const [tasksRes, committeeTasksRes] = await Promise.all([
      supabase.from("tasks").select(SOR_TASK_COLUMNS).eq("opportunity_id", opportunityId),
      supabase.from("committee_tasks").select(SOR_GROUP_TASK_COLUMNS).eq("opportunity_id", opportunityId),
    ]);

    if (tasksRes.error) throw tasksRes.error;
    if (committeeTasksRes.error) throw committeeTasksRes.error;

    return {
      individualTasks: tasksRes.data || [],
      groupTasks: committeeTasksRes.data || [],
    };
  },

  /**
   * The Journey tab's whole read (#300, stories 10-13): every Stage Visit
   * this SOR has made, latest first, each carrying what stood on it — the
   * Stage's name and bracket, who moved the SOR in and out, that visit's own
   * condition evidence, the tasks raised while it was open, and the items
   * requested on it.
   *
   * Everything per-visit is scoped to the visit, not to the SOR, because
   * that scoping is the tab's entire point: a Stage the SOR looped through
   * twice gets two rows, and a tickbox certified on the first does not make
   * the second read as done (issue #203, story 28). Evidence therefore goes
   * through the same `gateEvidenceFor`/`evaluateCondition` pair the live
   * checklist uses, once per visit, rather than a second opinion about what
   * "satisfied" means.
   */
  async getJourney(opportunityId) {
    if (!opportunityId) return [];

    const [{ data: opportunity, error: opportunityError }, { data: visitRows, error: visitsError }] =
      await Promise.all([
        // Only the Snapshot pointer is wanted, and only as a fallback for a
        // visit that carries none — `getOpportunityById` would drag five
        // employee joins along for one column.
        supabase.from("sales_opportunities").select("id, flow_snapshot_id, sales_reference, project_title, client_name").eq("id", opportunityId).maybeSingle(),
        supabase
          .from("sor_stage_visits")
          .select(`
            *,
            enteredBy:employees!sor_stage_visits_entered_by_fkey(id, name, avatar_path),
            leftBy:employees!sor_stage_visits_left_by_fkey(id, name, avatar_path),
            resumedBy:employees!sor_stage_visits_resumed_by_fkey(id, name, avatar_path)
          `)
          .eq("opportunity_id", opportunityId)
          .is("undone_at", null)
          .order("sequence", { ascending: false }),
      ]);
    if (opportunityError) throw opportunityError;
    if (visitsError) throw visitsError;

    const visits = visitRows || [];
    if (visits.length === 0) return [];

    // #296: sor_stage_visits reads every visit for anyone who can open the
    // SOR (#327 narrowed it from any signed-in employee), so a Restricted Stage's visit
    // row still comes back above — that's what lets the Journey render its
    // one line. What must NOT come back is its contents, and this is how
    // the tab tells which visits those are: anything sor_visible_visit_ids
    // leaves out is restricted for the caller, even though the row itself
    // was readable. Only asked once a visit exists — a deal with none has
    // nothing that could be restricted, and nothing to scope the RPC by.
    const { data: visibleVisitRows, error: visibleVisitsError } = await supabase.rpc("sor_visible_visit_ids", {
      p_opportunity_id: opportunityId,
    });
    if (visibleVisitsError) throw visibleVisitsError;

    const visibleVisitIds = new Set(
      (visibleVisitRows || []).map((row) => (typeof row === "string" ? row : row.sor_visible_visit_ids)),
    );

    const snapshotIdFor = (visit) => visit.flow_snapshot_id || opportunity?.flow_snapshot_id || null;
    const snapshotIds = [...new Set(visits.map(snapshotIdFor).filter(Boolean))];
    const stageIds = [...new Set(visits.map((v) => v.flow_stage_id).filter(Boolean))];

    const visitIds = visits.map((v) => v.id);

    const [snapshotsRes, stagesRes, tasksRes, groupTasksRes, stageFieldValuesRes, opportunityLogsRes, actionRunsRes] =
      await Promise.all([
        snapshotIds.length > 0
          ? supabase.from("flow_snapshots").select("id, snapshot_data").in("id", snapshotIds)
          : Promise.resolve({ data: [] }),
        stageIds.length > 0
          ? supabase.from("flow_stages").select("id, name, bracket_label").in("id", stageIds)
          : Promise.resolve({ data: [] }),
        supabase.from("tasks").select(SOR_TASK_COLUMNS).eq("opportunity_id", opportunityId),
        supabase.from("committee_tasks").select(SOR_GROUP_TASK_COLUMNS).eq("opportunity_id", opportunityId),
        // #397: a visit's custom Stage Field values — fetched for the whole
        // SOR, same as tasks/groupTasks above, and filtered per visit below.
        // RLS on `sor_stage_field_values` is what actually keeps a Restricted
        // Stage's values out for anyone shut out of it; `isRestricted` is
        // only what tells this shaper not to bother looking.
        supabase.from("sor_stage_field_values").select("field_id, value, stage_visit_id").in("stage_visit_id", visitIds),
        // #397: Logged Follow-ups and reminder counts read the same timeline
        // `gateEvidenceFor` already reads per-condition, but scoped once here
        // for the whole SOR since every visit needs it, not just ones with
        // conditions.
        supabase.from("sales_opportunity_logs").select("author_id, created_at, content, metadata").eq("opportunity_id", opportunityId),
        // #398: every Stage Action run for this SOR, scoped per visit below by
        // `stage_visit_id` — the fire-once ledger from #204, so a visit's
        // "what did each action do" is provable from its own runs, not a
        // rebuild from task timestamps.
        supabase
          .from("sor_action_runs")
          .select(
            "id, stage_id, action_id, stage_visit_id, outcome, decided_by, decided_at, held_at, task_id, group_task_id, closed_off_at, closed_off_reason",
          )
          .eq("opportunity_id", opportunityId),
      ]);
    if (snapshotsRes.error) throw snapshotsRes.error;
    if (stagesRes.error) throw stagesRes.error;
    if (tasksRes.error) throw tasksRes.error;
    if (groupTasksRes.error) throw groupTasksRes.error;
    if (stageFieldValuesRes.error) throw stageFieldValuesRes.error;
    if (opportunityLogsRes.error) throw opportunityLogsRes.error;
    if (actionRunsRes.error) throw actionRunsRes.error;

    const snapshotsById = Object.fromEntries((snapshotsRes.data || []).map((s) => [s.id, s]));
    const liveStagesById = Object.fromEntries((stagesRes.data || []).map((s) => [s.id, s]));

    const fieldValuesByVisit = {};
    for (const row of stageFieldValuesRes.data || []) {
      (fieldValuesByVisit[row.stage_visit_id] ??= {})[row.field_id] = row.value;
    }
    const opportunityLogs = opportunityLogsRes.data || [];

    // The SOR's own Snapshot names the Stage, never the live row (issue #83):
    // a Stage renamed or moved to another bracket since must not rewrite what
    // a closed visit was. The live row is the fallback for a visit backfilled
    // from before Snapshots, which points at no snapshot of its own.
    const stageFor = (visit) => {
      const frozen = snapshotRows(snapshotsById[snapshotIdFor(visit)]?.snapshot_data?.stages).find(
        (s) => s.id === visit.flow_stage_id,
      );
      const stage = frozen || liveStagesById[visit.flow_stage_id] || null;
      return {
        id: visit.flow_stage_id,
        name: stage?.name || "Unknown stage",
        bracket: stage?.bracket_label || null,
      };
    };

    const tasks = tasksRes.data || [];
    const groupTasks = groupTasksRes.data || [];
    const actionRuns = actionRunsRes.data || [];
    const tasksById = Object.fromEntries(tasks.map((t) => [t.id, t]));
    const groupTasksById = Object.fromEntries(groupTasks.map((t) => [t.id, t]));

    // #400: a Start fresh closes off the EARLIER visit to this Stage, but the
    // acting employee is stamped on the NEW visit's `entered_by` (whoever made
    // the Return), never on the old visit or its action runs — mirroring
    // `sor_start_fresh_stage_work`'s own lookup of "the latest visit to this
    // Stage before the one that started fresh". A Revert's Remove progress
    // needs no such lookup: it closes off the visit it leaves, whose own
    // `left_by`/`left_at` already name who and when.
    const startFreshClosureByVisitId = {};
    const startFreshAtByVisitId = {};
    for (const v of visits) {
      if (v.return_choice !== "start_fresh") continue;
      const prior = visits
        .filter((o) => o.flow_stage_id === v.flow_stage_id && o.sequence < v.sequence)
        .sort((a, b) => b.sequence - a.sequence)[0];
      if (prior) {
        startFreshClosureByVisitId[prior.id] = v.enteredBy || null;
        // A Start fresh later reverted with Remove progress reopens the
        // earlier work, so only an unreverted one closes it off.
        if (!v.revert_choice) startFreshAtByVisitId[prior.id] = v.entered_at;
      }
    }
    const rawVisitById = Object.fromEntries(visits.map((v) => [v.id, v]));

    // #310: the SOR's Purchase Request, as far as the caller may read it. A
    // failed read leaves the Journey without the group, not without the Journey.
    let requestedItems = [];
    try {
      const { data: overviewRows, error: overviewError } = await supabase.rpc("sor_purchase_request_overview", {
        p_opportunity_id: opportunityId,
      });
      if (overviewError) throw overviewError;
      requestedItems = shapeSorOverview((overviewRows || [])[0])?.items || [];
    } catch {
      requestedItems = [];
    }

    const shaped = visits.map((visit) => {
      const visitWindow = { id: visit.id, enteredAt: visit.entered_at, leftAt: visit.left_at };
      const isRestricted = !visibleVisitIds.has(visit.id);
      return {
        ...visitWindow,
        sequence: visit.sequence,
        stage: stageFor(visit),
        flowSnapshotId: snapshotIdFor(visit),
        enteredBy: visit.enteredBy || null,
        leftBy: visit.leftBy || null,
        // ADR 0027: a Resume moves the visit's work to the new visit and leaves this one line.
        resumedAt: visit.resumed_at || null,
        resumedBy: visit.resumedBy || null,
        // #392: a visit left by a Keep/Remove Revert stands, saying which.
        revertChoice: visit.revert_choice || null,
        // #296: a restricted visit's contents never populate these — RLS on
        // tasks/committee_tasks/sor_condition_status already excludes them —
        // but `isRestricted` is what tells the tab to render one line
        // instead of an (accidentally empty-looking) full row.
        isRestricted,
        tasks: isRestricted ? [] : tasks.filter((task) => visitOwnsTask(task, visitWindow)),
        groupTasks: isRestricted ? [] : groupTasks.filter((task) => visitOwnsTask(task, visitWindow)),
        // #310: the Requested Items raised during this visit (none on a
        // restricted one). Items carry no visit id, so it is the visit window.
        requestedItems: isRestricted ? [] : itemsForVisit(requestedItems, visitWindow),
        // #397: labelled from the visit's own Flow Snapshot, never the live
        // flow_stage_fields — same "frozen with everything else" rule the
        // Stage itself is named from (see `stageFor`, above).
        stageFields: isRestricted
          ? { filled: [], notFilled: [] }
          : stageFieldRows(
              snapshotRows(snapshotsById[snapshotIdFor(visit)]?.snapshot_data?.stageFields).filter(
                (f) => f.stage_id === visit.flow_stage_id,
              ),
              fieldValuesByVisit[visit.id] || {},
            ),
        followUps: isRestricted ? [] : stageFollowUpLogs(opportunityLogs, visit.id),
        followUpReminderCount: isRestricted ? 0 : stageFollowUpReminderCount(opportunityLogs, visit.id),
        // #398: what each Stage Action run did on this visit, in the Stage's
        // own flow order — scoped to runs stamped with THIS visit's id, since
        // #204's fire-once ledger means a looped-back visit's already-decided
        // actions belong to the visit that first fired them, not this one.
        actionRuns: isRestricted
          ? []
          : stageActionRuns(
              actionsForSnapshotStage(snapshotsById[snapshotIdFor(visit)]?.snapshot_data?.actions || [], visit.flow_stage_id),
              actionRuns.filter((r) => r.stage_visit_id === visit.id),
              {
                tasksById,
                groupTasksById,
                // An undecided run has no task yet, so its name is the action's raw
                // title — fill its {{tokens}} the way the created task's title was.
                labelFor: (action) =>
                  renderTemplate(stageActionName(action), {
                    salesReference: opportunity?.sales_reference,
                    projectTitle: opportunity?.project_title,
                    company: opportunity?.client_name,
                    stageName: stageFor(visit).name,
                  }),
                closedOffActors: {
                  startFresh: startFreshClosureByVisitId[visit.id] || null,
                  reverted: visit.leftBy || null,
                },
              },
            ),
      };
    });

    // #400: derived from the very actionRuns just shaped, so a visit's
    // closed-off marker can never disagree with what its runs say.
    // A Stage with no actions has no runs to stamp, so its closure is read
    // off the visits themselves: a later Start fresh to the same Stage, or
    // this visit's own Remove progress. A reverted Start fresh undoes its
    // visit, which drops out of `visits` and takes the marker with it.
    for (const visit of shaped) {
      if (visit.isRestricted) {
        visit.closedOff = null;
        continue;
      }
      const raw = rawVisitById[visit.id];
      visit.closedOff =
        visitClosedOff(visit.actionRuns) ??
        (startFreshAtByVisitId[visit.id]
          ? { reason: "start_fresh", at: startFreshAtByVisitId[visit.id], by: startFreshClosureByVisitId[visit.id] }
          : raw?.revert_choice === "remove"
            ? { reason: "reverted", at: raw.left_at, by: raw.leftBy || null }
            : null);
    }

    const [memberRows, groups] = await Promise.all([
      opportunityService.getMembers(opportunityId),
      employeeGroupService.list(),
    ]);
    const preloaded = { logs: opportunityLogs, memberRows, groups };

    const withConditions = await Promise.all(
      shaped.map(async (visit) => {
        if (visit.isRestricted) return { ...visit, conditions: [] };
        const conditions = conditionsForSnapshotStage(
          snapshotsById[visit.flowSnapshotId]?.snapshot_data?.conditions || [],
          visit.stage.id,
        )
          // Same exclusion as `getStageChecklist`: a Deadline is tracked
          // through its own milestone events, never as a checklist row, so
          // it is not a visit's condition list either.
          .filter((c) => c.kind !== CONDITION_KINDS.DEADLINE)
          .sort((a, b) => a.sort_order - b.sort_order);
        if (conditions.length === 0) {
          const { attachments } = await gateEvidenceFor(opportunityId, [], { stageVisitId: visit.id, asOf: visit.leftAt, preloaded });
          return { ...visit, conditions: [], attachments: attachments || [] };
        }

        const [{ attachments, members, statusRowsByCondition }, hasInclusions, hasPurchasing, purchaseRequestItems, costingInputs, orderInputs] = await Promise.all([
          gateEvidenceFor(opportunityId, conditions, { stageVisitId: visit.id, asOf: visit.leftAt, preloaded }),
          resolveHasInclusions(conditions, opportunityId, { asOf: visit.leftAt }),
          resolveHasPurchasing(conditions, opportunityId, { asOf: visit.leftAt }),
          resolvePurchaseRequestItems(conditions, opportunityId),
          resolveCostingInputs(conditions, opportunityId),
          resolveOrderInputs(conditions, opportunityId),
        ]);

        return {
          ...visit,
          attachments: attachments || [],
          conditions: conditions
            .map((condition) => {
              const evaluation = evaluateCondition(condition, {
                opportunity,
                attachments,
                members,
                statusRow: statusRowsByCondition[condition.id] ?? null,
                hasInclusions,
                hasPurchasing,
                purchaseRequestItems,
                purchaseRequestAsOf: visit.leftAt,
                costingInputs,
                orderInputs,
              });

              const matchedFiles = conditionFilesFor(condition, attachments);

              return {
                condition,
                ...evaluation,
                files: matchedFiles,
                // ADR 0027 / issue #412 — evidence a Resume carried here keeps
                // its mark. Reads matchedFiles, not the visit's whole
                // attachments list: a Stage with more than one Attachment
                // condition must mark only the one whose own file carried,
                // not every Attachment condition on the Stage.
                carried:
                  Boolean(statusRowsByCondition[condition.id]?.carried_from_visit_id) ||
                  matchedFiles.some((a) => a.carriedFromVisitId),
              };
            })
            // Same rule as `getStageChecklist`: a removed kind can never be
            // satisfied, so it is not a row anyone can act on or read.
            .filter((row) => row.status !== CONDITION_STATUS.NOT_APPLICABLE),
        };
      }),
    );

    // Evidence names its actor by id; the tab shows a face beside "met by"
    // and beside a Logged Follow-up, so every actor id across both is
    // resolved once here rather than a lookup per rendered row.
    const satisfierIds = [
      ...new Set([
        ...withConditions.flatMap((v) => (v.conditions || []).map((c) => c.satisfiedBy)),
        ...withConditions.flatMap((v) => (v.attachments || []).map((a) => a.uploadedBy)),
        ...withConditions.flatMap((v) => (v.conditions || []).flatMap((c) => (c.files || []).map((f) => f.uploadedBy))),
        ...withConditions.flatMap((v) => (v.followUps || []).map((f) => f.loggedBy)),
        ...withConditions.flatMap((v) => (v.actionRuns || []).map((r) => r.decidedBy)),
      ].filter(Boolean)),
    ];
    let peopleById = {};
    if (satisfierIds.length > 0) {
      const { data: people, error } = await supabase
        .from("employees")
        .select("id, name, avatar_path")
        .in("id", satisfierIds);
      if (error) throw error;
      peopleById = Object.fromEntries((people || []).map((p) => [p.id, p]));
    }

    return withConditions.map((visit) => ({
      ...visit,
      attachments: (visit.attachments || []).map((a) => ({
        ...a,
        uploader: a.uploadedBy ? (peopleById[a.uploadedBy] ?? null) : null,
      })),
      conditions: (visit.conditions || []).map((row) => ({
        ...row,
        satisfiedBy: row.satisfiedBy ? (peopleById[row.satisfiedBy] ?? null) : null,
        files: (row.files || []).map((f) => ({
          ...f,
          uploader: f.uploadedBy ? (peopleById[f.uploadedBy] ?? null) : null,
        })),
      })),
      followUps: visit.followUps.map((row) => ({
        ...row,
        loggedBy: row.loggedBy ? (peopleById[row.loggedBy] ?? null) : null,
      })),
      actionRuns: visit.actionRuns.map((row) => ({
        ...row,
        decidedBy: row.decidedBy ? (peopleById[row.decidedBy] ?? null) : null,
      })),
    }));
  },
};
