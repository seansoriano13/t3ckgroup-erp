import { describe, expect, it } from "vitest";

import { gatesFor, nowGate, waitingSections } from "./gates";

const who = (name, signedAt = "2026-09-05T06:40:00.000Z") => ({ signedBy: { name }, signedAt });

/** A digest with just what the gates read. `ready` is whether section 3 may be submitted (Landed Cost available, no estimate). */
function digestOf({ ready = true, s1 = {}, s3 = {}, s6 = {}, s7 = {}, s8 = {}, open = true, filed = false, cancelled = false } = {}) {
  return {
    open,
    filed,
    cancelled,
    landedReady: ready,
    landedWaiting: "every payment has its pesos filled in",
    s1: { prepared: null, approved: null, ...s1 },
    s3: { prepared: null, approved: null, ...s3 },
    s6: { prepared: null, approved: null, ...s6 },
    s7: { received: null, noted: null, checked: null, approved: null, ...s7 },
    s8: { approved: null, ...s8 },
  };
}

const gatesOf = (overrides) => gatesFor(digestOf(overrides));
const byKey = (gates, key) => gates.find((gate) => gate.key === key);
const approvedBoth = { s1: { approved: who("Ana") }, s3: { approved: who("Ben") } };
const approvedAll = { ...approvedBoth, s6: { approved: who("Cy") }, s8: { approved: who("Gr") } };

describe("gatesFor: missing documents (#711)", () => {
  it("names the missing file and its section on the gate that waits for it", () => {
    const digest = {
      ...digestOf(),
      docs: { missingByPart: { purchasing: ["Proforma Invoice"], finance: [], costing: [], filing: [] } },
    };
    const gate = byKey(gatesFor(digest), "purchasing");
    expect(gate.line).toContain("Missing in");
    expect(gate.line).toContain("Proforma Invoice");
  });
});

describe("gatesFor: the one Now", () => {
  it("has six gates and no costs gate: there is no hand-set status", () => {
    const gates = gatesOf();
    expect(gates.map((gate) => gate.key)).toEqual(["purchasing", "finance", "costing-signoff", "received", "noted-checked", "approved"]);
    expect(byKey(gates, "costs")).toBeUndefined();
  });

  it("is Received when sections 1, 2 and 3 are approved", () => {
    expect(nowGate(gatesOf({ ...approvedAll }))?.key).toBe("received");
  });

  it("is the first section while nothing is approved", () => {
    expect(nowGate(gatesOf()).key).toBe("purchasing");
  });

  it("is the second section once section 1 is approved", () => {
    const gates = gatesOf({ s1: { approved: who("Ana") } });
    expect(nowGate(gates).key).toBe("finance");
  });

  it("is Noted and Checked once Received is given", () => {
    const gates = gatesOf({ ...approvedAll, s7: { received: who("Fi") } });
    expect(nowGate(gates).key).toBe("noted-checked");
  });

  it("is none when section 3 waits for its pesos and nothing else is open", () => {
    const gates = gatesOf({ ready: false, ...approvedBoth, s7: { received: who("Fi"), noted: who("No"), checked: who("Ch") } });
    expect(nowGate(gates)).toBeNull();
    expect(byKey(gates, "costing-signoff").now).toBe(false);
    expect(byKey(gates, "costing-signoff").state).toBe("waiting");
  });

  it("is section 3's sign-off once Landed Cost is ready, and not before", () => {
    const upTo = { ...approvedBoth, s7: { received: who("Fi"), noted: who("No"), checked: who("Ch") } };
    const done = gatesOf({ ...upTo });
    expect(nowGate(done)?.key).toBe("costing-signoff");
    expect(byKey(done, "costing-signoff").waitsOn).toBe("Purchasing");
    expect(byKey(gatesOf({ ...upTo, s6: { prepared: who("Pu") } }), "costing-signoff").line).toMatch(
      /^Submitted by Pu, waiting for an approver/,
    );
    const early = gatesOf({ ready: false, ...upTo });
    expect(byKey(early, "costing-signoff").now).toBe(false);
    expect(byKey(early, "costing-signoff").line).toBe("Opens once every payment has its pesos filled in");
  });

  it("is the filing Approve once section 3 is approved and Noted and Checked are given", () => {
    const upTo = { ...approvedBoth, s7: { received: who("Fi"), noted: who("No"), checked: who("Ch") } };
    expect(nowGate(gatesOf({ ...upTo, s6: { approved: who("Fa") }, s8: { approved: who("Gr") } }))?.key).toBe("approved");
  });

  it("is never more than one gate", () => {
    const flags = [null, who("X")];
    for (const ready of [true, false]) {
      for (const s1Approved of flags) {
        for (const s3Approved of flags) {
          for (const received of flags) {
            for (const noted of flags) {
              for (const checked of flags) {
                for (const approved of flags) {
                  const gates = gatesOf({
                    ready,
                    s1: { approved: s1Approved },
                    s3: { approved: s3Approved },
                    s6: { approved: s3Approved },
                    s7: { received, noted, checked, approved },
                  });
                  const nows = gates.filter((gate) => gate.now);
                  expect(nows.length).toBeLessThanOrEqual(1);
                  expect(nows.length === 1).toBe(gates.some((gate) => !gate.done && gate.prereqMet));
                }
              }
            }
          }
        }
      }
    }
  });

  it("is none on a filed or cancelled IPAS", () => {
    expect(nowGate(gatesOf({ open: false, filed: true, ...approvedBoth, s7: { approved: who("Ap") } }))).toBeNull();
    expect(nowGate(gatesOf({ open: false, cancelled: true }))).toBeNull();
  });
});

