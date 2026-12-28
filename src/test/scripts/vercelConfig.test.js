import { describe, expect, it } from "vitest";
import config from "../../../vercel.json";

// Code files are kept by the browser for a year. A file that is missing (asked for in the middle of a
// release) must not be: the browser would go on answering "missing" for a year, and the window that
// needs it would stay shut until the person cleared the cache.
describe("vercel.json", () => {
  const { routes } = config;
  const cache = (route) => route?.headers?.["Cache-Control"] ?? "";
  const files = routes.findIndex((route) => route.handle === "filesystem");
  const forAsset = (route) => route.src && new RegExp(`^${route.src}$`).test("/assets/Window-abc.js");

  it("keeps a code file that exists for a year", () => {
    const kept = routes.slice(0, files).find(forAsset);
    expect(cache(kept)).toContain("immutable");
    expect(kept.continue).toBe(true);
  });

  it("answers 404 for a missing code file and tells the browser not to keep it", () => {
    const missing = routes.slice(files + 1).find(forAsset);
    expect(missing.status).toBe(404);
    expect(cache(missing)).toBe("no-store");
  });

  it("opens the app for every other address", () => {
    const page = routes.slice(files + 1).find((route) => new RegExp(`^${route.src}$`).test("/sors"));
    expect(page.dest).toBe("/index.html");
  });

  it("has no headers rule, which would cover missing files too", () => {
    expect(config.headers).toBeUndefined();
  });
});
