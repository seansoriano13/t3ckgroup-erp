import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { checklistSignature } from "@/utils/checklist";

/**
 * Keeps checklist ticks from undoing each other.
 *
 * Every tick saves the whole checklist. Without care, three things go wrong:
 * two saves race and the older one lands last; the screen is refreshed from a
 * copy fetched before the latest save, so a tick visibly undoes itself; and
 * the next tick is then built on that stale copy, which wipes an earlier tick
 * from the database.
 *
 * This hook gives each checklist (by `key`, e.g. `task:<id>`) one shared queue:
 * - the screen shows the newest local list at once;
 * - only one save runs at a time, and when it ends only the newest list is sent;
 * - a new tick is always built on the newest local list, never on a cached copy;
 * - server copies that are older than the local list are ignored until the
 *   server catches up. A genuinely new server value (an edit elsewhere) wins.
 *
 * The queue lives outside React, so the task card behind the drawer and the
 * drawer itself, or a drawer closed and reopened mid-save, share it.
 */

const entries = new Map();
const listeners = new Map();
// Entries are changed in place, so React is told about a change through a
// per-key version number rather than the entry's identity.
const versions = new Map();
// A server copy may still echo an older list for a while after the save that
// replaced it (lists refetch on their own schedule). Within this window such
// echoes are ignored; after it, the server copy is trusted again.
const ECHO_WINDOW_MS = 30_000;

function emit(key) {
  versions.set(key, (versions.get(key) ?? 0) + 1);
  listeners.get(key)?.forEach((fn) => fn());
}

function subscribe(key, fn) {
  if (!listeners.has(key)) listeners.set(key, new Set());
  listeners.get(key).add(fn);
  return () => {
    const set = listeners.get(key);
    set?.delete(fn);
    if (set && set.size === 0) listeners.delete(key);
  };
}

function drop(key) {
  if (entries.delete(key)) emit(key);
}

function isBusy(entry) {
  return entry.inFlight || entry.pending !== undefined;
}

/** What to show for this key given the server's copy. Pure: no writes. */
function shownValue(entry, serverValue, serverSig) {
  if (!entry) return serverValue;
  if (isBusy(entry)) return entry.local;
  if (serverSig === entry.localSig) return entry.local;
  if (entry.superseded.has(serverSig)) return entry.local;
  return serverValue;
}

async function flush(key) {
  const entry = entries.get(key);
  if (!entry || entry.inFlight) return;
  entry.inFlight = true;
  while (entry.pending !== undefined) {
    const { value, save } = entry.pending;
    entry.pending = undefined;
    try {
      await save(value);
    } catch (err) {
      if (entry.pending === undefined) {
        // Nothing newer is waiting, so the screen goes back to the server's
        // copy. The caller has already been told through its own promise.
        // Its save already told the person (a toast) and rethrew.
        entry.inFlight = false;
        if (entries.get(key) === entry) drop(key);
        console.error("Checklist save failed:", err);
        return;
      }
      // A newer list is queued; it carries every tick, so send it.
    }
  }
  entry.inFlight = false;
  entry.savedAt = Date.now();
  emit(key);
}

/**
 * @param {string|null} key   one id per checklist; null keeps the queue private
 * @param {*} serverValue     the checklist as the server last gave it
 * @param {(value) => Promise|void} save  writes a whole checklist
 * @returns {[value, commit]} the checklist to show, and `commit(updater)`,
 *   where `updater(current)` returns the next whole checklist. A failed save
 *   with nothing newer queued puts the server's copy back on screen; `save`
 *   should tell the person (and throw) when it fails.
 */
export function useSyncedChecklist(key, serverValue, save) {
  const [privateKey] = useState(
    () => `private:${Math.random().toString(36).slice(2)}`,
  );
  const k = key ?? privateKey;

  const serverSig = checklistSignature(serverValue);
  const latest = useRef({ serverValue, save });
  useEffect(() => {
    latest.current = { serverValue, save };
  });

  const version = useSyncExternalStore(
    useCallback((fn) => subscribe(k, fn), [k]),
    () => versions.get(k) ?? 0,
    () => versions.get(k) ?? 0,
  );
  const entry = entries.get(k);

  // Decide, once the server's copy changes, whether the local list can go.
  useEffect(() => {
    const e = entries.get(k);
    if (!e || isBusy(e)) return;
    if (serverSig === e.localSig) return; // server caught up; keep showing it
    const stillEchoing =
      e.superseded.has(serverSig) &&
      (!e.savedAt || Date.now() - e.savedAt < ECHO_WINDOW_MS);
    if (!stillEchoing) drop(k);
  }, [k, serverSig, version]);

  const commit = useCallback(
    (updater) => {
      const { serverValue: server, save: saveFn } = latest.current;
      let e = entries.get(k);
      const base = e ? shownValue(e, server, checklistSignature(server)) : server;
      const next = typeof updater === "function" ? updater(base) : updater;
      if (!e) {
        e = { local: null, localSig: null, pending: undefined, inFlight: false, superseded: new Set(), savedAt: 0 };
        entries.set(k, e);
      }
      // Every server copy older than this list is an echo from now on.
      const serverNow = checklistSignature(server);
      if (serverNow !== checklistSignature(next)) e.superseded.add(serverNow);
      if (e.localSig && e.localSig !== checklistSignature(next)) e.superseded.add(e.localSig);
      e.local = next;
      e.localSig = checklistSignature(next);
      e.savedAt = 0;
      e.pending = { value: next, save: saveFn };
      emit(k);
      flush(k);
      return next;
    },
    [k],
  );

  return [shownValue(entry, serverValue, serverSig), commit];
}

/** Test helper: forget every queue. */
export function __resetSyncedChecklists() {
  entries.clear();
  listeners.clear();
  versions.clear();
}
