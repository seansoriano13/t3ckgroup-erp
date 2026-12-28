import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { memoService } from "../services/memoService";

/** How often the pinned or ended split is looked at again, so a pin that ends flips without a reload. */
const TICK_MS = 30 * 1000;

/**
 * The Memos this person still has to sign (spec #1580, #1585), split by the pin:
 * `pinned` (the banner, newest first) and `ended` (the reminder only).
 * Shares the Memos page's query key, so signing there (which invalidates ["memos"]) removes
 * the Memo from the banner, reminder and menu count at once.
 * `isCounted` is false until the list has arrived, while `count` still reads zero.
 */
export function useMemosToSign(user) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const { data: memos = [], isSuccess } = useQuery({
    queryKey: ["memos", user?.id],
    queryFn: () => memoService.list(user?.id),
    enabled: !!user?.id,
  });

  return useMemo(() => {
    const toSign = memos.filter((m) => m.toSign);
    const isPinned = (m) => !!m.pinned_until && new Date(m.pinned_until).getTime() > now;
    const newestFirst = (a, b) => new Date(b.posted_at) - new Date(a.posted_at);
    const pinned = toSign.filter(isPinned).sort(newestFirst);
    const ended = toSign.filter((m) => !isPinned(m)).sort(newestFirst);
    return { pinned, ended, count: toSign.length, isCounted: !user?.id || isSuccess };
  }, [memos, now, user?.id, isSuccess]);
}
