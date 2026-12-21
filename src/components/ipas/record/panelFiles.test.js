/**
 * The Your move panel's Files line (a Purchasing request, Dec 21): every file grouped where it came from,
 * required documents marked, and each required file still missing listed in its group.
 */
import { describe, expect, it } from "vitest";

import { IPAS_OPTION_LIST, IPAS_REQUIRED_BEFORE } from "@/constants/ipas";
import { filesSummary, panelFiles } from "./panelFiles";

const kind = (id, label, required_before = IPAS_REQUIRED_BEFORE.ORDER) => ({ id, label, list: IPAS_OPTION_LIST.DOCUMENT_KIND, active: true, applies_to: "local", required_before, sort: 1 });

const ipasOf = (over = {}) => ({
  id: "i1",
  source: "local",
  options: [kind("k-bl", "Bill of Lading"), kind("k-pl", "Packing List", null)],
  documents: [
    { id: "d1", kind_id: "k-pl", label: "Packing List", files: [{ id: "f1", url: "https://files.test/pl.pdf", fileName: "pl.pdf", at: "2026-10-01T00:00:00Z", by: "Ben Cruz" }] },
    { id: "d2", kind_id: "k-bl", label: "Bill of Lading", files: [] },
  ],
  payments: [{ id: "p1", paid_on: "2026-10-04", proofFiles: [{ id: "pf1", url: "https://files.test/proof.pdf", fileName: "proof.pdf" }] }],
  charges: [{ id: "c1", kindLabel: "Brokerage", amount_php: 500, attachment_url: null }],
  ...over,
});
const digestOf = (missingByPart = {}) => ({ docs: { missingByPart: { purchasing: [], finance: [], costing: [], filing: [], ...missingByPart } } });

describe("panelFiles", () => {
  it("counts every file and puts each missing required file in its group", () => {
    const files = panelFiles({ ipas: ipasOf(), digest: digestOf({ purchasing: ["Bill of Lading"] }), chatFiles: [] });
    expect(files.attached).toBe(2);
    expect(files.missing).toEqual(["Bill of Lading", "Brokerage file"]);
    expect(files.groups.map((group) => group.key)).toEqual(["documents", "payments", "charges"]);
    expect(files.groups.find((group) => group.key === "documents").missing).toEqual(["Bill of Lading"]);
    expect(files.groups.find((group) => group.key === "charges")).toMatchObject({ files: [], missing: ["Brokerage file"] });
    expect(filesSummary(files)).toBe("Files: 2 attached, 2 missing");
  });

  it("marks a file required only when its document's kind is required", () => {
    const ipas = ipasOf({
      documents: [
        { id: "d1", kind_id: "k-pl", label: "Packing List", files: [{ id: "f1", url: "https://files.test/pl.pdf", fileName: "pl.pdf" }] },
        { id: "d2", kind_id: "k-bl", label: "Bill of Lading", files: [{ id: "f2", url: "https://files.test/bl.pdf", fileName: "bl.pdf" }] },
      ],
    });
    const docs = panelFiles({ ipas, digest: digestOf(), chatFiles: [] }).groups.find((group) => group.key === "documents").files;
    expect(Object.fromEntries(docs.map((file) => [file.name, file.required]))).toEqual({ "pl.pdf": false, "bl.pdf": true });
  });

  it("says two missing proofs on one day once, and still counts both", () => {
    const proof = "Proof of payment of Oct 04, 2026";
    const files = panelFiles({ ipas: ipasOf({ charges: [] }), digest: digestOf({ finance: [proof, proof] }), chatFiles: [] });
    expect(files.missing).toEqual([`${proof} (×2)`]);
    expect(filesSummary(files)).toBe("Files: 2 attached, 2 missing");
  });

  it("counts the Chat's files too", () => {
    const chat = [{ messageId: "m1", by: "Fe Lim", at: "2026-10-06T00:00:00Z", attachment: { url: "https://files.test/c.pdf", name: "c.pdf" } }];
    const files = panelFiles({ ipas: ipasOf({ charges: [] }), digest: digestOf(), chatFiles: chat });
    expect(files.attached).toBe(3);
    expect(files.groups.at(-1).key).toBe("chat");
  });

  it("reads none yet with no file and nothing missing", () => {
    const files = panelFiles({ ipas: { id: "i2", source: "local", documents: [], payments: [], charges: [] }, digest: digestOf(), chatFiles: [] });
    expect(files.groups).toEqual([]);
    expect(filesSummary(files)).toBe("Files: none yet");
  });
});
