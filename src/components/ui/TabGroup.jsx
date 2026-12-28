/**
 * TabGroup — Unified reusable tab bar component.
 *
 * Props:
 *  tabs       - array of strings OR { value, label, icon?, badge?, hint?, beta? } objects.
 *               `hint` is shown on hover only, for detail too long for the label.
 *               `beta` puts the Beta tag after the label ("(Beta)" in the phone Select).
 *  activeTab  - currently active value (string)
 *  onChange   - (value: string) => void
 *  label      - optional accessible name for the strip (not shown)
 *  variant    - "pill" | "primary" | "underline"  (default: "pill")
 *  size       - "xs" | "sm" | "md"                (default: "sm")
 *               xs is for dense panels that must fit 5+ labels without
 *               scrolling — the wrapper hides its scrollbar, so a clipped
 *               tab is invisible rather than merely cut off.
 *  className  - optional extra class on the wrapper
 *  selectOnPhone
 *             - on phones show any variant as one named Select (the open
 *               tab's label) instead of a strip of icons. `label` names it
 *               ("Section" when none is given).
 *  labelClassName
 *             - optional extra class on each label span. Pass a responsive
 *               "hidden sm:inline" to collapse a strip to icons on narrow
 *               screens; the button keeps its accessible name either way.
 *
 * On phones (below 768px) an underline group with more than four tabs
 * renders as a Select ("Section"); other groups scroll sideways. A side with
 * more tabs behind it gets an edge fade and an arrow button that scrolls to
 * them. The arrows sit over the strip, so its height never changes.
 *
 * Variants:
 *  pill      → bg-muted wrapper, bg-card active (group / approvals / broadcast)
 *  primary   → bg-card+border wrapper, bg-primary active (tasks, HR management)
 *  underline → no wrapper bg, border-b-2 active (notification drawer)
 */

import { cn } from "@/lib/utils";
// eslint-disable-next-line no-unused-vars
import { motion, AnimatePresence } from "framer-motion";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "./button";
import { SelectField } from "./SelectField";
import BetaTag, { BETA_HOVER_PLAIN } from "./BetaTag";
import { useIsPhone } from "@/hooks/useScreenBand";

// Wider than an arrow, so a label dies out before it reaches one.
const FADE = 40;

