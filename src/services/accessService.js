import { supabase } from "../lib/supabase";
import { fetchAllRows, fetchAllRowsIn } from "../lib/fetchAllRows";

const LOG_COLUMNS = "id, employee_id, group_id, group_name, action, detail, actor_id, created_at";

async function latestLines(limit) {
  const { data, error } = await supabase.from("access_log").select(LOG_COLUMNS).order("created_at", { ascending: false }).limit(limit);
  if (error) throw error;
  return data ?? [];
}

/** A group's own lines name no person, so each is kept only if this one was in the group then. */
async function personLines(employeeId, limit) {
  const own = await fetchAllRows(() =>
    supabase.from("access_log").select(LOG_COLUMNS).eq("employee_id", employeeId).order("created_at").order("id"),
  );
  const groupIds = [...new Set(own.map((r) => r.group_id))];
  const changes = await fetchAllRowsIn(groupIds, (chunk) =>
    supabase.from("access_log").select(LOG_COLUMNS).eq("action", "group_rights_changed").in("group_id", chunk).order("created_at").order("id"),
  );
  const when = (row) => Date.parse(row.created_at);
  // `own` is oldest first: the last line before the change says whether they were in.
  const wasIn = (change) =>
    own.findLast((r) => r.group_id === change.group_id && when(r) <= when(change))?.action === "added";
  return [...own, ...changes.filter(wasIn)].sort((a, b) => when(b) - when(a)).slice(0, limit);
}

/**
 * The Access page (#1836, ADR 0064): rights, Access Groups, who is in each and the history.
 * HR and Super Admins read them. Every change goes through the database, which refuses who may not.
 */
export const accessService = {
  /**
   * `{ rights: [{ key, label, hasView }], groups: [{ id, key, name, description, rights: [{ key, label, level }] }],
   * members: [{ groupId, employeeId }] }`
   */
  async getOverview() {
    const [rights, groups, groupRights, members] = await Promise.all([
      supabase.from("access_rights").select("key, label, has_view"),
      supabase.from("access_groups").select("id, key, name, description").order("name"),
      supabase.from("access_group_rights").select("group_id, right_key, level"),
      fetchAllRows(() => supabase.from("access_group_members").select("group_id, employee_id").order("group_id").order("employee_id")),
    ]);
    for (const { error } of [rights, groups, groupRights]) if (error) throw error;

    const labels = Object.fromEntries((rights.data ?? []).map((r) => [r.key, r.label]));
    return {
      rights: (rights.data ?? [])
        .map((r) => ({ key: r.key, label: r.label, hasView: r.has_view === true }))
        .sort((a, b) => a.label.localeCompare(b.label)),
      groups: (groups.data ?? []).map((group) => ({
        ...group,
        rights: (groupRights.data ?? [])
          .filter((r) => r.group_id === group.id)
          .map((r) => ({ key: r.right_key, label: labels[r.right_key] ?? r.right_key, level: r.level }))
          .sort((a, b) => a.label.localeCompare(b.label)),
      })),
      members: members.map((m) => ({ groupId: m.group_id, employeeId: m.employee_id })),
    };
  },

  /**
   * `{ [groupId]: reason }` for the groups the caller may not give to or take from this person.
   * No id means a new employee.
   */
  async getRefusals(employeeId = null) {
    const { data, error } = await supabase.rpc("access_group_choices", { p_employee: employeeId });
    if (error) throw error;
    return Object.fromEntries((data ?? []).filter((r) => r.refusal).map((r) => [r.group_id, r.refusal]));
  },

  async addMember(employeeId, groupId) {
    const { error } = await supabase.rpc("access_add_member", { p_employee: employeeId, p_group: groupId });
    if (error) throw error;
  },

  async removeMember(employeeId, groupId) {
    const { error } = await supabase.rpc("access_remove_member", { p_employee: employeeId, p_group: groupId });
    if (error) throw error;
  },

  /**
   * Makes a group (no `id`) or changes one, all or nothing. `rights` is `{ finance: "view" }`.
   * Returns the group's id. Super Admins only.
   */
  async saveGroup({ id = null, name, description, rights }) {
    const { data, error } = await supabase.rpc("access_save_group", {
      p_group: id,
      p_name: name,
      p_description: description,
      p_rights: rights,
    });
    if (error) throw error;
    return data;
  },

  /** Takes everyone out of the group, then removes it. Super Admins only. */
  async removeGroup(id) {
    const { error } = await supabase.rpc("access_remove_group", { p_group: id });
    if (error) throw error;
  },

  /**
   * Newest first. A change with nobody signed in (a migration, a seed) has no actor: "System".
   * With `employeeId`: their groups put in and taken out, and what a group gives changing while
   * they were in it, as far as the history tells.
   */
  async getLog({ employeeId = null, limit = 50 } = {}) {
    const data = employeeId ? await personLines(employeeId, limit) : await latestLines(limit);
    const ids = [...new Set((data ?? []).flatMap((r) => [r.employee_id, r.actor_id]).filter(Boolean))];
    let names = {};
    if (ids.length) {
      // Read apart so that someone who has since left is still named.
      const people = await supabase.from("employees").select("id, name").in("id", ids);
      if (people.error) throw people.error;
      names = Object.fromEntries((people.data ?? []).map((p) => [p.id, p.name]));
    }
    return (data ?? []).map((r) => ({
      id: r.id,
      action: r.action,
      detail: r.detail,
      groupName: r.group_name,
      employeeName: names[r.employee_id] ?? "someone",
      actorName: r.actor_id ? names[r.actor_id] ?? "Someone" : "System",
      at: r.created_at,
    }));
  },
};
