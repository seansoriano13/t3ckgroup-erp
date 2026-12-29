import { supabase } from "../../lib/supabase";
import { HIDDEN_TASK_STATUS_FILTER, TASK_STATUS } from "../../constants/status";
import { countChecklist } from "../../utils/checklist";
import { fetchAllRowsIn } from "../../lib/fetchAllRows";
import { quoteFilterValue } from "../../lib/activityLogSearch";
import { ACCESS_COLUMN, isSuperAdminRow } from "../../utils/personAccess";

/**
 * Backward-compatible field resolution for the checklist/description split.
 *
 * Pre-migration: checklist data lives as JSON in `task_description`.
 * Post-migration: checklist data lives in the dedicated `checklist` column.
 *
 * These helpers ensure the UI works correctly at every stage.
 */
function isJsonString(str) {
  if (typeof str !== "string") return false;
  const trimmed = str.trim();
  return (
    (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  );
}

function resolveChecklist(taskDescription, checklistColumn) {
  // Prefer the dedicated column
  if (checklistColumn) return checklistColumn;
  // Fall back: legacy JSON stored in task_description
  if (taskDescription && isJsonString(taskDescription)) {
    try {
      const parsed = JSON.parse(taskDescription.trim());
      // Array format: [{text, checked}, ...]
      if (Array.isArray(parsed)) return parsed;
      // Object format: {title, items: [...]}
      if (parsed && Array.isArray(parsed.items)) return parsed;
    } catch { /* not valid JSON */ }
  }
  return null;
}

/** `{ total, checked }` for a checklist that has items, `null` for one that has none. */
function checklistCounts(checklist) {
  const counts = countChecklist(checklist);
  return counts.total > 0 ? counts : null;
}

function resolveDescription(taskDescription, checklistColumn) {
  // If the checklist column is populated, task_description is clean text
  if (checklistColumn) return taskDescription || "";
  // Pre-migration: if task_description is JSON, it's checklist data — not a description
  if (taskDescription && isJsonString(taskDescription)) return "";
  return taskDescription || "";
}

const extractSubmittedByName = (activityLogs = [], fallbackName = null) => {
  if (!Array.isArray(activityLogs) || activityLogs.length === 0) return fallbackName;

  const createdLog = activityLogs.find((log) => {
    if (!log) return false;
    const event = log?.metadata?.event;
    const content = log?.content || "";
    return event === "TASK_CREATED" || content.startsWith("Task submitted by ");
  });

  if (!createdLog) return fallbackName;

  if (createdLog?.metadata?.submittedByName) {
    return createdLog.metadata.submittedByName;
  }

  const content = createdLog?.content || "";
  const match = content.match(/^Task submitted by (.+?)\.(?:\s+Reported to:.*)?$/);
  return match?.[1] || fallbackName;
};

/** Narrows a tasks query to a created_at window and/or a row range. */
function applyWindow(query, { from, to, createdFrom, createdTo, before }) {
  if (createdFrom) query = query.gte("created_at", createdFrom);
  if (createdTo) query = query.lte("created_at", createdTo);
  // "Load older" starts after the oldest task already shown, in the list's own
  // order (newest first, then id). A row offset moved when someone logged a
  // task in between: one task showed twice and the oldest one never loaded.
  if (before?.at && before?.id) {
    const at = quoteFilterValue(before.at);
    query = query.or(`created_at.lt.${at},and(created_at.eq.${at},id.gt.${before.id})`);
  }
  if (Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to >= from) {
    query = query.range(from, to);
  }
  return query;
}

// The database caps one response at 1000 rows, so an unpaged read silently
// drops the oldest tasks once there are more than that.
const PAGE_SIZE = 1000;

/**
 * Every row a tasks query matches. A caller that asks for a row range gets just
 * that. Otherwise the first page also reports the total, and the remaining pages
 * load side by side so the wait stays about one request long.
 */
async function fetchRows(buildQuery, window) {
  const narrowed = () =>
    applyWindow(buildQuery().order("id", { ascending: true }), window);
  if (Number.isInteger(window.from) && Number.isInteger(window.to)) {
    const { data, error } = await narrowed();
    if (error) throw error;
    return data;
  }
  const { data: first, error, count } = await applyWindow(
    buildQuery({ count: "exact" }).order("id", { ascending: true }),
    { ...window, from: 0, to: PAGE_SIZE - 1 },
  );
  if (error) throw error;
  if (!count || count <= PAGE_SIZE) return first;
  const pageCount = Math.ceil(count / PAGE_SIZE);
  const rest = await Promise.all(
    Array.from({ length: pageCount - 1 }, async (_, i) => {
      const start = (i + 1) * PAGE_SIZE;
      const { data, error: pageError } = await applyWindow(
        buildQuery().order("id", { ascending: true }),
        { ...window, from: start, to: start + PAGE_SIZE - 1 },
      );
      if (pageError) throw pageError;
      return data;
    }),
  );
  return first.concat(...rest);
}

const TASK_LIST_SELECT = `
        *,
        creator:employees!tasks_logged_by_fk(name, department, sub_department, email, ${ACCESS_COLUMN}, avatar_path),
        editor:employees!tasks_edited_by_fk(name, avatar_path),
        evaluator:employees!tasks_evaluated_by_fkey(name, avatar_path),
        reportedToHead:employees!tasks_reported_to_fkey(name, avatar_path, is_head, ${ACCESS_COLUMN}, is_deleted),
        opportunity:sales_opportunities(client_name, sales_reference),
        categories(description)
`;

// The same columns, with the task owner joined as a filter: a department or
// sub-department filter on `creator` keeps only tasks whose owner matches.
const TASK_LIST_SELECT_BY_TEAM = TASK_LIST_SELECT.replace(
  "creator:employees!tasks_logged_by_fk(",
  "creator:employees!tasks_logged_by_fk!inner(",
);

/** Can the head a task names still grade it? Unknown (not loaded) counts as yes. */
function reportedToCanGrade(head) {
  if (!head || head.is_deleted === undefined) return true;
  return !head.is_deleted && Boolean(head.is_head || isSuperAdminRow(head));
}

function mapTaskRow(task) {
  return {
    id: task.id,
    taskDescription: resolveDescription(task.task_description, task.checklist),
    checklist: resolveChecklist(task.task_description, task.checklist),
    projectTitle: task.project_title || null,
    opportunityId: task.opportunity_id || null,
    facilityDate: task.facility_date || null,
    fromChatKind: task.from_chat_kind || null,
    opportunity: task.opportunity || null,
    categoryId: task.category_id,
    categoryDesc: task.categories?.description,
    loggedById: task.logged_by,
    loggedByName: task.creator?.name,
    loggedByAvatar: task.creator?.avatar_path,
    loggedByEmail: task.creator?.email,
    submittedByName: task.creator?.name,
    creator: task.creator,
    editedById: task.edited_by || null,
    editedByName: task.editor?.name || null,
    editedByAvatar: task.editor?.avatar_path || null,
    editedAt: task.edited_at || null,
    evaluatedById: task.evaluated_by || null,
    evaluatedByName: task.evaluator?.name || null,
    evaluatedByAvatar: task.evaluator?.avatar_path || null,
    evaluatedAt: task.evaluated_at || null,
    reportedTo: task.reported_to,
    reportedToName: task.reportedToHead?.name || null,
    reportedToAvatar: task.reportedToHead?.avatar_path || null,
    // false when the named head has left or is no longer a head: the grade then falls to the department's heads.
    reportedToCanGrade: reportedToCanGrade(task.reportedToHead),
    startAt: task.start_at,
    endAt: task.end_at,
    status: task.status,
    priority: task.priority,
    remarks: task.remarks || "",
    hrRemarks: task.hr_remarks || "",
    grade: task.grade || 0,
    hrVerifiedAt: task.hr_verified_at || null,
    hrVerified: task.hr_verified,
    paymentVoucher: task.payment_voucher || "",
    attachments: task.attachment_urls || [],
    createdAt: task.created_at,
  };
}

export const taskQueryService = {
  // 1. HR/HEAD VIEW: Get everything
  // `loggedBy`, `department` and `subDepartment` narrow the list to whose
  // tasks they are on the server, so a page of 100 holds 100 of those people's
  // tasks rather than the company's newest 100 with most of them filtered away.
  async getAllTasks({
    from = null,
    to = null,
    createdFrom = null,
    createdTo = null,
    loggedBy = null,
    department = null,
    subDepartment = null,
    before = null,
  } = {}) {
    const byTeam = Boolean(department || subDepartment);
    const buildQuery = (opts) => {
      let query = supabase
        .from("tasks")
        .select(byTeam ? TASK_LIST_SELECT_BY_TEAM : TASK_LIST_SELECT, opts)
        .not("status", "in", HIDDEN_TASK_STATUS_FILTER);
      if (loggedBy) query = query.eq("logged_by", loggedBy);
      if (department) query = query.eq("creator.department", department);
      if (subDepartment) query = query.eq("creator.sub_department", subDepartment);
      return query.order("created_at", { ascending: false });
    };

    const data = await fetchRows(buildQuery, { from, to, createdFrom, createdTo, before });

    return data.map(mapTaskRow);
  },

  /**
   * Only the tasks an approvals count can match: open tasks, and graded tasks HR has not
   * signed off. Same columns and mapping as getAllTasks, so the selectors in
   * utils/approvalQueue.js give the same answer on either list.
   */
  async getApprovalCandidates() {
    const buildQuery = (opts) => supabase
      .from("tasks")
      .select(TASK_LIST_SELECT, opts)
      .not("status", "in", HIDDEN_TASK_STATUS_FILTER)
      .or(`status.in.("${TASK_STATUS.INCOMPLETE}","${TASK_STATUS.AWAITING_APPROVAL}"),and(status.eq.${TASK_STATUS.COMPLETE},hr_verified.eq.false,evaluated_by.not.is.null)`)
      .order("created_at", { ascending: false });
    const data = await fetchRows(buildQuery, {});
    return data.map(mapTaskRow);
  },

  // 2. EMPLOYEE VIEW: Get only tasks logged by the current user
  async getMyTasks(userId, { from = null, to = null, createdFrom = null, createdTo = null, before = null } = {}) {
    const buildQuery = (opts) => supabase
      .from("tasks")
      .select(
        `
        *,
        creator:employees!tasks_logged_by_fk(name, department, sub_department, email, ${ACCESS_COLUMN}, avatar_path),
        editor:employees!tasks_edited_by_fk(name, avatar_path),
        evaluator:employees!tasks_evaluated_by_fkey(name, avatar_path),
        reportedToHead:employees!tasks_reported_to_fkey(name, avatar_path),
        opportunity:sales_opportunities(client_name, sales_reference),
        categories(description)
      `,
        opts,
      )
      .eq("logged_by", userId)
      .not("status", "in", HIDDEN_TASK_STATUS_FILTER)
      .order("created_at", { ascending: false });

    const data = await fetchRows(buildQuery, { from, to, createdFrom, createdTo, before });

    return data.map((task) => ({
      id: task.id,
      taskDescription: resolveDescription(task.task_description, task.checklist),
      checklist: resolveChecklist(task.task_description, task.checklist),
      projectTitle: task.project_title || null,
      opportunityId: task.opportunity_id || null,
      facilityDate: task.facility_date || null,
      fromChatKind: task.from_chat_kind || null,
      opportunity: task.opportunity || null,
      categoryId: task.category_id,
      categoryDesc: task.categories?.description,
      loggedById: task.logged_by,
      loggedByName: task.creator?.name,
      loggedByAvatar: task.creator?.avatar_path,
      submittedByName: task.creator?.name,
      creator: task.creator,
      editedById: task.edited_by || null,
      editedByName: task.editor?.name || null,
      editedByAvatar: task.editor?.avatar_path || null,
      editedAt: task.edited_at || null,
      evaluatedById: task.evaluated_by || null,
      evaluatedByName: task.evaluator?.name || null,
      evaluatedByAvatar: task.evaluator?.avatar_path || null,
      evaluatedAt: task.evaluated_at || null,
      reportedTo: task.reported_to,
      reportedToName: task.reportedToHead?.name || null,
      reportedToAvatar: task.reportedToHead?.avatar_path || null,
      startAt: task.start_at,
      endAt: task.end_at,
      status: task.status,
      priority: task.priority,
      remarks: task.remarks || "",
      hrRemarks: task.hr_remarks || "",
      hrVerified: task.hr_verified,
      hrVerifiedAt: task.hr_verified_at || null,
      grade: task.grade || 0,
      paymentVoucher: task.payment_voucher || "",
      attachments: task.attachment_urls || [],
      createdAt: task.created_at,
    }));
  },

  /**
   * The Quick View's "Tasks" section — everything this viewer owes on one SOR:
   * their own open individual Tasks (`kind: "task"`) and the open Group Tasks
   * they are a member of (`kind: "group"`). A Stage Action can create either,
   * and a person called in by a Group Task has no individual task at all.
   * No nested `sales_opportunities` embed: the caller already has the
   * opportunity (that's how it got here), and a plain Stage Participant can't
   * read that table directly anyway (`sor_read` has no Participant clause), so
   * embedding it here would just come back null.
   */
  async getMyOpenTasksForOpportunity(userId, opportunityId) {
    if (!userId || !opportunityId) return [];
    // Every open task on the SOR the viewer may read (RLS decides), not only
    // their own. The viewer's own come first.
    const [tasksResult, groupsResult] = await Promise.all([
      supabase
        .from("tasks")
        .select("id, logged_by, project_title, task_description, checklist, status, priority, end_at, created_at")
        .eq("opportunity_id", opportunityId)
        .in("status", [TASK_STATUS.INCOMPLETE, TASK_STATUS.AWAITING_APPROVAL])
        .order("created_at", { ascending: false }),
      supabase
        .from("committee_tasks")
        .select("id, title, status, due_date, created_at")
        .eq("opportunity_id", opportunityId)
        .eq("status", "ACTIVE"),
    ]);
    if (tasksResult.error) throw tasksResult.error;
    if (groupsResult.error) throw groupsResult.error;
    // Only the viewer's places on this SOR's open Group Tasks. Reading every
    // Group Task they were ever on stopped at 1,000 rows, so for someone on
    // many Group Tasks their own assignment here could read as someone else's.
    const groupIds = (groupsResult.data || []).map((g) => g.id);
    const membersResult = groupIds.length
      ? await supabase
          .from("committee_task_members")
          .select("committee_task_id, task_description, checklist, status")
          .eq("employee_id", userId)
          .in("committee_task_id", groupIds)
      : { data: [], error: null };
    if (membersResult.error) throw membersResult.error;

    // Headline is `title`, the line under it is `taskDescription` — for a Group
    // Task that is the viewer's own assignment, not the group's brief.
    const tasks = tasksResult.data.map((task) => ({
      id: task.id,
      kind: "task",
      mine: task.logged_by === userId,
      title: task.project_title || "",
      taskDescription: resolveDescription(task.task_description, task.checklist),
      checklistProgress: checklistCounts(resolveChecklist(task.task_description, task.checklist)),
      dueAt: task.end_at || null,
      status: task.status,
      priority: task.priority,
      createdAt: task.created_at,
    }));
    const myMemberships = new Map((membersResult.data || []).map((m) => [m.committee_task_id, m]));
    const groups = groupsResult.data.map((task) => {
      const membership = myMemberships.get(task.id);
      const mine = membership?.status === "PENDING";
      return {
        id: task.id,
        kind: "group",
        mine,
        title: task.title,
        taskDescription: mine ? membership.task_description || "" : "",
        checklistProgress: mine ? checklistCounts(membership.checklist) : null,
        dueAt: task.due_date || null,
        status: task.status,
        priority: null,
        createdAt: task.created_at,
      };
    });

    // The viewer's own first; within each, soonest due first (an overdue one is
    // simply the earliest), undated last, newest-created breaking ties.
    return [...tasks, ...groups].sort((a, b) => {
      if (a.mine !== b.mine) return a.mine ? -1 : 1;
      if (a.dueAt !== b.dueAt) {
        if (!a.dueAt) return 1;
        if (!b.dueAt) return -1;
        return new Date(a.dueAt) - new Date(b.dueAt);
      }
      return a.createdAt < b.createdAt ? 1 : -1;
    });
  },

  // 2.3. MANAGER REPLIES: Fetch all task IDs where the current user has any activity entry
  async getManagerRepliesForTasks(taskIds, userId) {
    if (!taskIds?.length || !userId) return new Set();
    // Only the waiting tasks' entries, 100 ids a request so the address stays
    // short, each read in pages. Reading every entry this person ever wrote
    // stopped at 1,000 rows, so a busy head's replies went missing.
    const data = await fetchAllRowsIn(taskIds, (chunk) =>
      supabase
        .from("task_activity")
        .select("id, task_id")
        .eq("author_id", userId)
        .in("task_id", chunk)
        .order("id", { ascending: true }),
    );
    return new Set(data.map((r) => r.task_id));
  },

  // 2.5. SINGLE FETCH: Get one task by ID (for deep linking)
  async getTaskById(taskId) {
    const { data, error } = await supabase
      .from("tasks")
      .select(
        `
        *, 
        creator:employees!tasks_logged_by_fk(name, department, sub_department, email, ${ACCESS_COLUMN}, avatar_path),
        editor:employees!tasks_edited_by_fk(name, avatar_path),
        opportunity:sales_opportunities(client_name, sales_reference),
        evaluator:employees!tasks_evaluated_by_fkey(name, avatar_path),
        reportedToHead:employees!tasks_reported_to_fkey(name, avatar_path),
        activityLogs:task_activity!task_activity_task_id_fkey(content, metadata, created_at),
        categories(description)
      `,
      )
      .eq("id", taskId)
      .maybeSingle();

    if (error) throw error;
    if (!data) throw new Error("Task not found. It may have been deleted.");

    return {
      id: data.id,
      taskDescription: resolveDescription(data.task_description, data.checklist),
      checklist: resolveChecklist(data.task_description, data.checklist),
      projectTitle: data.project_title || null,
      opportunityId: data.opportunity_id || null,
      facilityDate: data.facility_date || null,
      fromChatKind: data.from_chat_kind || null,
      stageActionId: data.stage_action_id || null,
      convertedToGroupTaskId: data.converted_to_group_task_id || null,
      opportunity: data.opportunity || null,
      categoryId: data.category_id,
      categoryDesc: data.categories?.description,
      loggedById: data.logged_by,
      loggedByName: data.creator?.name,
      loggedByAvatar: data.creator?.avatar_path,
      loggedByEmail: data.creator?.email,
      submittedByName: extractSubmittedByName(data.activityLogs, data.creator?.name),
      creator: data.creator,
      editedById: data.edited_by,
      editedByName: data.editor?.name,
      editedByAvatar: data.editor?.avatar_path,
      editedAt: data.edited_at,
      heldAt: data.held_at || null,
      cancelReason: data.cancel_reason || null,
      evaluatedById: data.evaluated_by,
      evaluatedByName: data.evaluator?.name,
      evaluatedByAvatar: data.evaluator?.avatar_path,
      evaluatedAt: data.evaluated_at,
      reportedTo: data.reported_to,
      reportedToName: data.reportedToHead?.name || null,
      reportedToAvatar: data.reportedToHead?.avatar_path || null,
      startAt: data.start_at,
      endAt: data.end_at,
      status: data.status,
      priority: data.priority,
      remarks: data.remarks,
      hrRemarks: data.hr_remarks,
      grade: data.grade,
      hrVerified: data.hr_verified,
      hrVerifiedAt: data.hr_verified_at,
      paymentVoucher: data.payment_voucher,
      attachments: data.attachment_urls || [],
      createdAt: data.created_at,
    };
  },
};
