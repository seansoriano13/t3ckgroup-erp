import { useEffect, useRef } from "react";

/** For the button that opens a form in its own place: gives it the focus again when the form closes, unless the focus already went on. */
export function useFocusBack(open) {
  const button = useRef(null);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open && (!document.activeElement || document.activeElement === document.body)) button.current?.focus();
    wasOpen.current = open;
  }, [open]);
  return button;
}
