// Pure apart from the client it is handed: imported by sor-follow-up-reminders (Deno) and by the
// frontend test runner. No Deno/Node/browser imports.
//
// Who a Follow-up Cadence reminder goes to, from its `recipients` selectors. It mirrors
// src/utils/resolvePeople.js: an Employee Group is its named members and everyone in its Teams
// (employee_group_member_ids, which also leaves deactivated people out), and a Team matches the
// Sub-department whatever its case or spacing. The sweep used to read only a group's named members,
// so the people a group holds through its Teams were never reminded.

type Row = Record<string, unknown>;

interface Client {
  rpc: (name: string, args: Row) => PromiseLike<{ data: unknown; error: unknown }>;
  from: (table: string) => {
    select: (columns: string) => {
      neq: (column: string, value: unknown) => PromiseLike<{ data: Row[] | null; error: unknown }>;
    };
  };
}

export const FOLLOW_UP_ROLE_COLUMNS: Record<string, string[]> = {
  deal_owner: ["deal_owner_id"],
  closing_sales: ["closing_sales_id"],
  support_sales: ["support_sales_1_id", "support_sales_2_id"],
  sales_director: ["sales_director_id"],
  registrar: ["registered_by"],
};

const teamKey = (value: unknown) => String(value ?? "").trim().toUpperCase();

export async function resolveFollowUpRecipients(
  supabaseClient: unknown,
  selectors: Array<Row | null | undefined>,
  opportunity: Row,
): Promise<string[]> {
  // The sweep hands its service-role client; only these two calls are used.
  const client = supabaseClient as Client;
  const ids = new Set<string>();
  let staff: Row[] | null = null;
  const liveStaff = async () => {
    if (staff) return staff;
    const { data, error } = await client.from("employees").select("id, sub_department").neq("is_deleted", true);
    if (error) throw error;
    staff = data ?? [];
    return staff;
  };

  for (const selector of selectors || []) {
    if (!selector) continue;
    const type = selector.type as string;
    if (type === "employee" && selector.id) {
      ids.add(String(selector.id));
    } else if (type === "role") {
      for (const column of FOLLOW_UP_ROLE_COLUMNS[selector.role as string] || []) {
        const value = opportunity[column];
        if (value) ids.add(String(value));
      }
    } else if (type === "group" && selector.id) {
      const { data, error } = await client.rpc("employee_group_member_ids", { p_group_id: selector.id });
      if (error) throw error;
      for (const row of (data as unknown[]) ?? []) {
        const id = typeof row === "string" ? row : (row as Row)?.employee_group_member_ids;
        if (id) ids.add(String(id));
      }
    } else if (type === "team" && (selector.team || selector.id)) {
      const wanted = teamKey(selector.team ?? selector.id);
      for (const person of await liveStaff()) {
        if (wanted && teamKey(person.sub_department) === wanted) ids.add(String(person.id));
      }
    }
  }
  return [...ids];
}
