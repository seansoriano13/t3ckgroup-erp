import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { LAYERS, LAYER_CLASS, layerClass, layerZ } from "./layers";
import { cn } from "./utils";
import { LOCAL_MAX } from "./linting/no-raw-z-index";

// ADR 0058: one stacking ladder. The numbers live in src/index.css; this file keeps
// the code's list of names in step with it.
const SRC = resolve(__dirname, "..");
const css = readFileSync(join(SRC, "index.css"), "utf8");
const themeBlock = css.match(/@theme static \{([\s\S]*?)\n\}/)?.[1] ?? "";
const ladder = [...themeBlock.matchAll(/--z-index-([a-z-]+):\s*(\d+);/g)].map(([, name, value]) => ({
  name,
  value: Number(value),
}));

describe("the stacking ladder", () => {
  it("lists the same layers, in the same order, in index.css and layers.js", () => {
    expect(ladder.map((layer) => layer.name)).toEqual(LAYERS);
  });

  it("climbs: each layer sits above the one before, and the lowest above the local range", () => {
    expect(ladder[0].value).toBeGreaterThan(LOCAL_MAX);
    for (let i = 1; i < ladder.length; i++) expect(ladder[i].value).toBeGreaterThan(ladder[i - 1].value);
  });

  it("puts windows under menus, menus under tooltips, tooltips under toasts", () => {
    const at = (name) => LAYERS.indexOf(name);
    expect(at("record")).toBeLessThan(at("record-drawer"));
    expect(at("record-drawer")).toBeLessThan(at("dialog"));
    expect(at("dialog")).toBeLessThan(at("dialog-over"));
    expect(at("dialog-over")).toBeLessThan(at("popover"));
    expect(at("popover")).toBeLessThan(at("tooltip"));
    expect(at("tooltip")).toBeLessThan(at("toast"));
  });

  it("has a class and a style value for every layer", () => {
    for (const name of LAYERS) {
      expect(LAYER_CLASS[name]).toBe(`z-${name}`);
      expect(layerClass(name)).toBe(`z-${name}`);
      expect(layerZ(name)).toBe(`var(--z-index-${name})`);
    }
    expect(() => layerClass("z-[70]")).toThrow(/Unknown layer/);
    expect(() => layerZ(9999)).toThrow(/Unknown layer/);
  });

  it("lets a later layer replace an earlier z class when classes merge", () => {
    expect(cn("fixed z-70", "z-record")).toBe("fixed z-record");
    expect(cn("z-[80]", "z-dialog-over")).toBe("z-dialog-over");
    expect(cn("z-dialog", "z-record")).toBe("z-record");
  });
});

// Lint covers JS and JSX; this covers the stylesheets.
describe("stylesheets", () => {
  const cssFiles = (dir) =>
    readdirSync(dir).flatMap((entry) => {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) return cssFiles(path);
      return path.endsWith(".css") ? [path] : [];
    });

  it("use a layer variable for any z-index above the local range", () => {
    const raw = cssFiles(SRC).flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/z-index:\s*(-?\d+)/g)]
        .filter(([, value]) => Math.abs(Number(value)) > LOCAL_MAX)
        .map(([text]) => `${file}: ${text}`),
    );
    expect(raw).toEqual([]);
  });
});
