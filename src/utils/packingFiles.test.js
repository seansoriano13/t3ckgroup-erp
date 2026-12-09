import { describe, expect, it } from "vitest";

import { PACKING_FILE_ACCEPT, checkPackingFile } from "./packingFiles";

const file = (name, type = "", size = 1000) => ({ name, type, size });

describe("checkPackingFile", () => {
  it("accepts PDF, JPG and PNG", () => {
    expect(checkPackingFile(file("list.pdf", "application/pdf"))).toBeNull();
    expect(checkPackingFile(file("photo.jpg", "image/jpeg"))).toBeNull();
    expect(checkPackingFile(file("photo.JPEG", ""))).toBeNull();
    expect(checkPackingFile(file("scan.png", "image/png"))).toBeNull();
  });

  it("tells the person to save Excel and Word as PDF first", () => {
    expect(checkPackingFile(file("list.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))).toBe(
      "list.xlsx can't be added. Save it as PDF first.",
    );
    expect(checkPackingFile(file("list.xls"))).toMatch(/Save it as PDF first/);
    expect(checkPackingFile(file("list.docx"))).toMatch(/Save it as PDF first/);
    expect(checkPackingFile(file("list.doc", "application/msword"))).toMatch(/Save it as PDF first/);
  });

  it("refuses other kinds and files over 50 MB", () => {
    expect(checkPackingFile(file("clip.mp4", "video/mp4"))).toBe("clip.mp4 can't be added. Use a PDF, JPG or PNG.");
    expect(checkPackingFile(file("big.pdf", "application/pdf", 52428801))).toBe("big.pdf is over 50 MB.");
    expect(checkPackingFile(file("edge.pdf", "application/pdf", 52428800))).toBeNull();
  });

  it("offers the three kinds to the picker", () => {
    expect(PACKING_FILE_ACCEPT).toBe(".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png");
  });
});
