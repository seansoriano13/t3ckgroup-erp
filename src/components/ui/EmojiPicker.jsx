import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Smile } from "lucide-react";
import { cn } from "@/lib/utils";

const EMOJI_CATEGORIES = [
  {
    label: "Smileys",
    icon: "😀",
    emojis: ["😀", "😁", "😂", "🤣", "😊", "😇", "🙂", "🙃", "😉", "😍", "🥰", "😘", "😜", "🤪", "😎", "🤩", "🥳", "😏", "😅", "😢", "😭", "😡", "🤯", "😱", "🥺", "😴", "🤔", "🙄", "😬", "😷", "🤗", "🤭"],
  },
  {
    label: "Gestures",
    icon: "👍",
    emojis: ["👍", "👎", "👏", "🙌", "🙏", "💪", "🤝", "👋", "✌️", "🤞", "👌", "🤙", "💯", "🔥", "✨", "🎉", "🎊", "💥", "👀", "🫡"],
  },
  {
    label: "Hearts",
    icon: "❤️",
    emojis: ["❤️", "🧡", "💛", "💚", "💙", "💜", "🖤", "🤍", "🤎", "💕", "💞", "💓", "💗", "💖", "💘", "💝"],
  },
  {
    label: "Animals",
    icon: "🐶",
    emojis: ["🐶", "🐱", "🐭", "🐹", "🐰", "🦊", "🐻", "🐼", "🐨", "🐯", "🦁", "🐮", "🐷", "🐸", "🐵", "🐔", "🐧", "🐦", "🐤", "🦄"],
  },
  {
    label: "Food",
    icon: "🍕",
    emojis: ["🍎", "🍊", "🍋", "🍉", "🍇", "🍓", "🍕", "🍔", "🍟", "🌮", "🍣", "🍩", "🍪", "🎂", "☕", "🍺", "🍻", "🥂", "🍫", "🍿"],
  },
  {
    label: "Objects",
    icon: "🎯",
    emojis: ["🎯", "🚀", "⭐", "🌟", "💡", "📌", "📎", "✅", "❌", "⚠️", "🔔", "🎁", "🏆", "📅", "⏰", "💰", "📈", "📉", "🔒", "🔑"],
  },
];

const RECENTS_KEY = "chat_recent_emojis";

/**
 * A small hover/tap emoji picker button + popup grid, in the spirit of
 * Messenger's composer emoji button. `onSelect` receives the raw emoji
 * character; the caller decides how/where to insert it into the message.
 */
