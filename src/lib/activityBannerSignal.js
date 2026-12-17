/**
 * A tiny in-browser signal: "this person just got an Activity notification", or just filed, changed or
 * cancelled an Activity themselves (the service raises it then). The notification
 * drawer's own channel (already open for the bell) raises it, so the banner needs no channel
 * of its own, and it never listens to the shared Activities change signal (#1594).
 */
const target = new EventTarget();
const EVENT = 'activity-notification';

/** Activity notifications are the MEETING_* types (approved, decision, request, reminder). */
export const isActivityNotification = (n) => typeof n?.type === 'string' && n.type.startsWith('MEETING_');

export const signalActivityNotification = () => target.dispatchEvent(new Event(EVENT));

export function onActivityNotification(fn) {
  target.addEventListener(EVENT, fn);
  return () => target.removeEventListener(EVENT, fn);
}
