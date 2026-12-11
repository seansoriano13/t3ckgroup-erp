import { describe, expect, it } from "vitest";
import { fileLibraryService, fileToAttachment, moduleLabel } from "./fileLibraryService";
import { stubRpc } from "@/test/msw/server";

describe("fileLibraryService", () => {
  it("asks for a page and shapes the rows", async () => {
    let received;
    stubRpc("file_library", (args) => {
      received = args;
      return [
        {
          url: "https://res.cloudinary.com/x/a.pdf",
          name: "a.pdf",
          mime_type: "application/pdf",
          bytes: 10,
          module: "IPAS",
          record_id: "r1",
          record_label: "IPAS-0001",
          uploaded_by: { id: "e1", name: "Ana" },
          uploaded_at: "2026-12-01T00:00:00Z",
          storage_path: null,
          total_count: 7,
        },
      ];
    });
    const { files, total } = await fileLibraryService.list({ query: "  a ", module: "IPAS", limit: 10, offset: 20 });
    expect(received).toEqual({ p_query: "a", p_module: "IPAS", p_limit: 10, p_offset: 20 });
    expect(total).toBe(7);
    expect(files[0]).toMatchObject({ name: "a.pdf", module: "IPAS", recordLabel: "IPAS-0001", uploadedBy: { name: "Ana" } });
  });

  it("sends no search text or module when there is none", async () => {
    let received;
    stubRpc("file_library", (args) => {
      received = args;
      return [];
    });
    expect(await fileLibraryService.list()).toEqual({ files: [], total: 0 });
    expect(received.p_query).toBeNull();
    expect(received.p_module).toBeNull();
  });

  it("surfaces a failure", async () => {
    stubRpc("file_library", () => {
      throw new Error("nope");
    });
    await expect(fileLibraryService.list()).rejects.toThrow();
  });

  it("turns a pick into a linked attachment", () => {
    expect(fileToAttachment({ url: "u", name: "a.pdf", mimeType: "application/pdf", bytes: 5 })).toEqual({
      url: "u",
      name: "a.pdf",
      type: "application/pdf",
      bytes: 5,
      linked: true,
    });
  });

  it("names a module in plain words", () => {
    expect(moduleLabel("GROUP_TASK")).toBe("Group Task");
  });
});