export default function EmojiPicker({ onSelect, className, align = "start", disabled }) {
  const [open, setOpen] = useState(false);
  const [activeCategory, setActiveCategory] = useState(0);
  const [recents, setRecents] = useState(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(RECENTS_KEY) || "[]");
      return Array.isArray(stored) ? stored : [];
    } catch {
      return [];
    }
  });
  const containerRef = useRef(null);
  const popRef = useRef(null);
  // Only what the markup depends on. The position itself is written straight to
  // the element, so a scroll never re-renders the picker (#1810).
  const [pos, setPos] = useState(null); // { below }
  const frameRef = useRef(0);
  const [host, setHost] = useState(null);

  // Place the popup next to the button, inside the nearest dialog (or body),
  // flipping below when there is no room above and clamping to the edges so a
  // modal parent never clips it.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const btn = containerRef.current;
      const pop = popRef.current;
      if (!btn) return;
      const host = btn.closest('[role="dialog"]') || document.body;
      const isBody = host === document.body;
      const b = btn.getBoundingClientRect();
      const h = isBody
        ? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
        : host.getBoundingClientRect();
      const offX = isBody ? window.scrollX : host.scrollLeft - h.left;
      const offY = isBody ? window.scrollY : host.scrollTop - h.top;
      const w = pop?.offsetWidth || 264;
      const ht = pop?.offsetHeight || 240;
      const gap = 6, pad = 8;
      let left = align === "end" ? b.right - w : b.left;
      left = Math.max(h.left + pad, Math.min(left, h.right - w - pad));
      let top = b.top - ht - gap;
      if (top < h.top + pad) {
        const below = b.bottom + gap;
        top = below + ht <= h.bottom - pad ? below : Math.max(h.top + pad, h.bottom - ht - pad);
      }
      if (pop) {
        pop.style.transform = `translate(${Math.round(left + offX)}px, ${Math.round(top + offY)}px)`;
      }
      const below = top > b.top;
      setPos((prev) => (prev && prev.below === below ? prev : { below }));
    };
    place();
    const raf = requestAnimationFrame(place);
    // At most one position update per animation frame.
    const schedule = () => {
      if (frameRef.current) return;
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = 0;
        place();
      });
    };
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    return () => {
      cancelAnimationFrame(raf);
      cancelAnimationFrame(frameRef.current);
      frameRef.current = 0;
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
    };
  }, [open, align]);

  useEffect(() => {
    if (!open) return;
    const handleClick = (e) => {
      if (
        containerRef.current && !containerRef.current.contains(e.target) &&
        !(popRef.current && popRef.current.contains(e.target))
      ) {
        setOpen(false);
      }
    };
    const handleKey = (e) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  const pick = (emoji) => {
    onSelect(emoji);
    setRecents((prev) => {
      const next = [emoji, ...prev.filter((e) => e !== emoji)].slice(0, 16);
      try {
        localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
      } catch {
        // ignore quota errors
      }
      return next;
    });
  };

  return (
    <div className={cn("relative", className)} ref={containerRef}>
      <button
        type="button"
        onClick={(e) => {
          setHost(e.currentTarget.closest('[role="dialog"]') || document.body);
          setOpen((v) => !v);
        }}
        disabled={disabled}
        title="Add emoji"
        className="text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40"
      >
        <Smile size={16} />
      </button>

      {open && host && createPortal(
          <div
            ref={popRef}
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              visibility: pos ? "visible" : "hidden",
              pointerEvents: "auto",
            }}
            className="z-popover w-[264px] max-w-[calc(100vw-16px)]"
          >
          {/* The positioning transform is on the element above; the entrance keyframe runs here. */}
          <div
            className={cn(
              "popover-enter w-full rounded-xl border border-border bg-popover shadow-2xl overflow-hidden",
              !pos?.below && "popover-enter-up",
            )}
            style={{ "--popover-origin": `${pos?.below ? "top" : "bottom"} ${align === "end" ? "right" : "left"}` }}
          >
          <div className="flex items-center gap-0.5 border-b border-border p-1.5 overflow-x-auto custom-scrollbar">
            {EMOJI_CATEGORIES.map((cat, i) => (
              <button
                key={cat.label}
                type="button"
                onClick={() => setActiveCategory(i)}
                title={cat.label}
                className={cn(
                  "shrink-0 w-7 h-7 rounded-lg flex items-center justify-center text-sm transition-colors",
                  activeCategory === i ? "bg-muted" : "hover:bg-muted/60",
                )}
              >
                {cat.icon}
              </button>
            ))}
          </div>

          <div className="max-h-[180px] overflow-y-auto custom-scrollbar p-2">
            {recents.length > 0 && (
              <div className="mb-2">
                <p className="text-[9px] font-bold text-muted-foreground uppercase tracking-wider px-1 mb-1">
                  Recent
                </p>
                <div className="grid grid-cols-8 gap-0.5">
                  {recents.map((emoji, i) => (
                    <button
                      key={`recent-${i}`}
                      type="button"
                      onClick={() => pick(emoji)}
                      className="w-7 h-7 rounded-lg flex items-center justify-center text-lg hover:bg-muted transition-colors"
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="grid grid-cols-8 gap-0.5">
              {EMOJI_CATEGORIES[activeCategory].emojis.map((emoji, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => pick(emoji)}
                  className="w-7 h-7 rounded-lg flex items-center justify-center text-lg hover:bg-muted transition-colors"
                >
                  {emoji}
                </button>
              ))}
            </div>
          </div>
          </div>
        </div>,
        host,
      )}
    </div>
  );
}
