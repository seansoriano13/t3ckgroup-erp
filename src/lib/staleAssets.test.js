import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assetUrls, isMissingFileError, reloadOncePerMinute, repairRememberedMisses } from "./staleAssets";

const at = (path) => new URL(path, window.location.href).href;
const gone = (path = "/assets/Window-abc.js") => new Error(`Failed to fetch dynamically imported module: ${at(path)}`);
const answer = (status) => ({ ok: status < 400, status, arrayBuffer: async () => new ArrayBuffer(0) });

beforeEach(() => {
  window.sessionStorage.clear();
  document.head.innerHTML = "";
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("isMissingFileError", () => {
  it("knows each browser's words, and nothing else", () => {
    expect(isMissingFileError(gone())).toBe(true); // Chrome, Edge
    expect(isMissingFileError(new TypeError("error loading dynamically imported module: https://x/assets/a.js"))).toBe(true); // Firefox
    expect(isMissingFileError(new TypeError("Importing a module script failed."))).toBe(true); // Safari
    expect(isMissingFileError(new Error("Unable to preload CSS for /assets/a.css"))).toBe(true); // Vite
    expect(isMissingFileError(new TypeError("x is not a function"))).toBe(false);
    expect(isMissingFileError(undefined)).toBe(false);
  });
});

describe("assetUrls", () => {
  it("lists the file named and the ones linked with it, once each, from this site's /assets/ only", () => {
    document.head.innerHTML =
      '<link rel="modulepreload" href="/assets/dep.js"><link rel="modulepreload" href="/assets/Window-abc.js">' +
      '<link rel="stylesheet" href="https://fonts.example.com/assets/font.css"><link rel="icon" href="/assets/icon.svg">';
    expect(assetUrls(gone())).toEqual([at("/assets/Window-abc.js"), at("/assets/dep.js")]);
  });
});

describe("repairRememberedMisses", () => {
  it("asks the server again, past the cache, only for a file remembered as missing", async () => {
    document.head.innerHTML = '<link rel="modulepreload" href="/assets/dep.js">';
    const fetch = vi.fn(async (url, { cache }) => answer(url.endsWith("dep.js") && cache === "force-cache" ? 404 : 200));
    vi.stubGlobal("fetch", fetch);
    expect(await repairRememberedMisses(gone())).toBe(true);
    expect(fetch.mock.calls.filter(([, o]) => o.cache === "reload").map(([url]) => url)).toEqual([at("/assets/dep.js")]);
  });

  it("is false when the file is really gone, or the network is down", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(404)));
    expect(await repairRememberedMisses(gone())).toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    expect(await repairRememberedMisses(gone())).toBe(false);
  });

  it("asks nothing for an error that is not about a file", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await repairRememberedMisses(new TypeError("x is not a function"))).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("gives up on a server that does not answer", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    const done = repairRememberedMisses(gone());
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await done).toBe(false);
  });
});

describe("reloadOncePerMinute", () => {
  it("reloads once, then not again until a minute has passed", () => {
    vi.useFakeTimers();
    const reload = vi.fn();
    expect(reloadOncePerMinute(reload)).toBe(true);
    expect(reloadOncePerMinute(reload)).toBe(false);
    vi.advanceTimersByTime(60_001);
    expect(reloadOncePerMinute(reload)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("does not reload while offline", () => {
    vi.stubGlobal("navigator", { onLine: false });
    const reload = vi.fn();
    expect(reloadOncePerMinute(reload)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});
