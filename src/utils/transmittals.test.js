import { describe, expect, it } from "vitest";
import {
  checkingStageOf,
  companyOptions,
  firstStageOf,
  leftLabel,
  overClaim,
  storedClaims,
  withOwnClaims,
  matchCompany,
  pickedLineLabel,
  quantityToFill,
  shapeTransmittal,
  slipGaps,
  stagesOf,
  tsrOf,
} from "./transmittals";

describe("which stages a Transmittal has", () => {
  it("opens Warehouse checking first, with releasing and Technical when both are ticked", () => {
    const both = { checkWarehouse: true, checkTechnical: true };
    expect(firstStageOf(both)).toBe("warehouse_checking");
    expect(stagesOf(both)).toEqual(["warehouse_checking", "warehouse_releasing", "technical_inspection"]);
  });

  it("opens Technical inspection on a Technical-only slip, with no releasing", () => {
    const technical = { checkWarehouse: false, checkTechnical: true };
    expect(firstStageOf(technical)).toBe("technical_inspection");
    expect(stagesOf(technical)).toEqual(["technical_inspection"]);
  });

  it("has no stages before it is read", () => {
    expect(firstStageOf(null)).toBeNull();
    expect(stagesOf(null)).toEqual([]);
  });
});

describe("stages read from a shaped slip", () => {
  const shapedSlip = (overrides) =>
    shapeTransmittal({
      id: "t2",
      number: "TG03-527",
      origin: "purchasing",
      priority: "low",
      entity: "T3ck Trading",
      state: "submitted",
      check_warehouse: true,
      check_technical: true,
      preparer: null,
      products: [],
      references: [],
      stages: [],
      lines: [],
      ...overrides,
    });

  it("lists the Technical inspection stage on a shaped slip that has it", () => {
    const slip = shapedSlip({});
    expect(stagesOf(slip)).toEqual(["warehouse_checking", "warehouse_releasing", "technical_inspection"]);
    expect(firstStageOf(slip)).toBe("warehouse_checking");
    expect(checkingStageOf(slip)).toBe("technical_inspection");
  });

  it("opens Technical on a shaped Technical-only slip", () => {
    const slip = shapedSlip({ check_warehouse: false, check_technical: true });
    expect(stagesOf(slip)).toEqual(["technical_inspection"]);
    expect(firstStageOf(slip)).toBe("technical_inspection");
  });
});

describe("shaping a Transmittal row", () => {
  it("orders lines by position and collects the IPAS numbers and SORs they name", () => {
    const row = {
      id: "t1",
      number: "TG03-526",
      origin: "purchasing",
      priority: "high",
      entity: "T3ck Trading",
      state: "draft",
      check_warehouse: true,
      check_technical: false,
      preparer: { id: "e1", name: "Buyer" },
      products: [{ option: { id: "p1", label: "Marwa" } }],
      references: [],
      stages: [],
      lines: [
        {
          id: "l2",
          position: 2,
          kind: "typed",
          description: "Sample",
          quantity: "1",
          unit: "Unit",
        },
        {
          id: "l1",
          position: 1,
          kind: "po_line",
          ipas_id: "i1",
          odoo_po_line_id: 11400,
          description: "Cutter",
          quantity: "6",
          unit: "Unit",
          ipas: { id: "i1", number: "TGIPAS_049", po_number: "P02552" },
          sor: { id: "s1", sales_reference: "S07920", project_title: "Capas LGU" },
        },
      ],
    };

    const shaped = shapeTransmittal(row);

    expect(shaped.lines.map((l) => l.id)).toEqual(["l1", "l2"]);
    expect(shaped.lines[0]).toMatchObject({ poNumber: "P02552", ipasNumber: "TGIPAS_049", quantity: 6 });
    expect(shaped.ipasNumbers).toEqual(["TGIPAS_049"]);
    expect(shaped.sors).toEqual([{ id: "s1", salesReference: "S07920", projectTitle: "Capas LGU" }]);
    expect(shaped.products).toEqual([{ id: "p1", label: "Marwa" }]);
    expect(shaped.checkWarehouse).toBe(true);
    expect(shaped.checkTechnical).toBe(false);
  });
});

