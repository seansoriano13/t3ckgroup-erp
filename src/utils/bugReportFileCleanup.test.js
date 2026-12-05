import { describe, it, expect, vi } from "vitest";
import {
  ORPHAN_MIN_AGE_MS,
  REMOVE_BATCH_SIZE,
  cleanOrphanFiles,
  inBatches,
  listedPaths,
  selectUnlistedOldFiles,
} from "../../supabase/functions/_shared/bugReportFileCleanup.ts";

// Spec #1302, ticket #1304 (tracker B1): files in the bug-reports bucket that no
// report lists are deleted once they are over a day old. Nothing a report lists is
// ever deleted, and nothing under a day old, so a send in progress is safe.
const NOW = Date.parse("2026-12-02T03:00:00Z");
const hoursAgo = (hours) => new Date(NOW - hours * 60 * 60 * 1000).toISOString();

describe("listedPaths", () => {
  it("collects every path from every report's attachments", () => {
    const listed = listedPaths([
      [{ path: "emp-1/a.png", name: "a.png" }, { path: "emp-1/b.txt" }],
      [],
      [{ path: "emp-2/c.bin" }],
    ]);
    expect([...listed].sort()).toEqual(["emp-1/a.png", "emp-1/b.txt", "emp-2/c.bin"]);
  });

  it("skips what is not a list or has no usable path, and never throws", () => {
    const listed = listedPaths([null, undefined, "emp-1/x.png", { path: "emp-1/y.png" }, [null, {}, { path: 7 }, { path: "" }, { path: "emp-1/ok.png" }]]);
    expect([...listed]).toEqual(["emp-1/ok.png"]);
  });
});

describe("selectUnlistedOldFiles", () => {
  const listed = new Set(["emp-1/listed.png"]);

  it("selects a file no report lists that is over a day old", () => {
    const files = [{ path: "emp-1/orphan.bin", createdAt: hoursAgo(25) }];
    expect(selectUnlistedOldFiles(files, listed, NOW)).toEqual(["emp-1/orphan.bin"]);
  });

  it("never selects a file a report lists, however old", () => {
    const files = [{ path: "emp-1/listed.png", createdAt: hoursAgo(24 * 400) }];
    expect(selectUnlistedOldFiles(files, listed, NOW)).toEqual([]);
  });

  it("leaves a file under a day old, so a send in progress is safe", () => {
    const files = [
      { path: "emp-1/fresh.bin", createdAt: hoursAgo(0.01) },
      { path: "emp-1/almost.bin", createdAt: hoursAgo(23.9) },
    ];
    expect(selectUnlistedOldFiles(files, listed, NOW)).toEqual([]);
  });

  it("needs a file to be older than a day, not exactly a day", () => {
    const files = [{ path: "emp-1/exact.bin", createdAt: new Date(NOW - ORPHAN_MIN_AGE_MS).toISOString() }];
    expect(selectUnlistedOldFiles(files, listed, NOW)).toEqual([]);
  });

  it("keeps a file whose upload time is missing or unreadable", () => {
    const files = [
      { path: "emp-1/none.bin" },
      { path: "emp-1/null.bin", createdAt: null },
      { path: "emp-1/junk.bin", createdAt: "not a date" },
    ];
    expect(selectUnlistedOldFiles(files, listed, NOW)).toEqual([]);
  });

  it("picks out only the orphans from a mixed bucket", () => {
    const files = [
      { path: "emp-1/listed.png", createdAt: hoursAgo(72) },
      { path: "emp-1/orphan-old.bin", createdAt: hoursAgo(72) },
      { path: "emp-2/orphan-fresh.bin", createdAt: hoursAgo(2) },
      { path: "emp-2/orphan-older.txt", createdAt: hoursAgo(30) },
    ];
    expect(selectUnlistedOldFiles(files, listed, NOW)).toEqual(["emp-1/orphan-old.bin", "emp-2/orphan-older.txt"]);
  });
});

