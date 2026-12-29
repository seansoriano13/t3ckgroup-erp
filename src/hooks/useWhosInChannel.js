import { useEffect } from "react";
import { supabase } from "../lib/supabase";
import { readHidden, subscribeHidden, whosInStore } from "../lib/whosIn";

export const WHOS_IN_CHANNEL = "whos-in";

/** A viewer cut off for this long no longer shows a list it cannot check. */
export const STALE_AFTER_MS = 90_000;

/**
 * The one Presence channel behind In now and the green dot (#1961), joined once by the app shell.
 *
 * The presence key is the employee id, so several tabs and devices are one person, and the state
 * carries nothing else. With "Don't show me" on, this tab still listens but announces nothing.
 */
export function useWhosInChannel(userId) {
  useEffect(() => {
    if (!userId) return undefined;
    let closed = false;
    let channel = null;
    let joined = false;
    let announced = false;
    let staleTimer = null;

    const announce = () => {
      if (!joined) return;
      if (!readHidden(userId)) {
        announced = true;
        channel.track({ employee_id: userId });
        return;
      }
      if (announced) channel.untrack();
      announced = false;
      whosInStore.forget(userId);
    };

    const sync = () => {
      const present = new Set(Object.keys(channel.presenceState()));
      // While I am hidden my other tabs drop off one by one: none of that should linger.
      whosInStore.setPresent(present, { noLinger: readHidden(userId) ? [userId] : [] });
    };

    // A private channel needs the session's token before it joins.
    supabase.realtime.setAuth().finally(() => {
      if (closed) return;
      channel = supabase.channel(WHOS_IN_CHANNEL, {
        config: { private: true, presence: { key: userId } },
      });
      channel.on("presence", { event: "sync" }, sync).subscribe((state) => {
        if (closed) return;
        joined = state === "SUBSCRIBED";
        if (joined) {
          clearTimeout(staleTimer);
          staleTimer = null;
          // A rejoin starts from nothing on the server, so announce again.
          announced = false;
          announce();
          return;
        }
        // Keep the list through a sleep or a dead spot; empty it only if the gap lasts.
        whosInStore.lost();
        staleTimer ??= setTimeout(() => {
          whosInStore.reset();
          whosInStore.lost();
        }, STALE_AFTER_MS);
      });
    });

    const stopListening = subscribeHidden(announce);

    return () => {
      closed = true;
      stopListening();
      clearTimeout(staleTimer);
      // Removing the channel leaves it, which takes this tab off everyone's list.
      if (channel) supabase.removeChannel(channel);
      whosInStore.reset();
    };
  }, [userId]);
}
