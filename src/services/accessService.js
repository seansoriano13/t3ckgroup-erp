import { supabase } from "../lib/supabase";
import { fetchAllRows } from "../lib/fetchAllRows";

/**
 * The Access page (#1836, ADR 0064): rights, Access Groups, who is in each and the history.
 * HR and Super Admins read them. Every change goes through the database, which refuses who may not.
 */
export const accessService = {
  /** `{ groups: [{ id, key, name, rights: [{ key, label, level }] }], members: [{ groupId, employeeId }] }` */
  async getOverview() {
    const [rights, groups, groupRights, members] = await Promise.all([
      supabase.from("access_rights").select("key, label"),
      supabase.from("access_groups").select("id, key, name").order("name"),
      supabase.from("access_group_rights").select("group_id, right_key, level"),
      fetchAllRows(() => supabase.from("access_group_members").select("group_id, employee_id").order("group_id").order("employee_id")),
    ]);
    for (const { error } of [rights, groups, groupRights]) if (error) throw error;

    const labels = Object.fromEntries((rights.data ?? []).map((r) => [r.key, r.label]));
    return {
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

  /** Newest first. A change with nobody signed in (a migration, a seed) has no actor: "System". */
  async getLog({ employeeId = null, limit = 50 } = {}) {
    let query = supabase
      .from("access_log")
      .select("id, employee_id, group_name, action, actor_id, created_at")
      .order("created_at", { ascending: false })
      .limit(limit);
    if (employeeId) query = query.eq("employee_id", employeeId);
    const { data, error } = await query;
    if (error) throw error;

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
      groupName: r.group_name,
      employeeName: names[r.employee_id] ?? "someone",
      actorName: r.actor_id ? names[r.actor_id] ?? "Someone" : "System",
      at: r.created_at,
    }));
  },
};
