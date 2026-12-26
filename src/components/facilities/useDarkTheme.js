import { useSyncExternalStore } from "react";

// useTheme holds its own copy per caller, so it would not hear the toggle elsewhere; the root class does.
const subscribe = (onChange) => {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
};

export function useDarkTheme() {
  return useSyncExternalStore(subscribe, () => document.documentElement.classList.contains("dark"), () => false);
}
