import { createElement, useEffect, useRef, useState, useSyncExternalStore } from "react";
import toast from "react-hot-toast";
import { isMissingFileError, reloadOncePerMinute, repairRememberedMisses } from "./staleAssets";

/**
 * Windows (modals, drawers, slide-overs) whose code is not part of the app's
 * first download. A window's code loads the first time it is opened and the
 * window then stays mounted, so closing it still plays its animation.
 *
 *   const LogTaskModal = lazyWindow(() => import("./LogTaskModal"), { mountClosedFirst: true });
 *   <LogTaskModal isOpen={open} onClose={close} />
 *
 * Options:
 *   openProp          the prop that says the window is open ("isOpen", "open"),
 *                     or null for a window that is open whenever it is rendered
 *   mountClosedFirst  mount the window closed, then open it, so its opening
 *                     animation plays (for windows that are always rendered)
 *   prefetch          fetched quietly in the background after sign-in
 *   quiet             not opened by a click: no loading bar, no error toast
 *
 * The extra prop `load` asks for the code even while the window is closed (the
 * chat window loads this way when the address names a chat), and `onLoadFailed`
 * hears when a load fails. Neither is passed on to the window.
 *
 * While a person waits on a window's code, the loading bar along the top shows
 * (RouteProgress reads useWindowLoadsPending). When a file would not load, the
 * browser may only remember it as missing: that is repaired and the window loaded
 * again on the spot (lib/staleAssets). If it is really gone (a new release), the page
 * reloads. Otherwise an error toast shows and the window closes again, so the next
 * click tries once more.
 */

const FAILED_MESSAGE = "Could not open this window. Check your connection and try again.";

// Under Vitest every window starts loading as soon as it is defined. Its code
// used to be imported up front, and a test that clicks and then looks would
// otherwise race a cold transform of the whole window. The browser never does this.
const LOAD_ON_DEFINE = import.meta.env.MODE === "test";

const nextFrame = (callback) =>
  typeof window.requestAnimationFrame === "function"
    ? window.requestAnimationFrame(callback)
    : window.setTimeout(callback, 16);
const cancelFrame = (handle) =>
  typeof window.cancelAnimationFrame === "function" ? window.cancelAnimationFrame(handle) : window.clearTimeout(handle);

const records = new Set();
const listeners = new Set();
let foregroundLoads = 0;
// The failures dealt with here, so main.jsx leaves them alone.
const windowErrors = new WeakSet();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** How many windows a person is waiting on right now. */
export function useWindowLoadsPending() {
  return useSyncExternalStore(subscribe, () => foregroundLoads, () => 0);
}

/** Was this failed load a window's? Then it is dealt with here, and main.jsx does not reload the page for it. */
export function isWindowError(error) {
  return error instanceof Object && windowErrors.has(error);
}

/** Loads a window's code, once more if the browser only remembered a file as missing. */
async function loadCode(record) {
  try {
    return await record.load();
  } catch (error) {
    if (error instanceof Object) windowErrors.add(error);
    if (!(await repairRememberedMisses(error))) throw error;
  }
  try {
    return await record.load();
  } catch (error) {
    if (error instanceof Object) windowErrors.add(error);
    throw error;
  }
}

/**
 * Starts (or joins) the load of one window's code. Resolves to true once the
 * code is here and false when it failed; it never rejects.
 */
function start(record, { background }) {
  if (record.status === "loaded") return Promise.resolve(true);
  if (record.status === "loading") {
    // A person now waits on a fetch the background began: count it as theirs.
    if (!background && record.background) {
      record.background = false;
      foregroundLoads += 1;
      emit();
    }
    return record.promise;
  }
  record.status = "loading";
  record.background = background;
  if (!background) foregroundLoads += 1;
  emit();
  record.promise = loadCode(record).then(
    (module) => {
      record.Component = module.default;
      record.status = "loaded";
      return true;
    },
    (error) => {
      if (!record.background) {
        console.warn(`Could not load ${record.name}.`, error);
        // Never settles: the page is on its way out, and closing the window first would
        // take the open record out of the address it comes back to.
        if (isMissingFileError(error) && reloadOncePerMinute()) return new Promise(() => {});
      }
      // A failed fetch can be tried again on the next open.
      record.status = "idle";
      return false;
    },
  ).then((ok) => {
    if (!record.background) foregroundLoads -= 1;
    emit();
    return ok;
  });
  return record.promise;
}

