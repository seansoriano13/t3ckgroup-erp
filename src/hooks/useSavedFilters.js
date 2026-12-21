import { useCallback, useState } from "react";
import { periodValue } from "../lib/period";

/** A plain-data copy, so a stored or compared snapshot never shares references with live state. */
const cloneFilters = (filters) => JSON.parse(JSON.stringify(filters));

/**
 * What a saved default holds in place of a date that was today's day, week, month or year when it was saved:
 * it means "the current one", so a default saved on "2026" opens on 2027 once the year turns, instead of
 * keeping last year's list. A date picked from another period stays that date.
 */
export const CURRENT_PERIOD = "@current";

/** The filters as stored: today's period becomes CURRENT_PERIOD. `period` names the timeframe and date keys. */
function toStored(filters, period, now = new Date()) {
  if (!period) return filters;
  const value = filters[period.value];
  const timeframe = filters[period.timeframe];
  if (!value || !timeframe || value === CURRENT_PERIOD) return filters;
  return value === periodValue(timeframe, now) ? { ...filters, [period.value]: CURRENT_PERIOD } : filters;
}

/** The stored filters as the page uses them: CURRENT_PERIOD becomes today's day, month or year. */
function fromStored(filters, period, now = new Date()) {
  if (!period || filters[period.value] !== CURRENT_PERIOD) return filters;
  return { ...filters, [period.value]: periodValue(filters[period.timeframe], now) };
}

/**
 * The stored snapshot over the page's defaults, or null when nothing is saved.
 * The defaults' keys are the filter set: a snapshot saved before a filter
 * existed, or one holding null, falls back to the default for that key.
 */
function readSavedDefault(storageKey, defaults, period) {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const stored = JSON.parse(raw);
    const merged = Object.fromEntries(
      Object.entries(defaults).map(([key, fallback]) => [key, stored[key] ?? fallback]),
    );
    // A default saved before CURRENT_PERIOD existed holds the date itself. One that is still today's period
    // was "now" when saved: keep it as the current period from here on, so it moves with the calendar.
    const current = toStored(merged, period);
    if (current !== merged && stored[period.value] !== CURRENT_PERIOD) {
      localStorage.setItem(storageKey, JSON.stringify({ ...stored, [period.value]: CURRENT_PERIOD }));
    }
    return current;
  } catch {
    return null;
  }
}

/**
 * "Save my current filters as my default for this page" (issue #205). Same
 * mechanism as the sidebar's remembered accordion state (ADR 0001): a
 * per-user, per-page localStorage key, read once at mount and written only
 * when the user explicitly saves or clears it — never on every filter change,
 * or the page would silently redefine "default" out from under them.
 *
 * `period` (`{ timeframe, value }`, the keys of a PeriodFilter's timeframe and date) saves a date that is
 * today's day, week, month or year as "the current one", so the default follows the calendar.
 */
export function useSavedFilters(pageKey, userId, defaults, { period = null } = {}) {
  const storageKey = `erp_saved_filters_${pageKey}_${userId}`;

  // The stored snapshot itself (not just a flag), so the page can tell whether
  // the live filters have drifted from it and offer "Update default".
  const [savedDefault, setSavedDefault] = useState(() => readSavedDefault(storageKey, defaults, period));
  const [initial] = useState(() => (savedDefault ? fromStored(savedDefault, period) : defaults));

  const saveDefault = useCallback(
    (currentFilters) => {
      try {
        const stored = toStored(cloneFilters(currentFilters), period);
        localStorage.setItem(storageKey, JSON.stringify(stored));
        setSavedDefault(stored);
      } catch {
        /* ignore */
      }
    },
    // `period` is a fixed pair of keys per page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [storageKey],
  );

  const clearDefault = useCallback(() => {
    try {
      localStorage.removeItem(storageKey);
      setSavedDefault(null);
    } catch {
      /* ignore */
    }
  }, [storageKey]);

  /** True when the live filters no longer match the saved default. */
  const isDirty = (currentFilters) => {
    if (!savedDefault) return false;
    const live = toStored(cloneFilters(currentFilters), period);
    return Object.keys(savedDefault).some(
      (key) => JSON.stringify(live[key]) !== JSON.stringify(savedDefault[key]),
    );
  };

  return { initial, hasSavedDefault: savedDefault !== null, saveDefault, clearDefault, isDirty };
}
