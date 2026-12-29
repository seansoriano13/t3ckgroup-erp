/**
 * Who has the ERP open, as this tab knows it (#1961). Memory only: nothing here is stored or sent.
 * The channel (hooks/useWhosInChannel) writes it; the Avatar and the Dashboard read it.
 *
 * A store rather than a context, so that one person coming or going re-renders that person's
 * avatars and no others.
 */

/** How long someone stays listed after their last tab drops, so a reconnect does not blink. */
export const LINGER_MS = 20_000;

let ids = new Set();
let status = "connecting"; // "connecting" | "live" | "lost"
const listeners = new Set();
const leaving = new Map(); // id -> timer

const emit = () => listeners.forEach((listener) => listener());

function cancelLeaving(id) {
  clearTimeout(leaving.get(id));
  leaving.delete(id);
}

export const whosInStore = {
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getIds: () => ids,
  isIn: (id) => ids.has(id),
  getStatus: () => status,

  /**
   * What the channel says now. Arrivals show at once; someone missing waits LINGER_MS, except
   * the ids in `noLinger`, who go at once.
   */
  setPresent(present, { noLinger = [] } = {}) {
    const next = new Set(ids);
    let changed = status !== "live";
    status = "live";

    for (const id of present) {
      cancelLeaving(id);
      if (!next.has(id)) {
        next.add(id);
        changed = true;
      }
    }
    for (const id of ids) {
      if (present.has(id)) continue;
      if (noLinger.includes(id)) {
        cancelLeaving(id);
        next.delete(id);
        changed = true;
      } else if (!leaving.has(id)) {
        leaving.set(
          id,
          setTimeout(() => {
            leaving.delete(id);
            ids = new Set(ids);
            ids.delete(id);
            emit();
          }, LINGER_MS),
        );
      }
    }
    if (!changed) return;
    ids = next;
    emit();
  },

  /** Take one person off at once: "Don't show me". */
  forget(id) {
    cancelLeaving(id);
    if (!ids.has(id)) return;
    ids = new Set(ids);
    ids.delete(id);
    emit();
  },

  /** The connection dropped. The list is kept as it was; see the channel hook for how long. */
  lost() {
    if (status === "lost") return;
    status = "lost";
    emit();
  },

  reset() {
    leaving.forEach(clearTimeout);
    leaving.clear();
    ids = new Set();
    status = "connecting";
    emit();
  },
};

// "Don't show me" is kept on this device, like the theme and the other view choices. The
// database holds nothing about who is in.
const hiddenKey = (userId) => `erp_whos_in_hidden_${userId}`;
const hiddenListeners = new Set();
// Storage can be unavailable (private mode): the choice then lasts as long as this tab.
const inMemory = new Map();

export function readHidden(userId) {
  if (inMemory.has(userId)) return inMemory.get(userId);
  try {
    return localStorage.getItem(hiddenKey(userId)) === "1";
  } catch {
    return false;
  }
}

export function writeHidden(userId, hidden) {
  try {
    if (hidden) localStorage.setItem(hiddenKey(userId), "1");
    else localStorage.removeItem(hiddenKey(userId));
    inMemory.delete(userId);
  } catch {
    inMemory.set(userId, hidden);
  }
  hiddenListeners.forEach((listener) => listener());
}

/** Hears a change made in this tab or, through the browser's storage event, in any other. */
export function subscribeHidden(listener) {
  hiddenListeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    hiddenListeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}
