// Who may read an OPEX Report: Finance access or Super Admin, asked of the
// access engine (#1842, spec #1830). The edge function reads with the service
// role, so no policy checks the caller for it.

type Answer = { data: unknown; error: { code?: string; message?: string } | null };

export type AccessClient = {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<Answer>;
  from: (table: string) => {
    select: (columns: string) => {
      eq: (column: string, value: string) => { maybeSingle: () => PromiseLike<Answer> };
    };
  };
};

/** `employeeId` must be an employee who is not deleted. */
export async function mayReadOpex(admin: AccessClient, employeeId: string): Promise<boolean> {
  const answers = await Promise.all(
    ["finance", "super_admin"].map((right) =>
      admin.rpc("_employee_has_access", { p_employee: employeeId, p_right: right })
    ),
  );
  if (answers.some((a) => a.data === true)) return true;

  // PGRST202: no such function. The edge function is deployed apart from the
  // migrations, so it can reach a database without the engine; there the old
  // switches are the answer. Remove with the switches (#1853).
  if (!answers.every((a) => a.error?.code === "PGRST202")) return false;
  const { data } = await admin
    .from("employees")
    .select("has_finance_flow, is_super_admin")
    .eq("id", employeeId)
    .maybeSingle();
  const switches = data as { has_finance_flow?: boolean; is_super_admin?: boolean } | null;
  return Boolean(switches?.has_finance_flow || switches?.is_super_admin);
}
