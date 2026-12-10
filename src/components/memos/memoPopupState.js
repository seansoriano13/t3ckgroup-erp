/**
 * Who closed the Memo popup, kept in memory only: closing hides it until the app is opened or reloaded
 * again (a reload empties this), while moving around the app does not bring it back (#1585).
 */
export const memoPopupClosedFor = new Set();
export const resetMemoPopupClosed = () => memoPopupClosedFor.clear();
