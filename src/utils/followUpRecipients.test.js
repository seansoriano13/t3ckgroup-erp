import { describe, expect, it } from "vitest"
import { resolveFollowUpRecipients } from "../../supabase/functions/_shared/followUpRecipients.ts"

const fakeClient = ({ groups = {}, employees = [] } = {}) => ({
  rpc: async (name, args) => {
    if (name !== "employee_group_member_ids") throw new Error(`unexpected rpc ${name}`)
    return { data: groups[args.p_group_id] ?? [], error: null }
  },
  from: (table) => ({
    select: () => ({
      neq: async () => {
        if (table !== "employees") throw new Error(`unexpected table ${table}`)
        return { data: employees.filter((e) => !e.is_deleted), error: null }
      },
    }),
  }),
})

describe("resolveFollowUpRecipients", () => {
  it("reminds everyone in a group, its Teams' people included", async () => {
    const client = fakeClient({ groups: { g1: ["named", "from-team"] } })
    const ids = await resolveFollowUpRecipients(client, [{ type: "group", id: "g1" }], {})
    expect(ids.sort()).toEqual(["from-team", "named"])
  })

  it("matches a Team whatever its case or spacing, and leaves deactivated people out", async () => {
    const client = fakeClient({
      employees: [
        { id: "a", sub_department: " sales north" },
        { id: "b", sub_department: "SALES NORTH", is_deleted: true },
        { id: "c", sub_department: "Retail" },
      ],
    })
    const ids = await resolveFollowUpRecipients(client, [{ type: "team", team: "Sales North" }], {})
    expect(ids).toEqual(["a"])
  })

  it("keeps employees and roles", async () => {
    const ids = await resolveFollowUpRecipients(
      fakeClient(),
      [{ type: "employee", id: "e1" }, { type: "role", role: "support_sales" }],
      { support_sales_1_id: "s1", support_sales_2_id: null },
    )
    expect(ids).toEqual(["e1", "s1"])
  })
})
