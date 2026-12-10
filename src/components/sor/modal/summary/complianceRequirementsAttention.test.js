import { describe, expect, it } from "vitest";
import { complianceRequirementsAttention, supplierAnswerAttention } from "./useDigest";

const matrix = (overrides = {}, bands = ["sales"], components = []) => ({
  matrix: { id: "m1", compliance_officer_id: null, ...overrides },
  bands,
  tenderLines: [{ components }],
});

describe("complianceRequirementsAttention (#1582)", () => {
  it("asks Sales to name a Compliance Officer while none is named", () => {
    expect(complianceRequirementsAttention(matrix(), "u1")).toEqual({
      key: "compliance-officer",
      tone: "amber",
      text: "Name a Compliance Officer for the S0 Evaluation.",
      go: "pms",
    });
  });

  it("asks Purchasing too, and stays quiet for anyone who cannot name one", () => {
    expect(complianceRequirementsAttention(matrix({}, ["purchasing"]), "u1")?.key).toBe("compliance-officer");
    expect(complianceRequirementsAttention(matrix({}, ["technical"]), "u1")).toBeNull();
    expect(complianceRequirementsAttention(matrix({}, []), "u1")).toBeNull();
  });

  it("tells the Compliance Officer how many products wait for their answer", () => {
    const m = matrix({ compliance_officer_id: "u1" }, [], [{ cr_answer: null }, { cr_answer: "none" }, { cr_answer: null }]);
    expect(complianceRequirementsAttention(m, "u1")?.text).toBe("2 products wait for your Compliance Requirements answer.");
    const one = matrix({ compliance_officer_id: "u1" }, [], [{ cr_answer: null }]);
    expect(complianceRequirementsAttention(one, "u1")?.text).toBe("1 product waits for your Compliance Requirements answer.");
  });

  it("stays quiet for the officer once every product is answered, and for everyone else once one is named", () => {
    expect(complianceRequirementsAttention(matrix({ compliance_officer_id: "u1" }, [], [{ cr_answer: "none" }]), "u1")).toBeNull();
    expect(complianceRequirementsAttention(matrix({ compliance_officer_id: "u1" }, ["sales"], [{ cr_answer: null }]), "u2")).toBeNull();
  });

  it("stays quiet with no matrix", () => {
    expect(complianceRequirementsAttention(null, "u1")).toBeNull();
    expect(complianceRequirementsAttention({ matrix: null, bands: ["sales"] }, "u1")).toBeNull();
  });
});

describe("supplierAnswerAttention (#1589)", () => {
  const withProducts = (purchasing, components) => ({ matrix: { id: "m1", purchasing_incharge_id: purchasing }, bands: [], tenderLines: [{ components }] });

  it("tells the Purchasing Incharge how many products wait for the supplier's answer, Checking included", () => {
    const m = withProducts("u1", [
      { cr_answer: "kinds", pr_answer: null },
      { cr_answer: "kinds", pr_answer: "checking" },
      { cr_answer: "kinds", pr_answer: null },
      { cr_answer: "none", pr_answer: null },
      { cr_answer: null, pr_answer: null },
    ]);
    expect(supplierAnswerAttention(m, "u1")?.text).toBe("3 products wait for the supplier's Compliance Requirements answer.");
    expect(supplierAnswerAttention(withProducts("u1", [{ cr_answer: "kinds", pr_answer: null }]), "u1")?.text).toBe("1 product waits for the supplier's Compliance Requirements answer.");
  });

  it("stays quiet for anyone else, with nobody named, or once every product is answered", () => {
    const waiting = [{ cr_answer: "kinds", pr_answer: null }];
    expect(supplierAnswerAttention(withProducts("u1", waiting), "u2")).toBeNull();
    expect(supplierAnswerAttention(withProducts(null, waiting), "u1")).toBeNull();
    expect(supplierAnswerAttention(withProducts("u1", [{ cr_answer: "kinds", pr_answer: "has" }, { cr_answer: "kinds", pr_answer: "lacks" }]), "u1")).toBeNull();
    expect(supplierAnswerAttention(null, "u1")).toBeNull();
  });
});