export default function TabGroup({
  tabs = [],
  activeTab,
  onChange,
  label: groupLabel,
  variant = "pill",
  size = "sm",
  fullWidth = false,
  selectOnPhone = false,
  className,
  labelClassName,
  id,
}) {
  const generatedId = useId();
  const groupId = id || generatedId;

  const normalised = tabs.map((t) =>
    typeof t === "string" ? { value: t, label: t } : t,
  );

  // On phones an underline strip with more than four tabs is a Select.
  const phone = useIsPhone();
  const asSelect = phone && (selectOnPhone || (variant === "underline" && normalised.length > 4));

  const scrollerRef = useRef(null);
  const [fade, setFade] = useState({ left: false, right: false });
  // The tab the keyboard last moved to. While it is the active one, its indicator
  // jumps instead of gliding. A click sets it back to null.
  const [keyNavTo, setKeyNavTo] = useState(null);

  // Edge fade shows only on a side that has more tabs hidden behind it.
  const measure = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setFade((f) => (f.left === left && f.right === right ? f : { left, right }));
  }, []);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return undefined;
    measure();
    window.addEventListener("resize", measure);
    let ro;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(measure);
      ro.observe(el);
    }
    // Labels and badges change width without the strip itself resizing.
    let mo;
    if (typeof MutationObserver !== "undefined") {
      mo = new MutationObserver(measure);
      mo.observe(el, { childList: true, subtree: true, characterData: true });
    }
    return () => {
      window.removeEventListener("resize", measure);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [measure, tabs.length]);

  // Keep the active tab visible inside the strip (not the page) when it changes.
  useEffect(() => {
    const el = scrollerRef.current;
    const tab = el?.querySelector('[role="tab"][aria-selected="true"]');
    if (!el || !tab) return;
    const pad = FADE + 4;
    const left = tab.offsetLeft - el.offsetLeft;
    const right = left + tab.offsetWidth;
    if (left - pad < el.scrollLeft) {
      el.scrollLeft = Math.max(0, left - pad);
    } else if (right + pad > el.scrollLeft + el.clientWidth) {
      el.scrollLeft = right + pad - el.clientWidth;
    }
    measure();
  }, [activeTab, measure]);

  const mask =
    fade.left || fade.right
      ? `linear-gradient(to right, ${fade.left ? "transparent" : "#000"}, #000 ${FADE}px, #000 calc(100% - ${FADE}px), ${fade.right ? "transparent" : "#000"})`
      : undefined;

  const scrollByPage = (direction) => {
    const el = scrollerRef.current;
    const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el?.scrollBy({
      left: direction * Math.max(el.clientWidth - FADE * 2, FADE),
      behavior: calm ? "auto" : "smooth",
    });
  };

  // A mouse affordance only: keyboard users move with the arrow keys.
  const arrow = (side, direction, Icon) =>
    fade[side] && (
      <Button
        variant="outline"
        size="icon-xs"
        tabIndex={-1}
        aria-label={`Scroll tabs ${side}`}
        onClick={() => scrollByPage(direction)}
        className={cn(
          "absolute inset-y-0 z-20 my-auto bg-card text-foreground shadow-sm dark:bg-card",
          side === "left" ? "left-0" : "right-0",
        )}
      >
        <Icon />
      </Button>
    );

  const hasActive = normalised.some((t) => t.value === activeTab);

  // Wrapper classes
  const wrapperCls = cn(
    "flex w-full min-w-0 overflow-x-auto relative [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]",
    variant === "pill" && "bg-muted p-1 rounded-xl",
    (variant === "primary" ||
      variant === "success" ||
      variant === "violet" ||
      variant === "red" ||
      variant === "destructive") &&
    "bg-card border border-border p-1 rounded-xl shadow-sm",
    variant === "underline" && "gap-6 border-b border-border",
  );

  // The box the page lays out; `className` lands here. It holds the arrows
  // outside the scroller, so the fade does not mask them.
  const frameCls = cn(
    // `isolate` keeps the tabs' own layers inside, so they never slide over a pinned header.
    "relative isolate flex min-w-0 max-w-full shrink-0",
    variant === "pill" && "w-fit",
    fullWidth && "w-full",
    className,
  );

  // Per-button classes
  const btnBase = cn(
    "relative flex items-center justify-center gap-1.5 font-bold whitespace-nowrap transition-all outline-none",
    // One height per variant, whatever `size` a page passes: a level-1
    // underline tab is 38px and a pill tab is 28px (min-h holds that for an
    // icon-only tab). `xs` stays the dense exception.
    size === "xs" && "px-2 py-1.5 text-[11px]",
    size !== "xs" && variant === "underline" && "px-4 pt-2 pb-3 text-xs",
    size !== "xs" && variant !== "underline" && "min-h-7 px-4 py-1.5 text-xs",
    fullWidth && "flex-1",
  );

  const btnActive = {
    pill: "text-foreground",
    primary: "text-primary-foreground",
    success: "text-white",
    violet: "text-white",
    red: "text-white",
    destructive: "text-destructive-foreground",
    underline: "border-b-2 border-mauve-10 text-foreground -mb-px",
  };

  const btnInactive = {
    pill: "text-muted-foreground hover:text-foreground hover:bg-card/30 rounded-lg",
    primary:
      "text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg",
    success:
      "text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg",
    violet:
      "text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg",
    red:
      "text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg",
    destructive:
      "text-muted-foreground hover:text-foreground hover:bg-muted rounded-lg",
    underline:
      "border-b-2 border-transparent text-muted-foreground hover:text-foreground",
  };

  // Indicator background classes
  const indicatorCls = {
    pill: "bg-card shadow-sm rounded-lg",
    primary: "bg-primary shadow-md shadow-primary/15 rounded-lg",
    success: "bg-green-10 shadow-md shadow-green-9/20 rounded-lg",
    violet: "bg-violet-9 shadow-md shadow-violet-9/20 rounded-lg",
    red: "bg-red-9 shadow-md shadow-red-9/20 rounded-lg",
    destructive: "bg-destructive shadow-md shadow-destructive/15 rounded-lg",
    underline: "", // Handle underline separately if needed, but underline uses border
  };

  if (asSelect) {
    return (
      <SelectField
        aria-label={groupLabel || "Section"}
        options={normalised.map((t) => ({
          value: t.value,
          label: `${typeof t.label === "string" ? t.label : t.value}${t.beta ? " (Beta)" : ""}`,
        }))}
        value={activeTab}
        onChange={onChange}
        placeholder="Section"
        containerClassName={cn("w-full", className)}
        // size="sm" is the 36px trigger (a bare h-9 lost to the default size's 46px), and the trigger
        // fills the row like the tab strip it replaces.
        size="sm"
        className="w-full"
      />
    );
  }

  return (
    <div className={frameCls}>
      <div
        ref={scrollerRef}
        onScroll={measure}
        data-fade-left={fade.left || undefined}
        data-fade-right={fade.right || undefined}
        style={mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined}
        className={wrapperCls}
        role="tablist"
        aria-label={groupLabel}
        onKeyDown={(e) => {
          // Roving focus: ←/→ (and Home/End) move between tabs and select, as ARIA tabs expect.
          const keys = { ArrowLeft: -1, ArrowRight: 1, Home: "first", End: "last" };
          if (!(e.key in keys)) return;
          const i = normalised.findIndex((t) => t.value === activeTab);
          const step = keys[e.key];
          const next =
            step === "first" ? 0 : step === "last" ? normalised.length - 1 : (i + step + normalised.length) % normalised.length;
          e.preventDefault();
          setKeyNavTo(normalised[next].value);
          onChange(normalised[next].value);
          e.currentTarget.querySelectorAll('[role="tab"]')[next]?.focus();
        }}
      >
        {normalised.map(
          ({
            value,
            label,
            icon: Icon,
            badge,
            activeClass,
            hint,
            beta,
            variant: tabVariant,
          }) => {
            const isActive = activeTab === value;
            const currentVariant = tabVariant || variant;
            return (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={isActive}
                title={hint}
                // Only when a caller hides the label: a display:none label leaves
                // the accessibility tree, not just the screen, so the tab would
                // lose its name. Left alone otherwise, because the computed name
                // legitimately includes the badge count and tests read it there.
                aria-label={
                  labelClassName && typeof label === "string" ? label : undefined
                }
                tabIndex={isActive || (!hasActive && value === normalised[0]?.value) ? 0 : -1}
                onClick={(e) => {
                  e.preventDefault();
                  // detail 0 is Enter or Space on a focused tab, not a pointer.
                  setKeyNavTo(e.detail === 0 ? value : null);
                  onChange(value);
                }}
                className={cn(
                  btnBase,
                  "focus-visible:ring-2 focus-visible:ring-mauve-8 focus-visible:ring-offset-1",
                  isActive
                    ? activeClass || btnActive[currentVariant]
                    : btnInactive[currentVariant],
                )}
              >
                {isActive && currentVariant !== "underline" && (
                  <motion.div
                    layoutId={`tab-indicator-${variant}-${groupId}`}
                    className={cn(
                      "absolute inset-0 z-0",
                      indicatorCls[currentVariant],
                    )}
                    transition={keyNavTo === activeTab ? { duration: 0 } : { type: "spring", bounce: 0, duration: 0.2 }}
                  />
                )}
                <span className="relative z-10 flex items-center gap-1.5">
                  {Icon && <Icon size={14} />}
                  <span className={labelClassName}>{label}</span>
                  {beta && <BetaTag hover={BETA_HOVER_PLAIN} />}
                  {badge != null && badge > 0 && (
                    <span
                      className={cn(
                        "ml-0.5 text-[10px] leading-none px-1.5 py-0.5 rounded-full font-black transition-colors",
                        isActive
                          ? variant === "success"
                            ? "bg-white/20 text-white"
                            : "bg-primary/10 text-primary"
                          : "bg-muted-foreground/20 text-muted-foreground",
                      )}
                    >
                      {badge}
                    </span>
                  )}
                </span>
              </button>
            );
          },
        )}
      </div>
      {arrow("left", -1, ChevronLeft)}
      {arrow("right", 1, ChevronRight)}
    </div>
  );
}
