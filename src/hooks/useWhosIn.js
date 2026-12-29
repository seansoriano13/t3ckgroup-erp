import { useCallback, useSyncExternalStore } from "react";
import { readHidden, subscribeHidden, whosInStore, writeHidden } from "../lib/whosIn";

/** True while this person has the ERP open. Re-renders only when that changes for them. */
export function useIsIn(employeeId) {
  return useSyncExternalStore(whosInStore.subscribe, () => whosInStore.isIn(employeeId));
}

/** The ids of everyone in, and whether the channel is answering. */
export function useInNow() {
  const ids = useSyncExternalStore(whosInStore.subscribe, whosInStore.getIds);
  const status = useSyncExternalStore(whosInStore.subscribe, whosInStore.getStatus);
  return { ids, status };
}

/** This person's "Don't show me" choice on this device. */
export function useDontShowMe(userId) {
  const hidden = useSyncExternalStore(subscribeHidden, () => Boolean(userId) && readHidden(userId));
  const setHidden = useCallback((next) => writeHidden(userId, next), [userId]);
  return [hidden, setHidden];
}