describe("the TSR a Technical inspection gives", () => {
  it("derives units from the rated lines, with NA as a fail, Checked by from Inspected by", () => {
    const slip = shapeTransmittal({
      id: "t3",
      number: "TG03-528",
      state: "awaiting_check",
      check_warehouse: false,
      check_technical: true,
      products: [],
      references: [],
      stages: [
        {
          id: "s1",
          stage: "technical_inspection",
          remarks: "Scratch on housing",
          first_signer: { id: "e0", name: "Receiver" },
          first_signed_at: "2026-10-15T01:00:00Z",
          second_signer: { id: "e1", name: "Inspector", signature_path: "e1/sig.png" },
          second_signed_at: "2026-10-15T01:00:00Z",
          second_confirmed: true,
        },
      ],
      evidence: [{ id: "v1", record_id: "s1", kind: "picture", storage_path: "p/1.jpg", file_name: "1.jpg" }],
      lines: [
        { id: "l1", position: 1, description: "Cutter", serial_numbers: "SN1", tech_rating: "gc", tech_remark: "" },
        { id: "l2", position: 2, description: "Drill", serial_numbers: "SN2", tech_rating: "na", tech_remark: "Cracked" },
        { id: "l3", position: 3, description: "Bit", tech_rating: null },
      ],
    });

    const tsr = tsrOf(slip);

    expect(tsr.units).toEqual([
      { serial: "SN1", verdict: "pass", remark: "" },
      { serial: "SN2", verdict: "fail", remark: "Cracked" },
    ]);
    expect(tsr.checkedBy).toEqual({ name: "Inspector", at: "2026-10-15T01:00:00Z", signaturePath: "e1/sig.png", signatureNote: null });
    // Purchasing's Noted by isn't on the slip: a blank plate, signed by hand.
    expect(tsr.notedBy).toEqual({ name: null, at: null });
    expect(tsr.remarks).toBe("Scratch on housing");
    expect(tsr.evidence).toEqual([{ kind: "picture", storagePath: "p/1.jpg", fileName: "1.jpg" }]);
  });

  it("gives one unit row per serial on a line, and one row for a line with no serial", () => {
    const slip = shapeTransmittal({
      id: "t5",
      number: "TG03-529",
      state: "awaiting_check",
      check_warehouse: false,
      check_technical: true,
      products: [],
      references: [],
      stages: [{ id: "s5", stage: "technical_inspection", first_signer: null, first_signed_at: null }],
      evidence: [],
      lines: [
        { id: "a", position: 1, description: "Cutter", serial_numbers: "SN1, SN2\nSN3;", tech_rating: "gc" },
        { id: "b", position: 2, description: "Drill", serial_numbers: " ", tech_rating: "na", tech_remark: "Cracked" },
        { id: "c", position: 3, description: "Bit", serial_numbers: null, tech_rating: "gc" },
        { id: "d", position: 4, description: "Unrated", serial_numbers: "SN9", tech_rating: null },
      ],
    });

    const tsr = tsrOf(slip);

    expect(tsr.units).toEqual([
      { serial: "SN1", verdict: "pass", remark: "" },
      { serial: "SN2", verdict: "pass", remark: "" },
      { serial: "SN3", verdict: "pass", remark: "" },
      { serial: "Drill", verdict: "fail", remark: "Cracked" },
      { serial: "Bit", verdict: "pass", remark: "" },
    ]);
  });

  it("prints the Checked by name only, with the Transmittal's note, when the signature is unconfirmed or declined", () => {
    const slipWith = (patch) =>
      shapeTransmittal({
        id: "t7",
        number: "TG03-531",
        state: "awaiting_check",
        check_warehouse: false,
        check_technical: true,
        products: [],
        references: [],
        stages: [
          {
            id: "s7",
            stage: "technical_inspection",
            second_signer: { id: "e1", name: "Inspector", signature_path: "e1/sig.png" },
            second_signed_at: "2026-10-15T01:00:00Z",
            second_confirmed: false,
            second_signature_declined: false,
            ...patch,
          },
        ],
        evidence: [],
        lines: [],
      });

    const unconfirmed = tsrOf(slipWith({}));
    expect(unconfirmed.checkedBy.signaturePath).toBeNull();
    expect(unconfirmed.checkedBy.signatureNote).toBe("name only, not yet confirmed");

    const declined = tsrOf(slipWith({ second_signature_declined: true }));
    expect(declined.checkedBy.signaturePath).toBeNull();
    expect(declined.checkedBy.signatureNote).toBe("signature not applied");
  });

  it("lists the distinct items, SORs and POs across every rated line, not the first only", () => {
    const slip = shapeTransmittal({
      id: "t6",
      number: "TG03-530",
      state: "awaiting_check",
      check_warehouse: false,
      check_technical: true,
      products: [],
      references: [],
      stages: [{ id: "s6", stage: "technical_inspection", first_signer: null, first_signed_at: null }],
      evidence: [],
      lines: [
        { id: "a", position: 1, description: "Cutter", serial_numbers: "", tech_rating: "gc", ipas: { po_number: "P1" }, sor: { id: "s1", sales_reference: "S1" } },
        { id: "b", position: 2, description: "Drill", serial_numbers: "", tech_rating: "gc", ipas: { po_number: "P2" }, sor: { id: "s2", sales_reference: "S2" } },
        { id: "c", position: 3, description: "Bit", serial_numbers: "", tech_rating: "gc", ipas: { po_number: "P1" }, sor: { id: "s1", sales_reference: "S1" } },
      ],
    });

    const tsr = tsrOf(slip);

    expect(tsr.item).toBe("Cutter, Drill, Bit");
    expect(tsr.sor).toBe("S1, S2");
    expect(tsr.po).toBe("P1, P2");
  });

  it("is null on a slip with no Technical inspection", () => {
    expect(tsrOf(shapeTransmittal({ id: "t4", number: "x", check_warehouse: true, check_technical: false, stages: [], lines: [] }))).toBeNull();
  });
});

