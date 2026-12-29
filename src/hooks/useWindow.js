import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { isTucked, openWindow, watchWindows } from "@/lib/windows";

/** What a window's root tells its content: is it open, and where to say it is out of sight. */
export const WindowContext = createContext(null);

/**
 * For a window's root (Dialog, Drawer): follows whether it is open, controlled or not, and keeps a
 * window that is out of sight (ADR 0068) from being closed by Esc or a click that was meant for the
 * window on top of it.
 */
export function useWindowRoot({ open, defaultOpen = false, onOpenChange }) {
  const [own, setOwn] = useState(defaultOpen);
  const tucked = useRef(false);
  const timer = useRef(null);
  const setTucked = useCallback((next) => {
    clearTimeout(timer.current);
    if (next) tucked.current = true;
    // A moment later: the Esc that closed the window on top is still being handled by this one.
    else timer.current = setTimeout(() => (tucked.current = false));
  }, []);
  const change = useCallback(
    (next, details) => {
      if (!next && tucked.current) {
        details?.cancel();
        return;
      }
      onOpenChange?.(next, details);
      if (!details?.isCanceled) setOwn(next);
    },
    [onOpenChange],
  );
  return { context: { open: open ?? own, setTucked }, onOpenChange: change };
}

/**
 * For a window's content: counts it while it is open and says whether it is out of sight.
 * `kind` null is not counted (menus, the picture viewer).
 */
export function useWindow({ kind, step = false, yields = false }) {
  const root = useContext(WindowContext);
  const id = useId();
  const open = Boolean(root?.open && kind);
  useLayoutEffect(() => (open ? openWindow({ id, kind, step, yields }) : undefined), [open, id, kind, step, yields]);
  const tucked = useSyncExternalStore(watchWindows, () => open && isTucked(id));
  const setTucked = root?.setTucked;
  useLayoutEffect(() => setTucked?.(tucked), [setTucked, tucked]);
  return tucked;
}
