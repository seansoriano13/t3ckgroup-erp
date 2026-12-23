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

/**
 * The access engine (20270125090000_1831_access_engine.sql) lives in Postgres,
 * which the fake database does not execute. This seeds the starting Access
 * Groups and stands in for access_set_person_groups: it replaces the person's
 * groups and fills the old switches from them. Who may change what is the
 * policy tier's to prove (1831-access-engine).
 */
export function stubAccessRpc() {
  const groupId = (key) => db.internal.rowsOf("access_groups").find((g) => g.key === key).id
  for (const key of Object.keys(SWITCH)) insertRow("access_groups", { key, name: key })

  stubRpc("access_set_person_groups", ({ p_employee, p_groups }) => {
    const members = db.internal.rowsOf("access_group_members")
    for (let i = members.length - 1; i >= 0; i -= 1) {
      if (members[i].employee_id === p_employee) members.splice(i, 1)
    }
    for (const group_id of p_groups) insertRow("access_group_members", { group_id, employee_id: p_employee })

    const employee = db.internal.rowsOf("employees").find((e) => e.id === p_employee)
    const switches = Object.fromEntries(
      Object.entries(SWITCH).map(([key, column]) => [column, p_groups.includes(groupId(key))]),
    )
    updateRow("employees", employee, switches)
    return null
  })
}
