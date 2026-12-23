import { stubRpc } from "@/test/msw/server"
import { db, insertRow, updateRow } from "@/test/db/store"

/** right key -> the old switch on `employees` it fills. */
const SWITCH = {
  sales: "has_sales_flow",
  retail: "has_retail_access",
  bug_reports: "has_bug_report_access",
  purchasing: "has_purchasing_flow",
  finance: "has_finance_flow",
  logistics: "has_logistics_flow",
  task_flow: "has_task_flow",
  leave_management: "can_manage_leaves",
  flow_editor: "can_edit_sales_flows",
  hr: "is_hr",
  super_admin: "is_super_admin",
}

/** right key -> the label `access_rights` holds. */
const LABEL = {
  sales: "Sales",
  retail: "Retail",
  bug_reports: "Bug Reports",
  purchasing: "Purchasing",
  finance: "Finance",
  logistics: "Logistics",
  task_flow: "Task Flow",
  leave_management: "Leave management",
  flow_editor: "Flow editor",
  hr: "HR",
  super_admin: "Super Admin",
}

/**
 * The access engine (20270125090000_1831, 20270125100000_1836) lives in Postgres, which the fake
 * database does not execute. This seeds the rights and starting Access Groups and stands in for the
 * functions: they change the person's groups, fill the old switches from them and leave a history
 * line. Who may change what is the policy tier's to prove (1831-access-engine, 1836-access-page,
 * 1837-edit-access-groups);
 * `refusals(employeeId)` says which groups this test's viewer finds locked, `{ [right]: reason }`.
 * Returns `groupId(key)`.
 */
export function stubAccessRpc({ actorId = null, refusals = () => ({}) } = {}) {
  const rows = (table) => db.internal.rowsOf(table)
  const groupId = (key) => rows("access_groups").find((g) => g.key === key).id
  for (const key of Object.keys(SWITCH)) {
    insertRow("access_rights", { key, label: LABEL[key], has_view: ["sales", "purchasing", "finance"].includes(key) })
    const group = insertRow("access_groups", { key, name: LABEL[key] })
    insertRow("access_group_rights", { group_id: group.id, right_key: key, level: "full" })
  }

  const setGroups = (employeeId, groupIds) => {
    const members = rows("access_group_members")
    const had = members.filter((m) => m.employee_id === employeeId).map((m) => m.group_id)
    for (let i = members.length - 1; i >= 0; i -= 1) {
      if (members[i].employee_id === employeeId) members.splice(i, 1)
    }
    for (const group_id of new Set(groupIds)) insertRow("access_group_members", { group_id, employee_id: employeeId })

    for (const [action, ids] of [["added", groupIds.filter((g) => !had.includes(g))], ["removed", had.filter((g) => !groupIds.includes(g))]]) {
      for (const group_id of ids) {
        const group_name = rows("access_groups").find((g) => g.id === group_id).name
        insertRow("access_log", { employee_id: employeeId, group_id, group_name, action, actor_id: actorId })
      }
    }

    const employee = rows("employees").find((e) => e.id === employeeId)
    const switches = Object.fromEntries(
      Object.entries(SWITCH).map(([key, column]) => [column, groupIds.includes(groupId(key))]),
    )
    updateRow("employees", employee, switches)
  }
  const groupsOf = (employeeId) => rows("access_group_members").filter((m) => m.employee_id === employeeId).map((m) => m.group_id)

  stubRpc("access_change_person_groups", ({ p_employee, p_add, p_remove }) => {
    setGroups(p_employee, [...groupsOf(p_employee), ...p_add].filter((id) => !p_remove.includes(id)))
    return null
  })
  stubRpc("access_add_member", ({ p_employee, p_group }) => {
    setGroups(p_employee, [...groupsOf(p_employee), p_group])
    return null
  })
  stubRpc("access_remove_member", ({ p_employee, p_group }) => {
    setGroups(p_employee, groupsOf(p_employee).filter((id) => id !== p_group))
    return null
  })
  stubRpc("access_create_employee", ({ p_employee, p_groups }) => {
    const { id } = insertRow("employees", { ...p_employee })
    setGroups(id, p_groups)
    return id
  })
  const setRights = (groupId_, rights) => {
    const all = rows("access_group_rights")
    for (let i = all.length - 1; i >= 0; i -= 1) {
      if (all[i].group_id === groupId_) all.splice(i, 1)
    }
    for (const [right_key, level] of Object.entries(rights)) insertRow("access_group_rights", { group_id: groupId_, right_key, level })
  }
  stubRpc("access_save_group", ({ p_group, p_name, p_description, p_rights }) => {
    const fields = { name: p_name, description: p_description }
    const id = p_group ?? insertRow("access_groups", fields).id
    if (p_group) updateRow("access_groups", rows("access_groups").find((g) => g.id === id), fields)
    setRights(id, p_rights)
    return id
  })
  stubRpc("access_remove_group", ({ p_group }) => {
    for (const { employee_id } of rows("access_group_members").filter((m) => m.group_id === p_group)) {
      setGroups(employee_id, groupsOf(employee_id).filter((id) => id !== p_group))
    }
    setRights(p_group, {})
    const all = rows("access_groups")
    all.splice(all.findIndex((g) => g.id === p_group), 1)
    return null
  })
  stubRpc("access_group_choices", ({ p_employee }) => {
    const locked = refusals(p_employee)
    return rows("access_groups").map((g) => ({ group_id: g.id, refusal: locked[g.key] ?? null }))
  })

  return { groupId }
}
