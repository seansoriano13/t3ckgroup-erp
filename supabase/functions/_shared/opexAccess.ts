// Who may read or change an OPEX Report, asked of the access engine (#1842,
// spec #1830): Finance access or Super Admin change ("full"); View only on
// Finance reads ("view", #1849). The edge function reads with the service role,
// so no policy checks the caller for it.

export type AccessClient = {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown }>;
};

/** `employeeId` must be an employee who is not deleted. `null`: not let in at all. */
export async function opexAccess(admin: AccessClient, employeeId: string): Promise<"full" | "view" | null> {
  const ask = (p_right: string, p_level: string) =>
    admin.rpc("_employee_has_access", { p_employee: employeeId, p_right, p_level });
  const answers = await Promise.all([ask("finance", "full"), ask("super_admin", "full"), ask("finance", "view")]);
  if (answers[0].data === true || answers[1].data === true) return "full";
  if (answers[2].data === true) return "view";
  return null;
}
