/**
 * The access engine (ADR 0064) in the fake database. The real one is SQL, which the fake never runs:
 * this keeps its tables, the starting Access Groups and who is in them, and answers `full_access`.
 *
 * A test says what a person holds with `accessRights`, as the app reads it:
 * `makeEmployee({ accessRights: { hr: "full", finance: "view" } })`.
 */

import { db, insertRow } from "./store"

/** right key -> the label `access_rights` holds. */
export const RIGHTS = {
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
const HAS_VIEW = ["sales", "purchasing", "finance"]

const rows = (table) => db.internal.rowsOf(table)

/** The group that gives one right at one level, made when first needed. Ids are fixed, so seeding one moves no other id. */
function groupFor(right, level = "full") {
  if (!RIGHTS[right]) throw new Error(`"${right}" is not a right. One of: ${Object.keys(RIGHTS).join(", ")}`)
  const id = `access-group-${right}-${level}`
  if (rows("access_groups").some((g) => g.id === id)) return id
  if (!rows("access_rights").some((r) => r.key === right)) {
    insertRow("access_rights", { key: right, label: RIGHTS[right], has_view: HAS_VIEW.includes(right) })
  }
  const starting = level === "full"
  insertRow("access_groups", { id, key: starting ? right : null, name: starting ? RIGHTS[right] : `${RIGHTS[right]} (View only)` })
  insertRow("access_group_rights", { group_id: id, right_key: right, level })
  return id
}

/** Every right and its starting group, as the migrations leave them. */
export function seedStartingGroups() {
  for (const right of Object.keys(RIGHTS)) groupFor(right)
}

/** Puts a person in the groups that give exactly this: `{ [right]: "full" | "view" }`. */
export function giveAccess(employeeId, accessRights) {
  const members = rows("access_group_members")
  for (let i = members.length - 1; i >= 0; i -= 1) if (members[i].employee_id === employeeId) members.splice(i, 1)
  for (const [right, level] of Object.entries(accessRights ?? {})) {
    if (level) insertRow("access_group_members", { group_id: groupFor(right, level), employee_id: employeeId })
  }
}

/** `public.full_access(employees)`: what the person holds in full. A deleted person holds nothing. */
export function fullAccess(employee) {
  if (!employee || employee.is_deleted) return {}
  const mine = rows("access_group_members").filter((m) => m.employee_id === employee.id).map((m) => m.group_id)
  const held = rows("access_group_rights").filter((r) => r.level === "full" && mine.includes(r.group_id))
  return Object.fromEntries(held.map((r) => [r.right_key, "full"]))
}
