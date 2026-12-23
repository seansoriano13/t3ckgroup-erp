import { describe, it, expect, vi } from "vitest";
import { mayReadOpex } from "../../supabase/functions/_shared/opexAccess.ts";

// #1842: the OPEX Report function reads with the service role, so it asks the
// access engine itself. It is deployed apart from the migrations, so it must
// also work on a database that has no engine yet.
const fakeAdmin = ({ rights = [], rpcError = null, switches = null }) => ({
  rpc: vi.fn(async (_name, { p_right }) =>
    rpcError ? { data: null, error: rpcError } : { data: rights.includes(p_right), error: null }),
  from: vi.fn(() => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: switches, error: null }) }) }),
  })),
});

describe("mayReadOpex", () => {
  it("lets Finance access and Super Admins in, and nobody else", async () => {
    expect(await mayReadOpex(fakeAdmin({ rights: ["finance"] }), "e1")).toBe(true);
    expect(await mayReadOpex(fakeAdmin({ rights: ["super_admin"] }), "e1")).toBe(true);
    expect(await mayReadOpex(fakeAdmin({ rights: ["purchasing"] }), "e1")).toBe(false);
  });

  it("reads the old switches only where the engine is not there yet", async () => {
    const missing = { code: "PGRST202", message: "Could not find the function" };
    const admin = fakeAdmin({ rpcError: missing, switches: { has_finance_flow: true, is_super_admin: false } });
    expect(await mayReadOpex(admin, "e1")).toBe(true);
    const none = fakeAdmin({ rpcError: missing, switches: { has_finance_flow: false, is_super_admin: false } });
    expect(await mayReadOpex(none, "e1")).toBe(false);
  });

  it("refuses on any other error, without reading the switches", async () => {
    const admin = fakeAdmin({ rpcError: { code: "57014", message: "timeout" }, switches: { has_finance_flow: true } });
    expect(await mayReadOpex(admin, "e1")).toBe(false);
    expect(admin.from).not.toHaveBeenCalled();
  });
});
