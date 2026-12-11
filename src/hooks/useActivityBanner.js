import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { manilaToday } from '../lib/manilaDate';
import { activityBannerState } from '../lib/activityBanner';
import { onActivityNotification } from '../lib/activityBannerSignal';

/** The clock only switches the text in the browser; it reads nothing. */
const TICK_MS = 15_000;
/** A notification or the tab coming back reads again, but not more often than this. */
export const REFETCH_GAP_MS = 3 * 60_000;

const DAY_MS = 86_400_000;
const MANILA_OFFSET_MS = 8 * 3_600_000;
/** Milliseconds from `at` to the next Manila midnight (Manila has no daylight saving). */
const msToManilaMidnight = (at) => DAY_MS - ((at + MANILA_OFFSET_MS) % DAY_MS);

const dismissKey = (userId) => `t3ck_dismissed_activity_banner:${userId}`;

function readDismissed(userId) {
  try {
    const list = JSON.parse(localStorage.getItem(dismissKey(userId)) ?? '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/**
 * Spec #1584 / #1594. One small read ("my approved Activities today") when the app opens, a new one
 * on an Activity notification, on the person's own filing, change or cancel, or when the tab comes back into
 * view (at most every few minutes: a signal inside that window is held to its end, never dropped), and once
 * a day when the Manila date turns, even in a tab nobody touches. The query is keyed outside the Activity
 * roots, so the shared change signal's refresh never reaches it.
 */
export function useActivityBanner(user) {
  const userId = user?.id;
  const queryClient = useQueryClient();
  const [now, setNow] = useState(() => Date.now());
  // Dismissals made in this session; anything older is read from the device once per person.
  const [made, setMade] = useState({});
  const dismissed = useMemo(() => made[userId] ?? (userId ? readDismissed(userId) : []), [made, userId]);

  const today = manilaToday(now);
  const queryKey = useMemo(() => ['my-activities-today', userId, today], [userId, today]);

  const { data: activities = [] } = useQuery({
    queryKey,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('my_activities_today');
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!userId,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });

  const hasAny = activities.length > 0;
  useEffect(() => {
    if (!hasAny) return undefined;
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [hasAny]);

  // The Manila day turning: an idle tab (no Activity today, so no clock tick) still moves to the new day's read.
  useEffect(() => {
    if (!userId) return undefined;
    const timer = setTimeout(() => setNow(Date.now()), msToManilaMidnight(Date.now()) + 1000);
    return () => clearTimeout(timer);
  }, [userId, today]);

  useEffect(() => {
    if (!userId) return undefined;
    let held = null;
    const read = () => {
      held = null;
      queryClient.invalidateQueries({ queryKey, exact: true });
    };
    // Inside the window (or while a read is running) the signal is held to the window's end: one read then
    // covers every signal that came in between.
    const refresh = () => {
      if (held) return;
      const state = queryClient.getQueryState(queryKey);
      const age = state?.dataUpdatedAt ? Date.now() - state.dataUpdatedAt : Infinity;
      const wait = state?.fetchStatus === 'fetching' ? REFETCH_GAP_MS : Math.max(0, REFETCH_GAP_MS - age);
      if (wait === 0) read();
      else held = setTimeout(read, wait);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        setNow(Date.now());
        refresh();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    const off = onActivityNotification(refresh);
    return () => {
      clearTimeout(held);
      document.removeEventListener('visibilitychange', onVisible);
      off();
    };
  }, [userId, queryClient, queryKey]);

  const dismiss = useCallback(
    (dayId) => {
      const next = [...new Set([...dismissed, dayId])];
      try {
        localStorage.setItem(dismissKey(userId), JSON.stringify(next));
      } catch {
        /* private mode: it stays dismissed until reload */
      }
      setMade((prev) => ({ ...prev, [userId]: next }));
    },
    [userId, dismissed],
  );

  const state = useMemo(() => activityBannerState(now, activities, dismissed), [now, activities, dismissed]);
  return { state, dismiss };
}
