import { scrollToGently } from "@/utils/scroll";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown } from "lucide-react";
import toast from "react-hot-toast";
import Spinner from "@/components/ui/Spinner";
import { cn } from "@/lib/utils";
import { ChatJumpContext, CHAT_MESSAGE_ATTR, MAX_JUMP_PAGES } from "@/lib/chatJump";

const NEAR_BOTTOM_PX = 80;
const HIGHLIGHT_MS = 1600;
const MISSING_MESSAGE = "The original message is no longer in this chat.";

const prefersReducedMotion = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function findMessage(root, id) {
  if (!root) return null;
  const key = String(id);
  for (const node of root.querySelectorAll(`[${CHAT_MESSAGE_ATTR}]`)) {
    if (node.getAttribute(CHAT_MESSAGE_ATTR) === key) return node;
  }
  return null;
}

// Centres `el` in the Chat (only the Chat scrolls, not the page) and flashes it.
function revealMessage(root, el, highlight) {
  const offset = el.getBoundingClientRect().top - root.getBoundingClientRect().top;
  const top = Math.max(0, root.scrollTop + offset - (root.clientHeight - el.offsetHeight) / 2);
  if (typeof root.scrollTo === "function") {
    root.scrollTo({ top, behavior: prefersReducedMotion() ? "auto" : "smooth" });
  } else {
    root.scrollTop = top;
  }

  clearTimeout(highlight.timer);
  highlight.el?.removeAttribute("data-chat-highlight");
  // Restart the flash when the same Message is jumped to twice in a row.
  void el.offsetWidth;
  el.setAttribute("data-chat-highlight", "");
  highlight.el = el;
  highlight.timer = setTimeout(() => {
    el.removeAttribute("data-chat-highlight");
    if (highlight.el === el) highlight.el = null;
  }, HIGHLIGHT_MS);
}

/**
 * The scrolling body of a Chat that loads older Messages as you reach the top.
 *
 * - First load lands on the newest Message.
 * - Older Messages arriving above keep what you were reading where it was.
 * - A new Message jumps you down if you sent it or were already at the bottom;
 *   otherwise it waits behind a "New messages" pill.
 *
 * - A reply's quote can jump to the Message it quotes: the Chat scrolls to it,
 *   loading older Messages until it is found, and flashes it. Each Message's
 *   row carries `data-chat-message-id` so the jump can find it.
 *
 * `firstKey`/`lastKey` are the ids of the oldest/newest loaded Message.
 */
export default function ChatScroller({
  firstKey,
  lastKey,
  lastIsMine = false,
  hasMore = false,
  isFetchingMore = false,
  onLoadMore,
  className = "",
  scrollClassName = "px-4 py-3",
  scrollStyle,
  children,
}) {
  const scrollRef = useRef(null);
  const topRef = useRef(null);
  const atBottom = useRef(true);
  const prev = useRef({ firstKey: null, lastKey: null, height: 0 });
  const [showPill, setShowPill] = useState(false);

  // A jump that is still loading older pages to find its Message.
  const pendingJump = useRef(null);
  const highlight = useRef({ el: null, timer: null });
  const latest = useRef({ hasMore, isFetchingMore, onLoadMore });
  useLayoutEffect(() => {
    latest.current = { hasMore, isFetchingMore, onLoadMore };
  }, [hasMore, isFetchingMore, onLoadMore]);

  useEffect(() => {
    const h = highlight.current;
    return () => clearTimeout(h.timer);
  }, []);

  // Finds the pending jump's Message, or asks for one more older page.
  const continueJump = useCallback(() => {
    const job = pendingJump.current;
    if (!job) return;
    const root = scrollRef.current;
    const el = findMessage(root, job.id);
    if (el) {
      pendingJump.current = null;
      revealMessage(root, el, highlight.current);
      return;
    }
    const { hasMore: more, isFetchingMore: fetching, onLoadMore: load } = latest.current;
    if (fetching) return; // tried again once that page lands
    if (more && load && job.pagesLeft > 0) {
      job.pagesLeft -= 1;
      load();
      return;
    }
    pendingJump.current = null;
    toast(MISSING_MESSAGE);
  }, []);

  const jumpTo = useCallback(
    (id) => {
      if (id == null) return;
      pendingJump.current = { id, pagesLeft: MAX_JUMP_PAGES };
      continueJump();
    },
    [continueJump],
  );

  useEffect(() => {
    if (pendingJump.current) continueJump();
  }, [firstKey, hasMore, isFetchingMore, continueJump]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const before = prev.current;
    if (lastKey != null) {
      if (before.lastKey == null) {
        el.scrollTop = el.scrollHeight;
      } else if (firstKey !== before.firstKey && lastKey === before.lastKey) {
        el.scrollTop += el.scrollHeight - before.height;
      } else if (lastKey !== before.lastKey) {
        if (lastIsMine || atBottom.current) {
          el.scrollTop = el.scrollHeight;
          // eslint-disable-next-line react-hooks/set-state-in-effect -- layout-time scroll position decides the pill
          setShowPill(false);
        } else {
          setShowPill(true);
        }
      }
    }
    prev.current = { firstKey, lastKey, height: el.scrollHeight };
  }, [firstKey, lastKey, lastIsMine]);

  useEffect(() => {
    const root = scrollRef.current;
    const top = topRef.current;
    if (!root || !top || !hasMore || isFetchingMore || !onLoadMore) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) onLoadMore();
      },
      { root, rootMargin: "120px 0px 0px 0px" },
    );
    observer.observe(top);
    return () => observer.disconnect();
  }, [hasMore, isFetchingMore, onLoadMore, firstKey]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    if (atBottom.current) setShowPill(false);
  };

  const jumpToNewest = () => {
    const el = scrollRef.current;
    if (el) scrollToGently(el, { top: el.scrollHeight });
  };

  return (
    <div className={cn("relative flex min-h-0 flex-1 flex-col", className)}>
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        style={scrollStyle}
        className={cn("min-h-0 flex-1 overflow-y-auto custom-scrollbar", scrollClassName)}
      >
        <div ref={topRef} aria-hidden="true" className="h-px" />
        {isFetchingMore && (
          <div className="flex justify-center py-2">
            <Spinner size="sm" />
          </div>
        )}
        <ChatJumpContext.Provider value={jumpTo}>{children}</ChatJumpContext.Provider>
      </div>
      {showPill && (
        <button
          type="button"
          onClick={jumpToNewest}
          className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full border border-border bg-popover px-3 py-1 text-[11px] font-semibold text-foreground shadow-md"
        >
          New messages <ArrowDown size={12} />
        </button>
      )}
    </div>
  );
}
