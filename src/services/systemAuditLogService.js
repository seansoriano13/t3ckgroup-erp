import { supabase } from "../lib/supabase";
import { STAFF_BADGE_COLUMNS, isHrRow, isSuperAdminRow } from "../utils/personAccess";

// Entity types considered part of the HR audit trail (employee/category config
// changes, plus every OT/Offset/SIL/LWOP/Undertime apply, decision, undo, and withdrawal).
export const HR_ENTITY_TYPES = [
  "EMPLOYEE",
  "CATEGORY",
  "OVERTIME",
  "OFFSET_LEAVE",
  "SIL_LEAVE",
  "LWOP_LEAVE",
  "UNDERTIME",
  "MEETING_REQUEST",
  "HR_SETTINGS",
];

// The words a log shows for an entity type whose code is older than its screen name. The code in the
// database stays (MEETING_REQUEST); only what people read changes. An Activity was a Meeting Request.
// Every screen that shows an entity type reads this map, so the word is written once.
export const ENTITY_TYPE_LABELS = { MEETING_REQUEST: "Activity", OPPORTUNITY: "SOR" };

// "OFFSET_LEAVE" -> "Offset leave", "HR_NOTE" -> "HR note": codes are for the
// database, not the reader. A label in ENTITY_TYPE_LABELS wins.
export const entityTypeLabel = (code) =>
  ENTITY_TYPE_LABELS[code] ??
  String(code ?? "")
    .toLowerCase()
    .replace(/_/g, " ")
    .replace(/^hr(?= |$)/, "HR")
    .replace(/^./, (c) => c.toUpperCase());

/**
 * The audit log only accepts a row written as yourself (#1094). The policy
 * compares author_id with get_employee_id(), which finds the employee by the
 * session email, so a caller that names no author is written as that same
 * employee (not the auth user id, which differs). "System" rows (no author)
 * come from database functions only.
 */
async function resolveAuthorId(authorId) {
  if (authorId) return authorId;
  try {
    const { data } = await supabase.auth.getSession();
    const email = data?.session?.user?.email;
    if (!email) return null;
    const { data: employee } = await supabase
      .from("employees")
      .select("id")
      .eq("email", email)
      .maybeSingle();
    return employee?.id || null;
  } catch {
    return null;
  }
}

/** Inserts one row. A refused insert is logged, never thrown, so the admin action itself still succeeds. */
async function insertEntry(type, entityType, entityId, content, metadata, authorId) {
  try {
    const { error } = await supabase.from("system_audit_logs").insert({
      author_id: await resolveAuthorId(authorId),
      type,
      entity_type: entityType || null,
      entity_id: entityId ? String(entityId) : null,
      content,
      metadata,
    });
    if (error) console.error(`Failed to log ${type} audit event:`, error);
  } catch (err) {
    console.error(`Failed to log ${type} audit event:`, err);
  }
}

