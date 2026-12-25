/** The starting Access Groups as `accessService.getOverview` gives them, for screens that take them as props. */
const NAMES = {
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

export const groupIdOf = (key) => `group-${key}`

export const accessGroups = Object.entries(NAMES).map(([key, name]) => ({
  id: groupIdOf(key),
  key,
  name,
  rights: [{ key, label: name, level: "full" }],
}))
