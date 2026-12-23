import { describe, it, expect, vi } from "vitest";
import { MAX_FILES_PER_RUN, cleanDueFiles } from "../../supabase/functions/_shared/accreditationFileCleanup.ts";

// Spec #1547, ticket #1556: the database says which files are due; a run deletes those paths only,
// asks again just before each one, and records each removal on its own.
const files = [
  { fileId: "f1", path: "app-1/a.pdf" },
  { fileId: "f2", path: "app-1/b.pdf" },
  { fileId: "f3", path: "app-2/c.png" },
];

function deps(overrides = {}) {
  return {
    listDue: vi.fn(async () => files),
    isStillDue: vi.fn(async () => true),
    removeObject: vi.fn(async () => {}),
    recordRemoved: vi.fn(async () => {}),
    ...overrides,
  };
}

describe("cleanDueFiles", () => {
  it("deletes each due path and records each file", async () => {
    const d = deps();
    const result = await cleanDueFiles(d);
    expect(d.removeObject.mock.calls).toEqual([["app-1/a.pdf"], ["app-1/b.pdf"], ["app-2/c.png"]]);
    expect(d.recordRemoved.mock.calls).toEqual([["f1"], ["f2"], ["f3"]]);
    expect(result).toEqual({ due: 3, removed: 3, skipped: 0, failures: [] });
  });

  it("asks for no more than the limit of one run", async () => {
    const d = deps();
    await cleanDueFiles(d);
    expect(d.listDue).toHaveBeenCalledWith(MAX_FILES_PER_RUN);
  });

  it("checks each file again just before deleting it, and leaves one no longer due", async () => {
    const calls = [];
    const d = deps({
      isStillDue: vi.fn(async (id) => (calls.push(`check ${id}`), id !== "f2")),
      removeObject: vi.fn(async (path) => void calls.push(`remove ${path}`)),
    });
    const result = await cleanDueFiles(d);
    expect(calls).toEqual(["check f1", "remove app-1/a.pdf", "check f2", "check f3", "remove app-2/c.png"]);
    expect(d.recordRemoved.mock.calls).toEqual([["f1"], ["f3"]]);
    expect(result).toEqual({ due: 3, removed: 2, skipped: 1, failures: [] });
  });

  it("does not record a file whose delete failed, and goes on to the others", async () => {
    const d = deps({
      removeObject: vi.fn(async (path) => {
        if (path === "app-1/b.pdf") throw new Error("storage is down");
      }),
    });
    const result = await cleanDueFiles(d);
    expect(d.recordRemoved.mock.calls).toEqual([["f1"], ["f3"]]);
    expect(result).toEqual({ due: 3, removed: 2, skipped: 0, failures: ["f2: storage is down"] });
  });

  it("does not delete a file it cannot check again", async () => {
    const d = deps({
      isStillDue: vi.fn(async () => {
        throw new Error("database unreachable");
      }),
    });
    const result = await cleanDueFiles(d);
    expect(d.removeObject).not.toHaveBeenCalled();
    expect(result.failures).toHaveLength(3);
  });

  it("reports a removal that could not be recorded, so the next run records it", async () => {
    const d = deps({
      recordRemoved: vi.fn(async () => {
        throw new Error("write refused");
      }),
    });
    const result = await cleanDueFiles(d);
    expect(result).toMatchObject({ removed: 0 });
    expect(result.failures).toEqual(["f1: write refused", "f2: write refused", "f3: write refused"]);
  });

  it("deletes nothing when the due list cannot be read", async () => {
    const d = deps({
      listDue: vi.fn(async () => {
        throw new Error("Reading the due files failed");
      }),
    });
    await expect(cleanDueFiles(d)).rejects.toThrow(/Reading the due files failed/);
    expect(d.removeObject).not.toHaveBeenCalled();
  });
});