export const systemAuditLogService = {
  /**
   * Write a system-level admin action to the audit log
   */
  async addSystemEvent(entityType, entityId, content, metadata = null, authorId = null) {
    await insertEntry("SYSTEM", entityType, entityId, content, metadata, authorId);
  },

  /**
   * Write an approval-type admin action (e.g. quota published)
   */
  async addApprovalEvent(entityType, entityId, content, metadata = null, authorId = null) {
    await insertEntry("APPROVAL", entityType, entityId, content, metadata, authorId);
  },

  /**
   * Paginated feed for the Super Admin Activity Log — SYSTEM tab
   */
  async getRecentSystemActivity({
    limit = 50,
    offset = 0,
    type = "ALL",
    authorId = "ALL",
    employeeId = "ALL",
    entityType = "ALL",
    dateFrom = null,
    dateTo = null,
    search = "",
  } = {}) {
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
    const safeOffset = Math.max(0, Number(offset) || 0);

    let query = supabase
      .from("system_audit_logs")
      .select(
        `*, author:employees(name, ${STAFF_BADGE_COLUMNS}, avatar_path)`,
      )
      .order("created_at", { ascending: false });

    if (type && type !== "ALL") query = query.eq("type", type);
    if (authorId && authorId !== "ALL") {
      if (authorId === "SYSTEM") query = query.is("author_id", null);
      else query = query.eq("author_id", authorId);
    }
    if (employeeId && employeeId !== "ALL") {
      query = query.eq("metadata->>employeeId", employeeId);
    }
    if (entityType && entityType !== "ALL") query = query.eq("entity_type", entityType);
    if (dateFrom) query = query.gte("created_at", dateFrom);
    if (dateTo) query = query.lte("created_at", dateTo);

    const trimmed = (search || "").trim();
    if (trimmed) {
      const esc = trimmed.replace(/%/g, "\\%").replace(/_/g, "\\_");
      query = query.ilike("content", `%${esc}%`);
    }

    query = query.range(safeOffset, safeOffset + safeLimit - 1);

    const { data, error } = await query;
    if (error) throw error;

    return (data || []).map((entry) => ({
      id: entry.id,
      taskId: entry.entity_id || null,
      taskDescription: entityTypeLabel(entry.entity_type || "SYSTEM"),
      taskStatus: null,
      taskCreatorDept: null,
      taskCreatorSubDept: null,
      type: entry.type,
      content: entry.content,
      metadata: entry.metadata,
      createdAt: entry.created_at,
      authorId: entry.author_id,
      authorName: entry.author?.name || null,
      authorIsHead: entry.author?.is_head || false,
      authorIsHr: isHrRow(entry.author),
      authorIsSuperAdmin: isSuperAdminRow(entry.author),
      entityType: entry.entity_type,
      entityId: entry.entity_id,
      isSystemLog: true,
    }));
  },

  /**
   * Paginated feed for the HR-specific Logs tab — scoped to HR entity types only
   * (employee/category config changes + OT/Offset/SIL applies, decisions, undos, withdrawals).
   */
  async getRecentHrActivity({
    limit = 50,
    offset = 0,
    type = "ALL",
    authorId = "ALL",
    employeeId = "ALL",
    entityType = "ALL",
    dateFrom = null,
    dateTo = null,
    search = "",
  } = {}) {
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
    const safeOffset = Math.max(0, Number(offset) || 0);

    let query = supabase
      .from("system_audit_logs")
      .select(
        `*, author:employees(name, ${STAFF_BADGE_COLUMNS}, avatar_path)`,
      )
      .order("created_at", { ascending: false });

    if (entityType && entityType !== "ALL") {
      query = query.eq("entity_type", entityType);
    } else {
      query = query.in("entity_type", HR_ENTITY_TYPES);
    }

    if (type && type !== "ALL") query = query.eq("type", type);
    if (authorId && authorId !== "ALL") {
      if (authorId === "SYSTEM") query = query.is("author_id", null);
      else query = query.eq("author_id", authorId);
    }
    if (employeeId && employeeId !== "ALL") {
      query = query.eq("metadata->>employeeId", employeeId);
    }
    if (dateFrom) query = query.gte("created_at", dateFrom);
    if (dateTo) query = query.lte("created_at", dateTo);

    const trimmed = (search || "").trim();
    if (trimmed) {
      const esc = trimmed.replace(/%/g, "\\%").replace(/_/g, "\\_");
      query = query.ilike("content", `%${esc}%`);
    }

    query = query.range(safeOffset, safeOffset + safeLimit - 1);

    const { data, error } = await query;
    if (error) throw error;

    return (data || []).map((entry) => ({
      id: entry.id,
      type: entry.type,
      content: entry.content,
      metadata: entry.metadata,
      createdAt: entry.created_at,
      authorId: entry.author_id,
      authorName: entry.author?.name || null,
      authorIsHead: entry.author?.is_head || false,
      authorIsHr: isHrRow(entry.author),
      authorIsSuperAdmin: isSuperAdminRow(entry.author),
      entityType: entry.entity_type,
      entityId: entry.entity_id,
    }));
  },

  subscribeToAllActivity(onNewEntry) {
    const channelName = `system-audit-all-${Math.random().toString(36).substring(7)}`;
    return supabase
      .channel(channelName)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "system_audit_logs" },
        async (payload) => {
          try {
            const { data } = await supabase
              .from("system_audit_logs")
              .select(
                `*, author:employees(name, ${STAFF_BADGE_COLUMNS}, avatar_path)`,
              )
              .eq("id", payload.new.id)
              .single();

            if (data) onNewEntry(data);
          } catch (err) {
            console.error("Failed to hydrate system audit realtime entry:", err);
          }
        },
      )
      .subscribe();
  },

  unsubscribeFromActivity(channel) {
    if (channel) supabase.removeChannel(channel);
  },
};
