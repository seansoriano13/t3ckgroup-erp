import { useEffect } from "react";

/**
 * The public page follows the phone's light or dark setting; nobody signed in chose a theme here.
 * The app's own theme is put back on leaving.
 */
export function usePhoneTheme() {
  useEffect(() => {
    const query = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!query) return undefined;
    const root = document.documentElement;
    const before = root.classList.contains("dark");
    const apply = (dark) => {
      root.classList.toggle("dark", dark);
      root.classList.toggle("light", !dark);
      root.setAttribute("data-theme", dark ? "dark" : "light");
    };
    const follow = () => apply(query.matches);
    follow();
    query.addEventListener?.("change", follow);
    return () => {
      query.removeEventListener?.("change", follow);
      apply(before);
    };
  }, []);
}
