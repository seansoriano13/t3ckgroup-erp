import { getFilteredNavigationGroups } from "@/constants/navigation";

// What's New is filtered by the side menu's own checks (spec #1000, E2): a
// release entry may list `modules`, and the popup opens only when one of them
// is something the person can open. A module is a menu group key
// ("purchasing") or a menu entry key ("purchasing.canvasses"). An entry with
// no `modules` is for everyone.
export function entryTouchesUser(entry, user) {
  return touches(entry, openableModules(user));
}

/** The keys of the menu groups and entries that this person can open. */
export function openableModules(user) {
  const openable = new Set();
  for (const group of getFilteredNavigationGroups(user)) {
    openable.add(group.key);
    for (const link of group.links) if (link.key) openable.add(link.key);
  }
  return openable;
}

function touches(entry, openable) {
  const modules = entry?.modules;
  if (!Array.isArray(modules) || modules.length === 0) return true;
  return modules.some((m) => openable.has(m));
}

/** The most entries What's New lists at once. */
export const WHATS_NEW_LIMIT = 10;

/** Compares "1.24.8"-style versions: below 0 when `a` is older than `b`, 0 when equal. */
export function compareVersions(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff) return diff;
  }
  return 0;
}

/** The newer of two versions; either may be missing. */
export function newerVersion(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  return compareVersions(a, b) >= 0 ? a : b;
}

/**
 * What the popup lists by itself, newest first: every entry newer than the last
 * version this person saw that touches them, at most `limit`, and how many
 * older ones were left out. An account that has seen no version yet gets only
 * the newest entry, and only if it touches them, so a new account is not shown
 * the whole history.
 */
export function unseenEntries(list, lastSeen, user, limit = WHATS_NEW_LIMIT) {
  const newer = lastSeen ? list.filter((e) => compareVersions(e.version, lastSeen) > 0) : list.slice(0, 1);
  const openable = openableModules(user);
  const touching = newer.filter((e) => touches(e, openable));
  return { entries: touching.slice(0, limit), older: Math.max(0, touching.length - limit) };
}

/** What Settings' What's New button lists: the newest entries this person can open. */
export function latestEntries(list, user, limit = WHATS_NEW_LIMIT) {
  const openable = openableModules(user);
  const entries = [];
  for (const entry of list) {
    if (entries.length === limit) break;
    if (touches(entry, openable)) entries.push(entry);
  }
  return entries.length ? entries : list.slice(0, 1);
}

// A release the popup skipped is marked seen, but Release Notes keeps a dot
// until the person opens it. Per person, per browser, like the dismissed key.
export const CHANGELOG_UNREAD_EVENT = "changelog-unread-changed";
const unreadKey = (userId) => `changelog_unread_${userId}`;

export function getUnreadVersion(userId) {
  try {
    return localStorage.getItem(unreadKey(userId));
  } catch {
    return null;
  }
}

export function setUnreadVersion(userId, version) {
  try {
    if (version) localStorage.setItem(unreadKey(userId), version);
    else localStorage.removeItem(unreadKey(userId));
  } catch {
    /* storage can be blocked; the dot is a convenience */
  }
  window.dispatchEvent(new Event(CHANGELOG_UNREAD_EVENT));
}
