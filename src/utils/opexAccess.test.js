import { describe, it, expect, vi } from "vitest";
import { opexAccess } from "../../supabase/functions/_shared/opexAccess.ts";

// #1842: the OPEX Report function reads with the service role, so it asks the
// access engine itself. It is deployed apart from the migrations, so it must
// also work on a database that has no engine yet.
// `rights` are held at Full, `viewRights` at View only; Full also meets View.
const fakeAdmin = ({ rights = [], viewRights = [], rpcError = null, switches = null }) => ({
  rpc: vi.fn(async (_name, { p_right, p_level = "full" }) =>
    rpcError
      ? { data: null, error: rpcError }
      : { data: rights.includes(p_right) || (p_level === "view" && viewRights.includes(p_right)), error: null }),
  from: vi.fn(() => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: switches, error: null }) }) }),
  })),
});

describe("opexAccess", () => {
  it("lets Finance access and Super Admins change, and nobody else in", async () => {
    expect(await opexAccess(fakeAdmin({ rights: ["finance"] }), "e1")).toBe("full");
    expect(await opexAccess(fakeAdmin({ rights: ["super_admin"] }), "e1")).toBe("full");
    expect(await opexAccess(fakeAdmin({ rights: ["purchasing"] }), "e1")).toBe(null);
  });

  it("lets View only on Finance read and no more (#1849)", async () => {
    expect(await opexAccess(fakeAdmin({ viewRights: ["finance"] }), "e1")).toBe("view");
    expect(await opexAccess(fakeAdmin({ viewRights: ["purchasing"] }), "e1")).toBe(null);
  });

  it("reads the old switches only where the engine is not there yet", async () => {
    const missing = { code: "PGRST202", message: "Could not find the function" };
    const admin = fakeAdmin({ rpcError: missing, switches: { has_finance_flow: true, is_super_admin: false } });
    expect(await opexAccess(admin, "e1")).toBe("full");
    const none = fakeAdmin({ rpcError: missing, switches: { has_finance_flow: false, is_super_admin: false } });
    expect(await opexAccess(none, "e1")).toBe(null);
  });

  it("refuses on any other error, without reading the switches", async () => {
    const admin = fakeAdmin({ rpcError: { code: "57014", message: "timeout" }, switches: { has_finance_flow: true } });
    expect(await opexAccess(admin, "e1")).toBe(null);
    expect(admin.from).not.toHaveBeenCalled();
  });
});
