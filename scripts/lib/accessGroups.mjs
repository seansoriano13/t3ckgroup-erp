// Access Groups for the scripts that make test people (ADR 0064, #1853). They connect to the
// database directly, with nobody signed in, so the functions the app calls refuse them.

/**
 * The old switch on `employees` each right came from. The columns are gone (#1853); this is for what
 * was written before that: a seed dump, or a database that has no access engine yet.
 */
export const OLD_SWITCHES = {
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

/** The rights an `employees` row from before #1853 has switched on. */
export const rightsOfOldRow = (row) =>
  Object.entries(OLD_SWITCHES)
    .filter(([, column]) => row[column] === true)
    .map(([right]) => right)

/** Puts a person in the starting groups of exactly these rights. Groups made on screen are left alone. */
export async function setStartingGroups(client, employeeId, rights = []) {
  const { rows } = await client.query("select key from public.access_groups where key = any($1::text[])", [rights])
  const missing = rights.filter((right) => !rows.some((r) => r.key === right))
  if (missing.length) throw new Error(`No starting Access Group for: ${missing.join(", ")}`)
  await client.query(
    `delete from public.access_group_members m using public.access_groups g
      where g.id = m.group_id and m.employee_id = $1 and g.key is not null and g.key <> all($2::text[])`,
    [employeeId, rights],
  )
  await client.query(
    `insert into public.access_group_members (group_id, employee_id)
     select g.id, $1 from public.access_groups g where g.key = any($2::text[])
     on conflict do nothing`,
    [employeeId, rights],
  )
}
