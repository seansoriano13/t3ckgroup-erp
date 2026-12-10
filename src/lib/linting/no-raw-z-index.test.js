import { describe, it, expect } from "vitest";
import { Linter } from "eslint";
import rule, { rawZClasses, isRawZValue } from "./no-raw-z-index.js";

describe("no-raw-z-index: class strings", () => {
  it("lets a named layer through", () => {
    expect(rawZClasses("fixed z-dialog inset-0")).toEqual([]);
    expect(rawZClasses("!z-popover md:z-record")).toEqual([]);
  });

  it("lets a small number order things inside one component", () => {
    expect(rawZClasses("relative z-10")).toEqual([]);
    expect(rawZClasses("z-0 z-20 z-30 z-[1] -z-10 z-auto")).toEqual([]);
  });

  it("refuses a raw number above 30, in either spelling", () => {
    // The Broadcast window: `z-70` sat under its own backdrop at 80.
    expect(rawZClasses("p-0 gap-0 z-70 shadow")).toEqual(["z-70"]);
    expect(rawZClasses("z-[80] sm:max-w-md")).toEqual(["z-[80]"]);
    expect(rawZClasses("!z-[100001]")).toEqual(["!z-[100001]"]);
    expect(rawZClasses("md:z-40")).toEqual(["md:z-40"]);
  });

  it("refuses an arbitrary value or a variable", () => {
    expect(rawZClasses("z-[var(--z-index-dialog)]")).toEqual(["z-[var(--z-index-dialog)]"]);
    expect(rawZClasses("z-(--anything)")).toEqual(["z-(--anything)"]);
  });

  it("leaves words that only look alike", () => {
    expect(rawZClasses("size-40 blur-70 zoom-in-95")).toEqual([]);
    expect(rawZClasses(undefined)).toEqual([]);
  });
});

describe("no-raw-z-index: style values", () => {
  it("refuses a raw number above 30", () => {
    expect(isRawZValue(10001)).toBe(true);
    expect(isRawZValue("9999")).toBe(true);
  });

  it("lets a small number or a layer variable through", () => {
    expect(isRawZValue(10)).toBe(false);
    expect(isRawZValue(-1)).toBe(false);
    expect(isRawZValue("var(--z-index-popover)")).toBe(false);
  });
});

function lint(code) {
  return new Linter().verify(
    code,
    [
      {
        files: ["**/*.jsx"],
        languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
        plugins: { local: { rules: { r: rule } } },
        rules: { "local/r": "error" },
      },
    ],
    { filename: "src/foo.jsx" },
  );
}

describe("local/no-raw-z-index", () => {
  it.each([
    ['<DialogContent className="p-0 z-70" />'],
    ["<div className={`z-[9999] ${x}`} />"],
    ['export const LAYER = "z-[75]"'],
    ["const s = { zIndex: 10001 }"],
    ["const s = { zIndex: open ? 100002 : 0 }"],
    ['const s = { "z-index": "9999" }'],
  ])("fails on %s", (code) => {
    expect(lint(code).map((m) => m.ruleId)).toEqual(["local/r"]);
  });

  it.each([
    ['<div className="fixed z-dialog" />'],
    ["<div className={`relative z-10 ${x}`} />"],
    ['const s = { zIndex: layerZ("popover") }'],
    ["const s = { zIndex: 1 }"],
    ["const s = { zIndex: dragging ? 10 : undefined }"],
  ])("passes on %s", (code) => {
    expect(lint(code)).toHaveLength(0);
  });
});
