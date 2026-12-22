import { useState } from "react";

/**
 * Wraps a queue's `openRecord(id)` so the sheet knows how it was opened.
 * Opened from the keyboard (Enter on a row), the sheet shows at once; any other
 * open, a click or a row button, resets that so the drawer slides again.
 */
export function useSheetOpenMode(openRecord) {
  const [instant, setInstant] = useState(false);
  const openItem = (item, { keyboard = false } = {}) => {
    setInstant(keyboard);
    openRecord(item.id);
  };
  return { instant, openItem };
}