describe("a picked P0 line's label", () => {
  it("shows the product, with its quantity and unit", () => {
    expect(pickedLineLabel({ productName: "Cutter", quantity: 6, unit: "Unit" })).toBe("Cutter · 6 Unit");
    expect(pickedLineLabel({ productName: null, quantity: null, unit: null })).toBe("P0 line");
  });
});

describe("the slip's Company", () => {
  const register = ["T3CK Trading", "TG Enterprise"];

  it("maps Odoo's company name onto the register's, ignoring case and spacing", () => {
    expect(matchCompany(register, " T3ck  Trading ")).toBe("T3CK Trading");
  });

  it("keeps a name the register doesn't hold, and blank stays blank", () => {
    expect(matchCompany(register, "Acme")).toBe("Acme");
    expect(matchCompany(register, null)).toBe("");
  });

  it("offers the register, plus a saved value it no longer lists", () => {
    expect(companyOptions(register, "TG Enterprise").map((o) => o.value)).toEqual(register);
    expect(companyOptions(register, "Old Co").map((o) => o.value)).toEqual([...register, "Old Co"]);
  });
});

describe("what still stops a draft slip from being submitted", () => {
  const header = { origin: "purchasing", priority: "high", checkWarehouse: true, checkTechnical: false, entity: "T3CK Trading" };
  const po = { kind: "po_line", description: "Cutter", unit: "pcs", quantity: "2" };

  it("is empty once the header and every line are complete", () => {
    expect(slipGaps({ header, lines: [po] })).toEqual([]);
  });

  it("lists every gap at once, in the order the form asks", () => {
    const gaps = slipGaps({ header: { ...header, origin: "", priority: "", entity: " " }, lines: [] });
    expect(gaps.map((g) => g.key)).toEqual(["lines", "origin", "priority", "entity"]);
  });

  it("asks a typed line for its description and unit, but not a P0 line", () => {
    const typed = { kind: "typed", description: "", unit: "", quantity: "1" };
    expect(slipGaps({ header, lines: [{ ...po, description: "", unit: "" }, typed] }).map((g) => g.key)).toEqual(["description", "unit"]);
  });

  it("needs a quantity above zero on every line", () => {
    expect(slipGaps({ header, lines: [{ ...po, quantity: "0" }] }).map((g) => g.key)).toEqual(["quantity"]);
  });
});

