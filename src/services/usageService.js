import { supabase } from "../lib/supabase";
import { createUsageBatcher } from "../lib/usageBatcher";
import { routeLabel } from "../lib/routeTitle";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

// ── Reading (Super Admin) ─────────────────────────────────────────────────────

/**
 * The Usage tab's read: active people per day, the most used pages and each person's last time online,
 * counted in the database for a range of up to 90 Manila days (`YYYY-MM-DD`). One call, no row cap.
 */
export async function getUsageOverview({ from, to }) {
  const { data, error } = await supabase.rpc("usage_overview", { p_from: from, p_to: to });
  if (error) throw error;
  return {
    days: Array.isArray(data?.days) ? data.days : [],
    pages: Array.isArray(data?.pages) ? data.pages : [],
    people: Array.isArray(data?.people) ? data.people : [],
  };
}

/**
 * "Actions per module": how many rows each module's log tables gained per Manila day, counted in the
 * database for a range of up to 90 days. Returns `{ modules, counts }`: every module name in display order,
 * and `{ module, day, actions }` for each day that had actions.
 */
export async function getModuleActions({ from, to }) {
  const { data, error } = await supabase.rpc("usage_module_actions", { p_from: from, p_to: to });
  if (error) throw error;
  return {
    modules: Array.isArray(data?.modules) ? data.modules : [],
    counts: Array.isArray(data?.counts) ? data.counts : [],
  };
}

export const usageService = { getUsageOverview, getModuleActions };

// ── Recording (everyone) ──────────────────────────────────────────────────────

// The signed-in user's token, kept here so the send on tab close needs no awaiting: a request begun while
// the page is going away has to be started right then.
let token = null;
let authWatching = false;

async function refreshToken() {
  try {
    const { data } = await supabase.auth.getSession();
    token = data?.session?.access_token ?? null;
  } catch {
    token = null;
  }
  return token;
}

function watchAuth() {
  if (authWatching) return;
  authWatching = true;
  supabase.auth.onAuthStateChange((_event, session) => {
    token = session?.access_token ?? null;
  });
}

/**
 * One batch to record_page_visits. A plain fetch, not the shared client call: that one retries a failed
 * request, and a failed batch is dropped here. `keepalive` lets the request finish after the tab closes.
 * Always resolves or rejects once; nothing here retries.
 */
async function sendVisits(rows, { keepalive }) {
  if (!supabaseUrl || !supabaseKey) return;
  const bearer = keepalive ? token : await refreshToken();
  if (!bearer) return;
  const res = await fetch(`${supabaseUrl}/rest/v1/rpc/record_page_visits`, {
    method: "POST",
    keepalive,
    headers: {
      "Content-Type": "application/json",
      apikey: supabaseKey,
      Authorization: `Bearer ${bearer}`,
    },
    body: JSON.stringify({ p_visits: rows }),
  });
  // #1667: a refused batch (an expired token, a 4xx or 5xx) counts as failed, not as sent.
  if (!res.ok) throw new Error(`record_page_visits: ${res.status}`);
}

let batcher = null;

function getBatcher() {
  if (batcher) return batcher;
  batcher = createUsageBatcher({ send: sendVisits });
  return batcher;
}

/**
 * Start tracking for the signed-in user. Returns `{ visit(pathname), stop() }`. A visit is recorded by the
 * page's plain name (the same name the browser tab title is built from), never by its address.
 */
export function startUsageTracking() {
  const tracker = getBatcher();
  watchAuth();
  refreshToken();

  // #1667: back on the tab, take a fresh token, so the send on close does not use one that ran out while hidden.
  const onHide = () => {
    if (document.visibilityState === "hidden") tracker.hidden();
    else refreshToken();
  };
  // Closing: the window timer will never run, so what is held goes now, gap or not.
  const onPageHide = () => tracker.closing();
  document.addEventListener("visibilitychange", onHide);
  window.addEventListener("pagehide", onPageHide);

  return {
    visit(pathname) {
      tracker.visit(routeLabel(pathname));
    },
    stop() {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
      // Signed out: what is still held must not be counted for the next person on this tab.
      tracker.stop();
    },
  };
}

/** Test-only: forget the shared batcher. */
export function resetUsageTrackingForTests() {
  batcher?.stop();
  batcher = null;
  token = null;
}
