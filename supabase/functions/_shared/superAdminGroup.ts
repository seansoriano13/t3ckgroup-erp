// Whether a person's Access Groups give Super Admin, asked of the groups and not
// of the access engine (#1853, spec #1830): a deleted Super Admin holds nothing
// until they are brought back, and a password issued meanwhile would be waiting.

type Answer = { data: unknown; error: { message?: string } | null };
type Query = PromiseLike<Answer> & {
  eq: (column: string, value: string) => Query;
  limit: (count: number) => Query;
};

export type GroupsClient = { from: (table: string) => { select: (columns: string) => Query } };

/** Throws when the groups cannot be read, so a failed read never answers "no". */
export async function inSuperAdminGroup(admin: GroupsClient, employeeId: string): Promise<boolean> {
  const { data, error } = await admin
    .from("access_group_members")
    .select("group:access_groups!inner(rights:access_group_rights!inner(right_key))")
    .eq("employee_id", employeeId)
    .eq("group.rights.right_key", "super_admin")
    .eq("group.rights.level", "full")
    .limit(1);
  if (error) throw new Error(`Access Groups could not be read: ${error.message ?? "unknown error"}`);
  return Array.isArray(data) && data.length > 0;
}
