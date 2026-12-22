// Smooth scrolling that respects the viewer's reduced-motion setting (#1782).
// JS `behavior: "smooth"` ignores the CSS `scroll-behavior: auto` override, so every
// programmatic smooth scroll goes through here.

export const reducedMotion = () =>
  typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** "smooth" unless the viewer asked for less motion. */
export const scrollBehavior = () => (reducedMotion() ? "auto" : "smooth");

/**
 * Scroll an element into view. The second argument is a `block` string
 * ("center" by default) or a full options object ({ block, inline }).
 */
export function scrollIntoViewGently(el, blockOrOptions = "center") {
  const options = typeof blockOrOptions === "string" ? { block: blockOrOptions } : blockOrOptions;
  el?.scrollIntoView?.({ ...options, behavior: scrollBehavior() });
}

/** Scroll a container to a position ({ top, left }), smoothly unless reduced motion is on. */
export function scrollToGently(el, options) {
  el?.scrollTo?.({ ...options, behavior: scrollBehavior() });
}
