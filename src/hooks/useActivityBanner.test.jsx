import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { createTestQueryClient } from '@/test/support.jsx';
import { supabase } from '@/lib/supabase';
import { signalActivityNotification } from '@/lib/activityBannerSignal';
import { REFETCH_GAP_MS, useActivityBanner } from './useActivityBanner';

/** #1584 review: a signal inside the throttle window is held to its end, and an idle tab follows the Manila day. */
const MIN = 60_000;
const user = { id: 'u1' };

const wrapper = () => {
  const client = createTestQueryClient();
  return ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
};

describe('useActivityBanner reads', () => {
  let rpc;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(new Date('2031-03-10T02:00:00Z')); // 10:00 Manila
    localStorage.clear();
    rpc = vi.spyOn(supabase, 'rpc').mockResolvedValue({ data: [], error: null });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('holds a signal that comes inside the window to the end of the window, once', async () => {
    renderHook(() => useActivityBanner(user), { wrapper: wrapper() });
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(rpc).toHaveBeenCalledTimes(1);

    await act(() => vi.advanceTimersByTimeAsync(MIN));
    act(() => signalActivityNotification());
    act(() => signalActivityNotification());
    await act(() => vi.advanceTimersByTimeAsync(MIN));
    expect(rpc).toHaveBeenCalledTimes(1); // still inside the window: held, not read

    await act(() => vi.advanceTimersByTimeAsync(REFETCH_GAP_MS));
    expect(rpc).toHaveBeenCalledTimes(2); // read at the end of the window, once for both signals
  });

  it('reads at once when the last read is older than the window', async () => {
    renderHook(() => useActivityBanner(user), { wrapper: wrapper() });
    await act(() => vi.advanceTimersByTimeAsync(REFETCH_GAP_MS + MIN));
    act(() => signalActivityNotification());
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('moves to the new Manila day in a tab nobody touches', async () => {
    vi.setSystemTime(new Date('2031-03-10T15:55:00Z')); // 23:55 Manila
    renderHook(() => useActivityBanner(user), { wrapper: wrapper() });
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(rpc).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(6 * MIN)); // past Manila midnight
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});
