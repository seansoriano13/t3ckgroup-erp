/**
 * Files this browser wrongly remembers as missing.
 *
 * The app's code comes in many files under /assets/, each told to be kept for a
 * year. Until 1.115.1 the site said that about a file it could not find too, so one
 * miss (a file asked for in the middle of a release) was remembered for a year: the
 * window or page that needed it never opened again until the person cleared the
 * cache. vercel.json no longer does that, but a browser that already remembers a
 * miss still needs it replaced, and that is what happens here.
 */

const RELOAD_KEY = "preloadErrorReloadAt";
const RELOAD_GAP_MS = 60_000;
const REPAIR_LIMIT_MS = 8_000;

/** Did this error come from a code file that would not load (and not from the code in it)? */
export function isMissingFileError(error) {
  return /dynamically imported module|module script failed|preload CSS/i.test(error?.message ?? "");
}

function ownAsset(address) {
  try {
    const url = new URL(address, window.location.href);
    return url.origin === window.location.origin && url.pathname.startsWith("/assets/") ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Every code file the failure could be about. The browser names only the file that
 * was asked for, never one it needs in turn; Vite adds a link for each of those.
 */
export function assetUrls(error) {
  const named = String(error?.message ?? "").match(/(?:https?:\/\/|\/assets\/)[^\s"')]+/g) ?? [];
  const linked = [...document.querySelectorAll('link[rel="modulepreload"], link[rel="stylesheet"], script[src]')].map(
    (el) => el.href || el.src,
  );
  return [...new Set([...named, ...linked].map(ownAsset).filter(Boolean))];
}

async function repairOne(url) {
  try {
    const remembered = await fetch(url, { cache: "force-cache" });
    if (remembered.ok) return false;
    // "reload" goes to the server and replaces what the browser remembers.
    const fresh = await fetch(url, { cache: "reload" });
    // Read to the end, or the browser may not keep it.
    await fresh.arrayBuffer();
    return fresh.ok;
  } catch {
    return false;
  }
}

/**
 * Asks the server again for every file the browser remembers as missing. Resolves to
 * true when at least one is back, so it is worth loading again; it never rejects.
 */
export function repairRememberedMisses(error) {
  if (!isMissingFileError(error)) return Promise.resolve(false);
  const repair = Promise.all(assetUrls(error).map(repairOne)).then((done) => done.some(Boolean));
  const limit = new Promise((resolve) => setTimeout(() => resolve(false), REPAIR_LIMIT_MS));
  return Promise.race([repair, limit]);
}

/**
 * Reloads the page to pick up a new release, at most once a minute so a file that is
 * really gone cannot loop forever, and never while offline (that would swap the app for
 * the browser's own error page). Returns whether it did.
 */
export function reloadOncePerMinute(reload = () => window.location.reload()) {
  if (navigator.onLine === false) return false;
  try {
    const last = Number(window.sessionStorage.getItem(RELOAD_KEY) || 0);
    if (Date.now() - last < RELOAD_GAP_MS) return false;
    window.sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    // Storage is not available: do not reload.
    return false;
  }
  reload();
  return true;
}