const idle = (callback) =>
  typeof window.requestIdleCallback === "function"
    ? window.requestIdleCallback(callback, { timeout: 10_000 })
    : window.setTimeout(callback, 2_000);
const cancelIdle = (handle) =>
  typeof window.cancelIdleCallback === "function" ? window.cancelIdleCallback(handle) : window.clearTimeout(handle);

/**
 * After sign-in: fetches every window's code in the background, one at a time
 * when the browser is idle, so the first open is instant. Skipped when the
 * person has asked their browser to save data. Returns a function that stops it.
 */
export function prefetchWindowsWhenIdle() {
  if (typeof window === "undefined" || import.meta.env.MODE === "test") return () => {};
  if (navigator.connection?.saveData) return () => {};
  const queue = [...records].filter((record) => record.prefetch);
  let stopped = false;
  let handle = null;
  const next = () => {
    if (stopped) return;
    const record = queue.shift();
    if (!record) return;
    handle = idle(() => {
      handle = null;
      if (stopped) return;
      start(record, { background: true }).then(next);
    });
  };
  next();
  return () => {
    stopped = true;
    if (handle != null) cancelIdle(handle);
  };
}

/** Defines a window whose code loads on first open. See the note at the top of this file. */
export function lazyWindow(load, { name = "window", openProp = "isOpen", mountClosedFirst = false, prefetch = true, quiet = false } = {}) {
  const record = { load, name, prefetch, status: "idle", background: false, promise: null, Component: null };
  records.add(record);
  if (LOAD_ON_DEFINE) start(record, { background: true });
  const getStatus = () => record.status;

  function LazyWindow({ load: loadNow = false, onLoadFailed, ...props }) {
    const isOpen = openProp ? Boolean(props[openProp]) : true;
    const status = useSyncExternalStore(subscribe, getStatus, getStatus);
    // Once asked for, the window stays mounted (its closing animation needs it).
    const [isWanted, setIsWanted] = useState(isOpen || loadNow);
    // A failed load is not retried until the window has been closed and opened again.
    const [isBlocked, setIsBlocked] = useState(false);
    // Mounted closed for one frame before it opens (mountClosedFirst).
    const [isPrimed, setIsPrimed] = useState(!mountClosedFirst);

    if (!isWanted && (isOpen || loadNow) && !isBlocked) setIsWanted(true);
    if (isBlocked && !isOpen && !loadNow) setIsBlocked(false);

    // The latest way to close the window, for a load that fails after a re-render.
    const closeRef = useRef(null);
    const failedRef = useRef(null);
    const isMountedRef = useRef(false);
    useEffect(() => {
      closeRef.current = props.onClose ?? (() => props.onOpenChange?.(false));
      failedRef.current = onLoadFailed;
    });
    useEffect(() => {
      isMountedRef.current = true;
      return () => {
        isMountedRef.current = false;
      };
    }, []);

    useEffect(() => {
      if (!isWanted || isBlocked || status !== "idle") return;
      start(record, { background: quiet }).then((ok) => {
        if (ok || !isMountedRef.current) return;
        setIsWanted(false);
        setIsBlocked(true);
        failedRef.current?.();
        if (quiet) return;
        toast.error(FAILED_MESSAGE);
        closeRef.current?.();
      });
    }, [isWanted, isBlocked, status]);

    const isLoaded = status === "loaded";
    useEffect(() => {
      if (!isLoaded || !isWanted || isPrimed) return undefined;
      const frame = nextFrame(() => setIsPrimed(true));
      return () => cancelFrame(frame);
    }, [isLoaded, isWanted, isPrimed]);

    if (!isLoaded || !isWanted) return null;
    const shownProps = isPrimed || !openProp ? props : { ...props, [openProp]: false };
    return createElement(record.Component, shownProps);
  }
  /** Whether this window's code is here yet (for a wrapper that listens on its behalf until then). */
  function useIsLoaded() {
    return useSyncExternalStore(subscribe, getStatus, getStatus) === "loaded";
  }
  LazyWindow.displayName = `Lazy(${name})`;
  LazyWindow.useIsLoaded = useIsLoaded;
  return LazyWindow;
}
