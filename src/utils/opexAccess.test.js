import { describe, it, expect, vi } from "vitest";
import { opexAccess } from "../../supabase/functions/_shared/opexAccess.ts";

// #1842: the OPEX Report function reads with the service role, so it asks the
// access engine itself.
// `rights` are held at Full, `viewRights` at View only; Full also meets View.
const fakeAdmin = ({ rights = [], viewRights = [], rpcError = null }) => ({
  rpc: vi.fn(async (_name, { p_right, p_level = "full" }) =>
    rpcError
      ? { data: null, error: rpcError }
      : { data: rights.includes(p_right) || (p_level === "view" && viewRights.includes(p_right)), error: null }),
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

  it("refuses when the engine cannot be asked", async () => {
    for (const code of ["PGRST202", "57014"]) {
      expect(await opexAccess(fakeAdmin({ rpcError: { code, message: "no answer" } }), "e1")).toBe(null);
    }
  });
});
