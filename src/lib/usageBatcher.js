// The usage tracker's batcher (#1609, spec #1596).
//
// It counts page visits in memory and hands them to `send` as one batch. It never reads the address bar or
// document.title: a visit is the page's plain name ("IPAS", "My Tasks") and nothing else, so no record
// number or search text can reach it. Anything that does not look like a plain page name is dropped here,
// before it is ever held. The database applies the same rule again (record_page_visits).
//
// Send rules, because prod once ran out of memory from bursts of requests:
//   * at most one send per window (5 minutes), started by the first visit after a send;
//   * plus one when the tab is hidden, but never sooner than HIDE_GAP_MS after the last send,
//     so hiding and showing a tab again and again cannot become a burst of writes;
//   * plus one when the page is closing (#1667), gap or not, even with a send in flight: memory is about to go,
//     and only pages visited since the last send are in it, so it takes real page visits to send again;
//   * a batch is taken out of memory before it is sent: a failed send is dropped, never retried;
//   * otherwise only one send is in flight at a time.

export const WINDOW_MS = 5 * 60 * 1000;
export const HIDE_GAP_MS = 60 * 1000;
export const MAX_PAGES_PER_BATCH = 40;
export const MAX_PAGE_NAME = 60;

// Same rule as the database: plain words. No address pieces, no control characters, no run of three digits
// (a record number like S07696).
const BAD_NAME = /[/?#=\\]|[0-9]{3}/;
const hasControlChar = (text) => [...text].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);

/** The name to record for a page, or null when it is not a plain page name. */
export function cleanPageName(name) {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > MAX_PAGE_NAME) return null;
  if (BAD_NAME.test(trimmed) || hasControlChar(trimmed)) return null;
  return trimmed;
}

/**
 * @param {object} options
 * @param {(rows: {page: string, visits: number}[], info: {keepalive: boolean}) => Promise<unknown>} options.send
 * @param {() => number} [options.now]
 * @param {number} [options.windowMs]
 * @param {number} [options.hideGapMs]
 * @param {(fn: () => void, ms: number) => unknown} [options.setTimer]
 * @param {(handle: unknown) => void} [options.clearTimer]
 */
export function createUsageBatcher({
  send,
  now = () => Date.now(),
  windowMs = WINDOW_MS,
  hideGapMs = HIDE_GAP_MS,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (handle) => clearTimeout(handle),
} = {}) {
  const counts = new Map();
  let timer = null;
  let lastSendAt = null;
  let inFlight = 0;

  const pendingPages = () => counts.size;

  function takeBatch() {
    const rows = [];
    for (const [page, visits] of counts) {
      if (rows.length >= MAX_PAGES_PER_BATCH) break;
      rows.push({ page, visits });
    }
    for (const row of rows) counts.delete(row.page);
    return rows;
  }

  function dispatch(keepalive, closing = false) {
    if ((inFlight && !closing) || counts.size === 0) return false;
    const rows = takeBatch();
    lastSendAt = now();
    inFlight += 1;
    let outcome;
    try {
      outcome = Promise.resolve(send(rows, { keepalive }));
    } catch {
      outcome = Promise.resolve();
    }
    // A failed batch is dropped: it is already out of memory and nothing asks for it again.
    outcome.catch(() => {}).finally(() => {
      inFlight -= 1;
    });
    return true;
  }

  function cancelTimer() {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  }

  function arm() {
    if (timer !== null || counts.size === 0) return;
    const wait = lastSendAt === null ? windowMs : Math.max(0, windowMs - (now() - lastSendAt));
    timer = setTimer(() => {
      timer = null;
      if (inFlight) {
        arm();
        return;
      }
      dispatch(false);
      // More than one batch of pages waiting: the rest goes in the next window, not now.
      arm();
    }, wait);
  }

  return {
    /** Count one visit to a page, by its plain name. Held in memory only. */
    visit(name) {
      const page = cleanPageName(name);
      if (!page) return;
      counts.set(page, (counts.get(page) ?? 0) + 1);
      arm();
    },

    /**
     * The tab was hidden: send what is held, once. Sooner than `hideGapMs` after the last send, it keeps
     * holding (the window timer sends it); a hide while a send is in flight does the same.
     */
    hidden() {
      if (counts.size === 0 || inFlight) return false;
      if (lastSendAt !== null && now() - lastSendAt < hideGapMs) return false;
      cancelTimer();
      const sent = dispatch(true);
      arm();
      return sent;
    },

    /**
     * The page is closing (#1667): send what is held now, with keepalive, even inside the gap or with a send in
     * flight, because the window timer will never run. One batch, as always; anything past it is lost.
     */
    closing() {
      if (counts.size === 0) return false;
      cancelTimer();
      const sent = dispatch(true, true);
      arm();
      return sent;
    },

    pendingPages,
    /** For tests and teardown. */
    stop() {
      cancelTimer();
      counts.clear();
    },
  };
}
