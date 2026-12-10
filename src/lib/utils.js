import { clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge"

import { LAYERS } from "./layers"

// `text-label` is a font size (--text-label in index.css). Unregistered,
// tailwind-merge reads it as a text colour and drops it beside one, so every
// caption fell back to 16px.
// The stacking layers (`z-dialog`, `z-popover`, ...) are z-indexes: registered,
// a later layer replaces an earlier one instead of both landing in the class list.
const twMerge = extendTailwindMerge({
  extend: { theme: { text: ["label"] }, classGroups: { z: [{ z: LAYERS }] } },
})

export function cn(...inputs) {
  return twMerge(clsx(inputs));
}
