// Plain helpers shared by the IPAS edit form's typed fields (#581).
import { scrollIntoViewGently } from "@/utils/scroll";

export const NONE = "__none__";
export const blank = (value) => value === "" || value === null || value === undefined || String(value).trim() === "";

/** Scroll a control into view and put the cursor in it. */
export function focusField(id) {
  const el = document.getElementById(id);
  if (!el) return;
  scrollIntoViewGently(el);
  el.focus({ preventScroll: true });
}

// A required box still empty gets a soft amber edge and a quiet "Needed" tag.
export const NEEDED_BOX = "border-amber-7 bg-amber-a1";

export const GRID = "grid gap-x-4 gap-y-4 sm:grid-cols-2 lg:grid-cols-4";

/** The one-line help under the foreign amount and under "Pesos taken from the bank" (#1278, #1279). */
export const sentHint = (currency) => `Copy the ${currency} that reached the supplier from the bank's debit memo.`;
export const PESOS_HINT = "Copy it from the bank's debit memo. Optional: add it when the bank statement arrives.";
