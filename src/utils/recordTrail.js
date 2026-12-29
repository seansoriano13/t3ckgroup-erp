// ADR 0068: a record opened from a record replaces it, with a way Back. The browser history is the
// one truth: the second record's entry carries `state.recordFrom = { name, page, key, id, steps }` (the
// first record's name, the page under it, its history entry and identity, and how many entries Back
// goes), and Back is the browser's own. RecordTrail (components/record) watches the address.
import { RECORD_LINK_PARAM, RECORD_VIEW_PARAM, recordKeyToItem, withRecord } from "./recordLink";

// The pages that are a record window over their list, with that list.
const RECORD_PAGES = [
  [/^\/purchasing\/ipas\/(?!settings$)[^/]+$/, "/purchasing/ipas"],
  [/^\/purchasing\/transmittals\/(?!new$)[^/]+$/, "/purchasing/transmittals"],
  [/^\/purchasing\/packing-lists\/[^/]+$/, "/purchasing/packing-lists"],
  [/^\/purchasing\/pms\/[^/]+$/, "/purchasing/dashboard"],
  [/^\/purchasing\/accreditations\/[^/]+$/, "/purchasing/accreditations"],
  [/^\/costing-matrix\/[^/]+$/, "/costing-matrix"],
  [/^\/technical\/[^/]+$/, "/technical"],
  [/^\/finance\/opex\/[^/]+$/, "/finance/opex"],
];
// Params that hold the open record of a list page: a Commission Release (`?release=` / `?line=`), a
// Purchase Request (`?request=`) and the slide-overs. The first one present names the record.
const RECORD_PARAMS = ["release", "line", "request", "record", "conditions", "entry", "sor", "item"];
// What a record keeps in the address besides itself: a release's chosen group of lines.
const RECORD_TAB_PARAMS = ["lines"];
/** Everything a Commission Release writes in the address; closing one drops them all. */
export const RELEASE_PARAMS = ["release", "line", ...RECORD_TAB_PARAMS];

const listOf = (pathname) => RECORD_PAGES.find(([re]) => re.test(pathname))?.[1] ?? null;
const openKey = (params) => {
  const key = params.get(RECORD_LINK_PARAM);
  // On the IPAS page `?open=` names a section, which is not a record.
  return recordKeyToItem(key) ? key : null;
};

/**
 * Whether `?open=` names a record. A slide-over still named beside it reads as shut at once: the router
 * takes a moment to drop its param, and for that moment there would be two windows.
 */
export const hasOpenRecord = (params) => Boolean(openKey(params));

/** Which record an address shows, or null. The same record on another tab gives the same answer. */
export function recordIdentity({ pathname, search }) {
  const params = new URLSearchParams(search);
  const key = openKey(params);
  if (listOf(pathname)) return key ? `${pathname}|${key}` : pathname;
  if (key) return key;
  const param = RECORD_PARAMS.find((name) => params.get(name));
  return param ? `${param}=${params.get(param)}` : null;
}

function withoutRecordParams(search) {
  const params = new URLSearchParams(search);
  const hadOpen = openKey(params);
  for (const name of [...RECORD_PARAMS, ...RECORD_TAB_PARAMS]) params.delete(name);
  if (!hadOpen) return params;
  return withRecord(params, null);
}

const toPath = (pathname, params) => {
  const query = params.toString().replace(/%3A/gi, ":");
  return query ? `${pathname}?${query}` : pathname;
};

/** The page a record window sits on: where closing it lands. */
export function pageUnder({ pathname, search }) {
  const list = listOf(pathname);
  return list ?? toPath(pathname, withoutRecordParams(search));
}

/**
 * An `?open=` record written over another record's own address (`/purchasing/ipas/1?open=task:2`)
 * would put two windows on screen: this is the address without the first one, else null.
 */
export function unstacked(location) {
  const params = new URLSearchParams(location.search);
  const key = openKey(params);
  if (!key) return null;
  const list = listOf(location.pathname);
  if (!list && !RECORD_PARAMS.some((name) => params.get(name))) return null;
  const view = params.get(RECORD_VIEW_PARAM);
  const base = list ? new URLSearchParams() : withoutRecordParams(location.search);
  return toPath(list ?? location.pathname, withRecord(base, key, view));
}

/**
 * Where closing the second record still has to go: its `?open=` was written over another page than the
 * one under the first record, else null. An open chat comes along.
 */
export function pageAfterClose(location, page) {
  const chat = new URLSearchParams(location.search).get("chat");
  const under = new URL(pageUnder(location), "http://app");
  const wanted = new URL(page, "http://app");
  under.searchParams.delete("chat");
  wanted.searchParams.delete("chat");
  if (under.pathname + under.search === wanted.pathname + wanted.search) return null;
  if (chat) wanted.searchParams.set("chat", chat);
  return toPath(wanted.pathname, wanted.searchParams);
}

// What became of history entries that were rewritten in place (a tab change, a close).
const rewritten = new Map();
export const noteRewritten = (from, key, id) => rewritten.set(from, { key, id });
export const forgetRewritten = () => rewritten.clear();
/** Whether the entry a record was opened from still shows it: closing it rewrites that entry. */
export function stillBehind({ key, id }) {
  let now;
  while (rewritten.has(key)) {
    now = rewritten.get(key);
    key = now.key;
  }
  return !now || now.id === id;
}

// The name of the record window seen on each history entry, noted by the window itself.
const names = new Map();
export const noteRecordName = (entryKey, name) => names.set(entryKey, name);
export const recordNameAt = (entryKey) => names.get(entryKey) ?? null;

// Unsaved work held by the windows on screen, as the question that asks about it.
const unsaved = new Map();
const listeners = new Set();
let current = null;
function publish() {
  current = [...unsaved.values()].at(-1) ?? null;
  listeners.forEach((listener) => listener());
}
export function holdUnsaved(question) {
  const token = Symbol(question);
  unsaved.set(token, question);
  publish();
  return () => {
    unsaved.delete(token);
    publish();
  };
}
export const unsavedWork = () => current;
export const watchUnsaved = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