describe("gatesFor: names, states and lines", () => {
  it("names each gate by section, role and state", () => {
    const gates = gatesOf({ s1: { approved: who("M. Ramos") } });
    expect(byKey(gates, "finance").accessibleName).toBe("Section 2, Purchasing & Finance, Approved, now");
    expect(byKey(gates, "purchasing").accessibleName).toBe("Section 1, Purchasing, Approved, done");
    expect(byKey(gates, "received").accessibleName).toBe("Section 4, Filing, Received, waiting");
  });

  it("labels the gates <no> · <name> with their role", () => {
    const gates = gatesOf();
    expect(gates.map((gate) => [gate.label, gate.role])).toEqual([
      ["1 · Purchasing", "Approved"],
      ["2 · Purchasing & Finance", "Approved"],
      ["3 · Landed Cost", "Approved"],
      ["4 · Filing", "Received"],
      ["4 · Filing", "Noted and Checked"],
      ["4 · Filing", "Approved"],
    ]);
  });

  it("says who approved and when", () => {
    const gates = gatesOf({ s1: { approved: who("M. Ramos") } });
    expect(byKey(gates, "purchasing").line).toMatch(/^Approved by M\. Ramos · Sep 5, 2026/);
  });

  it("keeps Noted and Checked in either order, and says who is still open", () => {
    const open = gatesOf({ ...approvedBoth, s7: { received: who("Fi") } });
    expect(byKey(open, "noted-checked").line).toBe("Noted and Checked, in either order");
    const noted = gatesOf({ ...approvedBoth, s7: { received: who("Fi"), noted: who("Ni") } });
    expect(byKey(noted, "noted-checked").line).toBe("Noted by Ni, Checked still open");
  });

  it("names the sections waited on, once each", () => {
    expect(waitingSections(gatesOf())).toBe("1 · Purchasing and 2 · Purchasing & Finance");
    expect(waitingSections(gatesOf({ ...approvedAll }))).toBe("4 · Filing");
  });

  it("keeps Filing closed until section 3 is approved too (#590)", () => {
    const gates = gatesOf({ ...approvedBoth });
    const received = byKey(gates, "received");
    expect(received.prereqMet).toBe(false);
    expect(received.line).toBe("Opens once 1 · Purchasing, 2 · Purchasing & Finance and 3 · Landed Cost are approved, and Logistics is signed");
    expect(byKey(gatesOf({ ...approvedAll }), "received").prereqMet).toBe(true);
  });

  it("holds the final Approve for section 3 even when Received, Noted and Checked were given before (#590)", () => {
    const given = { received: who("Fi"), noted: who("No"), checked: who("Ch") };
    const held = gatesOf({ ...approvedBoth, s7: given });
    expect(byKey(held, "approved").prereqMet).toBe(false);
    expect(byKey(held, "received").done).toBe(true);
    const open = gatesOf({ ...approvedAll, s7: given });
    expect(byKey(open, "approved").prereqMet).toBe(true);
  });
});
