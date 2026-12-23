import { describe, it, expect } from "vitest";
import { buildXlsx } from "./xlsx";

const text = (bytes) => new TextDecoder().decode(bytes);

describe("buildXlsx", () => {
  const bytes = buildXlsx({
    sheetName: "IPAS",
    header: ["IPAS No.", "Amount"],
    rows: [
      ["TGIPAS_049", { value: 1234.5, format: '"₱"#,##0.00' }],
      ["TGIPAS_050 <&>", null],
    ],
  });

  it("is a zip holding the workbook parts", () => {
    expect(Array.from(bytes.slice(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const all = text(bytes);
    for (const name of ["[Content_Types].xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml", "xl/styles.xml"]) {
      expect(all).toContain(name);
    }
  });

  it("writes the header first, numbers as numbers, and escapes text", () => {
    const all = text(bytes);
    expect(all.indexOf("IPAS No.")).toBeLessThan(all.indexOf("TGIPAS_049"));
    expect(all).toContain("<v>1234.5</v>");
    expect(all).toContain("TGIPAS_050 &lt;&amp;&gt;");
    expect(all).toContain("&quot;₱&quot;#,##0.00");
  });
});

describe("buildXlsx for the yearly record (#1847)", () => {
  it("writes several sheets, each under its own name", () => {
    const all = text(
      buildXlsx({
        sheets: [
          { sheetName: "IPAS", header: ["IPAS"], rows: [["A-1"]] },
          { sheetName: "Payments", header: ["Amount"], rows: [[5]] },
        ],
      }),
    );
    expect(all).toContain('<sheet name="IPAS" sheetId="1" r:id="rId1"/><sheet name="Payments" sheetId="2" r:id="rId2"/>');
    expect(all).toContain("xl/worksheets/sheet2.xml");
  });

  it("keeps text that starts like a formula as text", () => {
    const all = text(buildXlsx({ header: ["Note"], rows: [["=1+1"], ["+63 900"], ["-5 pcs"], ["@here"]] }));
    expect(all).not.toContain("<f>");
    for (const value of ["=1+1", "+63 900", "-5 pcs", "@here"]) {
      expect(all).toContain(`t="inlineStr"><is><t xml:space="preserve">${value}</t>`);
    }
  });

  it("cuts a text too long for one Excel cell, which would break the file", () => {
    const all = text(buildXlsx({ header: ["Note"], rows: [["a".repeat(40000)]] }));
    expect(all).toContain("a".repeat(32767));
    expect(all).not.toContain("a".repeat(32768));
  });
});