describe("inBatches", () => {
  it("splits a list into batches no bigger than the size", () => {
    expect(inBatches([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(inBatches([], 2)).toEqual([]);
  });
});

describe("cleanOrphanFiles", () => {
  const bucket = [
    { path: "emp-1/listed.png", createdAt: hoursAgo(24 * 40) },
    { path: "emp-1/orphan.bin", createdAt: hoursAgo(48) },
    { path: "emp-2/fresh.bin", createdAt: hoursAgo(1) },
  ];
  const reports = [[{ path: "emp-1/listed.png" }], []];

  function deps(overrides = {}) {
    return {
      listFiles: vi.fn(async () => bucket),
      listReportAttachments: vi.fn(async () => reports),
      removeFiles: vi.fn(async (paths) => paths.length),
      ...overrides,
    };
  }

  it("removes only the old unlisted file and reports how many it deleted", async () => {
    const d = deps();
    const result = await cleanOrphanFiles(d, NOW);
    expect(d.removeFiles).toHaveBeenCalledTimes(1);
    expect(d.removeFiles).toHaveBeenCalledWith(["emp-1/orphan.bin"]);
    expect(result).toEqual({ checked: 3, due: 1, deleted: 1, failures: [] });
  });

  it("counts what the Storage API says it removed, not what was asked", async () => {
    const result = await cleanOrphanFiles(deps({ removeFiles: vi.fn(async () => 0) }), NOW);
    expect(result).toMatchObject({ due: 1, deleted: 0 });
  });

  it("removes nothing when every file is listed or fresh", async () => {
    const d = deps({ listReportAttachments: vi.fn(async () => [[{ path: "emp-1/orphan.bin" }], [{ path: "emp-1/listed.png" }]]) });
    const result = await cleanOrphanFiles(d, NOW);
    expect(d.removeFiles).not.toHaveBeenCalled();
    expect(result).toEqual({ checked: 3, due: 0, deleted: 0, failures: [] });
  });

  it("reads the files before the reports, so a report filed in between cannot be missed", async () => {
    const order = [];
    await cleanOrphanFiles(
      deps({
        listFiles: vi.fn(async () => (order.push("files"), bucket)),
        listReportAttachments: vi.fn(async () => (order.push("reports"), reports)),
      }),
      NOW,
    );
    expect(order).toEqual(["files", "reports"]);
  });

  it("deletes nothing when the reports cannot be read", async () => {
    const d = deps({ listReportAttachments: vi.fn(async () => { throw new Error("Reading bug reports failed"); }) });
    await expect(cleanOrphanFiles(d, NOW)).rejects.toThrow(/Reading bug reports failed/);
    expect(d.removeFiles).not.toHaveBeenCalled();
  });

  it("deletes nothing when the files cannot be listed", async () => {
    const d = deps({ listFiles: vi.fn(async () => { throw new Error("Listing the bucket failed"); }) });
    await expect(cleanOrphanFiles(d, NOW)).rejects.toThrow(/Listing the bucket failed/);
    expect(d.removeFiles).not.toHaveBeenCalled();
  });

  it("removes in batches, and a refused batch does not stop the others", async () => {
    const many = Array.from({ length: REMOVE_BATCH_SIZE * 2 + 5 }, (_, i) => ({
      path: `emp-1/orphan-${String(i).padStart(3, "0")}.bin`,
      createdAt: hoursAgo(48),
    }));
    let call = 0;
    const removeFiles = vi.fn(async (paths) => {
      call += 1;
      if (call === 2) throw new Error("Removing 100 files failed: boom");
      return paths.length;
    });
    const result = await cleanOrphanFiles(
      { listFiles: async () => many, listReportAttachments: async () => [], removeFiles },
      NOW,
    );
    expect(removeFiles.mock.calls.map(([paths]) => paths.length)).toEqual([REMOVE_BATCH_SIZE, REMOVE_BATCH_SIZE, 5]);
    expect(result).toEqual({
      checked: many.length,
      due: many.length,
      deleted: REMOVE_BATCH_SIZE + 5,
      failures: ["Removing 100 files failed: boom"],
    });
  });
});