describe("quantity and what is left (#1126)", () => {
  const header = { origin: "purchasing", priority: "high", checkWarehouse: true, checkTechnical: false, entity: "T3CK Trading" };
  const po = { kind: "po_line", ipasId: "i1", odooPoLineId: 1, description: "Cutter", unit: "pc", quantity: "2", left: 5 };

  it("says a quantity is more than 0 for zero or a negative", () => {
    for (const quantity of ["-3", "0", ""]) {
      const [gap] = slipGaps({ header, lines: [{ ...po, quantity }] });
      expect(gap).toMatchObject({ key: "quantity", sentence: "A quantity is more than 0." });
    }
  });

  it("takes decimals only for measured units", () => {
    for (const unit of ["pc", "Unit", "Set", "Pair", "Kit", "pcs"]) {
      expect(slipGaps({ header, lines: [{ ...po, unit, quantity: "1.5" }] }).map((g) => g.key)).toEqual(["whole"]);
    }
    for (const unit of ["m", "kg", "L"]) {
      expect(slipGaps({ header, lines: [{ ...po, unit, quantity: "2.5" }] })).toEqual([]);
    }
  });

  it("labels what is left and adds up the lines of one P0 line", () => {
    expect(leftLabel({ left: 0, quantity: 5 })).toBe("0 of 5 left");
    expect(leftLabel({ left: null, quantity: 5 })).toBeNull();
    expect(overClaim({ ...po, quantity: "3", left: 5 }, [{ ...po, quantity: "3" }])).toBe(0);
    expect(overClaim({ ...po, quantity: "3", left: 0 }, [{ ...po, quantity: "3", left: 0 }])).toBe(3);
    const twin = { ...po, quantity: "4", left: 5 };
    expect(overClaim(twin, [{ ...po, quantity: "3" }, twin])).toBe(2);
  });

  it("asks for a remark on a line over what is left, until it has one", () => {
    const over = { ...po, quantity: "3", left: 0 };
    expect(slipGaps({ header, lines: [over] }).map((g) => g.key)).toEqual(["remark"]);
    expect(slipGaps({ header, lines: [{ ...over, overClaimRemark: "Replaces the NA unit" }] })).toEqual([]);
  });
});

describe("a reopened slip's own claims (I3)", () => {
  const slip = {
    state: "draft",
    lines: [
      { kind: "po_line", ipasId: "i1", odooPoLineId: 1, quantity: 3 },
      { kind: "po_line", ipasId: "i1", odooPoLineId: 1, quantity: 1 },
      { kind: "po_line", ipasId: "i1", odooPoLineId: 2, quantity: 5, whRating: "na" },
      { kind: "typed", quantity: 9 },
    ],
  };

  it("gives the slip's own stored lines back to what the picker says is left", () => {
    const held = storedClaims(slip);
    expect(withOwnClaims({ ipasId: "i1", odooPoLineId: 1, left: 0 }, held).left).toBe(4);
    // N/A lines hold nothing, nor do other P0 lines or an unknown left.
    expect(withOwnClaims({ ipasId: "i1", odooPoLineId: 2, left: 2 }, held).left).toBe(2);
    expect(withOwnClaims({ ipasId: "i1", odooPoLineId: 1, left: null }, held).left).toBeNull();
  });

  it("holds what the database counts for a checked line: what arrived, and Technical's rating over the Warehouse's", () => {
    const checked = (fields) => storedClaims({ ...slip, state: "closed", lines: [{ kind: "po_line", ipasId: "i1", odooPoLineId: 1, quantity: 512, ...fields }] }).get("i1:1");
    expect(checked({ quantityReceived: 1, whRating: "gc" })).toBe(1);
    expect(checked({ quantityReceived: null, whRating: "gc" })).toBe(512);
    expect(checked({ whRating: "na", techRating: "gc" })).toBe(512);
    expect(checked({ whRating: "gc", techRating: "na" })).toBeUndefined();
    expect(checked({ whRating: "na" })).toBeUndefined();
  });

  it("takes a line off and back on without a false over-claim", () => {
    const pick = withOwnClaims({ ipasId: "i1", odooPoLineId: 1, left: 0 }, storedClaims(slip));
    const line = { kind: "po_line", ipasId: "i1", odooPoLineId: 1, quantity: "4", left: pick.left };
    expect(overClaim(line, [line])).toBe(0);
  });

  it("gives nothing back for a new or a cancelled slip", () => {
    expect(storedClaims(null).size).toBe(0);
    expect(storedClaims({ ...slip, state: "cancelled" }).size).toBe(0);
  });
});

describe("the quantity a picked P0 line starts with", () => {
  it("is what is left, or the PO's own when nothing is left or it is not known", () => {
    expect(quantityToFill({ quantity: 512, left: 511 })).toBe("511");
    expect(quantityToFill({ quantity: 5, left: 0 })).toBe("5");
    expect(quantityToFill({ quantity: 5, left: null })).toBe("5");
    expect(quantityToFill({ quantity: null, left: null })).toBe("");
  });
});
