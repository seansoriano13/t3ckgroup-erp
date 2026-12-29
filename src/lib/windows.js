/**
 * The window limit (ADR 0068): one record, one form or side panel over it, one small confirmation.
 * The shared windows (Dialog, Drawer and everything built on them) register here while they are
 * open; a closing window has already left, so the two that overlap during an animation never count.
 *
 * Kinds: "record", "panel" (a form or a side panel) and "confirm". Menus, tooltips, toasts and the
 * picture viewer do not register.
 *
 * `step`: this window is the next step of the form beneath, so that form steps out of sight.
 * `yields`: a side panel, which steps out of sight while a form or panel opened after it is on top.
 * A window out of sight stays mounted, so nothing typed in it is lost.
 */
const WORDS = { record: "records", panel: "forms or side panels", confirm: "confirmations" };

/** Pure: from the open windows, oldest first, which are out of sight and which kinds are over the limit. */
export function arrange(windows) {
  const tucked = new Set();
  windows.forEach((entry, i) => {
    const below = windows.slice(0, i).filter((w) => w.kind === "panel" && !tucked.has(w.id));
    if (entry.step && below.length) tucked.add(below.at(-1).id);
    if (entry.kind === "panel") below.filter((w) => w.yields).forEach((w) => tucked.add(w.id));
  });
  const count = {};
  for (const w of windows) if (!tucked.has(w.id)) count[w.kind] = (count[w.kind] ?? 0) + 1;
  const over = Object.keys(count)
    .filter((kind) => count[kind] > 1)
    .map((kind) => `${count[kind]} ${WORDS[kind]}`);
  return { tucked, over };
}

let windows = [];
let tucked = new Set();
let checking = false;
let violations = [];
const listeners = new Set();

function check() {
  checking = false;
  const { over } = arrange(windows);
  if (!over.length || !import.meta.env.DEV) return;
  const message = `Too many windows open: ${over.join(", ")}. The limit is one record, one form or side panel, one confirmation (ADR 0068).`;
  violations.push(message);
  console.error(message);
}

function changed() {
  tucked = arrange(windows).tucked;
  listeners.forEach((listener) => listener());
  // After the current commit, so a window that takes another's place in the same moment is not counted twice.
  if (!checking) {
    checking = true;
    queueMicrotask(check);
  }
}

/** Puts an open window on the stack; returns how it leaves. */
export function openWindow(entry) {
  windows = [...windows, entry];
  changed();
  return () => {
    windows = windows.filter((w) => w !== entry);
    changed();
  };
}

export const isTucked = (id) => tucked.has(id);
/** Whether a form or side panel is on screen, so a form opened now has to be its next step. */
export const panelOnScreen = () => windows.some((w) => w.kind === "panel" && !tucked.has(w.id));
export const watchWindows = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The limit breaks seen since the last call: the shared test setup fails a test that has any. */
export function takeWindowViolations() {
  const seen = violations;
  violations = [];
  return seen;
}
