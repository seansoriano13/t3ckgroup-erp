import { useState, useEffect } from "react";

// The colour of the mobile top bar (bg-sidebar, which is --mauve-2) in each
// theme. The phone paints its status bar and browser bar with it, so the top
// of the screen reads as one surface. Keep in step with --mauve-2 in
// @radix-ui/colors (mauve.css and mauve-dark.css).
export const THEME_COLOR = { light: "#faf9fb", dark: "#1a191b" };

function applyThemeColor(theme) {
  const color = THEME_COLOR[theme] ?? THEME_COLOR.light;
  let metas = document.querySelectorAll('meta[name="theme-color"]');
  if (metas.length === 0) {
    const meta = document.createElement("meta");
    meta.setAttribute("name", "theme-color");
    document.head.appendChild(meta);
    metas = [meta];
  }
  metas.forEach((meta) => meta.setAttribute("content", color));
}

export function useTheme() {
  const [theme, setTheme] = useState(() => {
    // 1. Check localStorage
    const saved = localStorage.getItem("theme");
    if (saved) return saved;
    // 2. Check system preference
    if (window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches) {
      return "light";
    }
    return "light"; // Default to dark since original was dark
  });

  useEffect(() => {
    const root = document.documentElement;
    // Freeze transitions while the class swaps so the page changes in one frame.
    root.classList.add("no-transition");
    // Apply class and data attribute
    root.classList.remove("light", "dark");
    root.classList.add(theme);
    root.setAttribute("data-theme", theme);
    applyThemeColor(theme);

    // Save choice
    localStorage.setItem("theme", theme);

    // Force a reflow so the new colours paint without transitions, then
    // restore them on the next frame.
    void root.offsetHeight;
    const frame = requestAnimationFrame(() => root.classList.remove("no-transition"));
    return () => {
      cancelAnimationFrame(frame);
      root.classList.remove("no-transition");
    };
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  };

  return { theme, toggleTheme };
}
