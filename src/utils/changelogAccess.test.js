import { describe, expect, it } from "vitest";
import { compareVersions, latestEntries, newerVersion, unseenEntries } from "./changelogAccess";

// Newest first, as in src/data/changelog.json.
const list = [
  { version: "1.24.8", title: "Everyone, newest", changes: ["a"] },
  { version: "1.24.7", title: "Bug Reports", modules: ["admin.bugReports"], changes: ["b"] },
  { version: "1.24.5", title: "Time Off", modules: ["workspace.myLeaves"], changes: ["c"] },
  { version: "1.24.0", title: "Canvass", modules: ["purchasing.canvasses"], changes: ["d"] },
  { version: "1.9.0", title: "Everyone, old", changes: ["e"] },
];
const salesExec = { id: "s1", role: "EMPLOYEE", department: "Sales", accessRights: { sales: "full" } };
const purchaser = { id: "p1", role: "EMPLOYEE", department: "Purchasing", accessRights: { purchasing: "full" } };
const titles = (entries) => entries.map((e) => e.title);

describe("compareVersions", () => {
  it("compares each number, not the text", () => {
    expect(compareVersions("1.24.8", "1.9.0")).toBeGreaterThan(0);
    expect(compareVersions("1.9.13", "1.9.4")).toBeGreaterThan(0);
    expect(compareVersions("1.23.0", "1.24.0")).toBeLessThan(0);
    expect(compareVersions("1.24.8", "1.24.8")).toBe(0);
  });
});

describe("newerVersion", () => {
  it("takes the newer of the account's and the browser's version, either may be missing", () => {
    expect(newerVersion("1.23.0", "1.24.8")).toBe("1.24.8");
    expect(newerVersion("1.24.8", null)).toBe("1.24.8");
    expect(newerVersion(null, "1.9.0")).toBe("1.9.0");
    expect(newerVersion(null, null)).toBeNull();
  });
});

describe("unseenEntries", () => {
  it("lists every newer entry this person can open, newest first", () => {
    const { entries, older } = unseenEntries(list, "1.9.0", purchaser);

    expect(titles(entries)).toContain("Everyone, newest");
    expect(titles(entries)).toContain("Canvass");
    expect(titles(entries)).not.toContain("Bug Reports");
    expect(titles(entries)).not.toContain("Everyone, old"); // already seen
    expect(entries.map((e) => e.version)).toEqual([...entries.map((e) => e.version)].sort((a, b) => compareVersions(b, a)));
    expect(older).toBe(0);
  });

  it("leaves out what this person cannot open", () => {
    expect(titles(unseenEntries(list, "1.9.0", salesExec).entries)).not.toContain("Canvass");
  });

  it("shows at most the limit and counts the older ones left out", () => {
    const all = unseenEntries(list, "1.0.0", purchaser, 100).entries;
    const { entries, older } = unseenEntries(list, "1.0.0", purchaser, 2);

    expect(all.length).toBeGreaterThan(2);
    expect(entries).toEqual(all.slice(0, 2));
    expect(older).toBe(all.length - 2);
  });

  it("gives an account that has seen nothing only the newest entry, if it touches them", () => {
    expect(titles(unseenEntries(list, null, salesExec).entries)).toEqual(["Everyone, newest"]);
    expect(unseenEntries(list.slice(1), null, salesExec).entries).toEqual([]);
  });

  it("is empty when nothing is newer", () => {
    expect(unseenEntries(list, "1.24.8", purchaser)).toEqual({ entries: [], older: 0 });
  });
});

describe("latestEntries", () => {
  it("lists the newest entries this person can open, up to the limit", () => {
    expect(titles(latestEntries(list, salesExec, 2))).not.toContain("Canvass");
    expect(latestEntries(list, purchaser, 2)).toHaveLength(2);
  });

  it("falls back to the newest entry when none touch the person", () => {
    const onlyCanvass = [list[3]];
    expect(latestEntries(onlyCanvass, salesExec)).toEqual(onlyCanvass);
  });
});
