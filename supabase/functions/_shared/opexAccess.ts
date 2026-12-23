// Who may read or change an OPEX Report, asked of the access engine (#1842,
// spec #1830): Finance access or Super Admin change ("full"); View only on
// Finance reads ("view", #1849). The edge function reads with the service role,
// so no policy checks the caller for it.

type Answer = { data: unknown; error: { code?: string; message?: string } | null };

export type AccessClient = {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<Answer>;
  from: (table: string) => {
    select: (columns: string) => {
      eq: (column: string, value: string) => { maybeSingle: () => PromiseLike<Answer> };
    };
  };
};

/** `employeeId` must be an employee who is not deleted. `null`: not let in at all. */
export async function opexAccess(admin: AccessClient, employeeId: string): Promise<"full" | "view" | null> {
  const ask = (p_right: string, p_level: string) =>
    admin.rpc("_employee_has_access", { p_employee: employeeId, p_right, p_level });
  const answers = await Promise.all([ask("finance", "full"), ask("super_admin", "full"), ask("finance", "view")]);
  if (answers[0].data === true || answers[1].data === true) return "full";
  if (answers[2].data === true) return "view";

  // PGRST202: no such function. The edge function is deployed apart from the
  // migrations, so it can reach a database without the engine; there the old
  // switches are the answer. Remove with the switches (#1853).
  if (!answers.every((a) => a.error?.code === "PGRST202")) return null;
  const { data } = await admin
    .from("employees")
    .select("has_finance_flow, is_super_admin")
    .eq("id", employeeId)
    .maybeSingle();
  const switches = data as { has_finance_flow?: boolean; is_super_admin?: boolean } | null;
  return switches?.has_finance_flow || switches?.is_super_admin ? "full" : null;
}
