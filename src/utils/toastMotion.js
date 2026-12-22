/**
 * Enter and exit motion shared by every toast card: it fades and drops in over
 * 400ms with plain `ease`, and fades up and out when dismissed. Each toast adds
 * its own `transition-[...]` list on top, because they change different things
 * on hover.
 */
export const TOAST_MOTION_BASE = "starting:-translate-y-2 starting:opacity-0 duration-400 ease-[ease]";

export function toastMotionState(visible) {
  return visible
    ? "translate-y-0 opacity-100"
    : "-translate-y-2 opacity-0 motion-reduce:translate-y-0";
}
