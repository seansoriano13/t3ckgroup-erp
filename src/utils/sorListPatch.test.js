import { describe, expect, it } from "vitest";
import { patchSorList } from "./sorListPatch";

const sor = (id, registration_date, extra = {}) => ({
  id,
  registration_date,
  created_at: `${registration_date}T08:00:00Z`,
  ...extra,
});

describe("patchSorList", () => {
  const list = [sor("a", "2026-12-20"), sor("b", "2026-12-18"), sor("c", "2026-12-10")];

  it("replaces a changed SOR in place and keeps the rest untouched", () => {
    const changed = sor("b", "2026-12-18", { stage: "Proposal" });
    const next = patchSorList(list, [changed], ["b"]);
    expect(next.map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(next[1]).toBe(changed);
    expect(next[0]).toBe(list[0]);
  });

  it("drops an SOR the read no longer returns (deleted or no longer readable)", () => {
    expect(patchSorList(list, [], ["c"]).map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("adds a new SOR in register order", () => {
    const next = patchSorList(list, [sor("d", "2026-12-19")], ["d"]);
    expect(next.map((r) => r.id)).toEqual(["a", "d", "b", "c"]);
  });

  it("puts an SOR with no registration date first, as the database does", () => {
    const next = patchSorList(list, [sor("e", null, { created_at: "2026-12-01T00:00:00Z" })], ["e"]);
    expect(next[0].id).toBe("e");
  });

  it("leaves the list as is when a named SOR was never on it and still is not readable", () => {
    expect(patchSorList(list, [], ["zzz"]).map((r) => r.id)).toEqual(["a", "b", "c"]);
  });
});
