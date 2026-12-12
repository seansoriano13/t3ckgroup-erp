import { describe, expect, it } from "vitest";
import { APPROVAL_TYPE_LIST, APPROVAL_TYPES } from "./approvalTypes";

/** #1678 (spec #1672): each Approval type names one of itself, for the empty queue's title. */
describe("Approval types' singular names", () => {
  it("names one Activity properly", () => {
    expect(APPROVAL_TYPES.activity.singular).toBe("Activity");
  });

  it("gives every type a singular name, and every other type keeps the words it shows today", () => {
    for (const def of APPROVAL_TYPE_LIST) {
      expect(def.singular, def.key).toEqual(expect.any(String));
      if (def.key !== "activity") expect(def.singular, def.key).toBe(def.label.replace(/s$/, ""));
    }
  });
});
