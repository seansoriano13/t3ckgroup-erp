import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "../lib/supabase";

/**
 * Live updates for team chats (#1957): the signed-in person's own private topic.
 * The database sends ids only, and only to who is in the group at that moment, on
 * a new or changed message, on/off, an answer to "I'm in", and this person joining
 * or leaving.
 */
export function useTeamChatLive(employeeId) {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!employeeId) return undefined;
    let closed = false;
    const channel = supabase
      .channel(`team-chat:${employeeId}`, { config: { private: true } })
      .on("broadcast", { event: "*" }, ({ payload } = {}) => {
        const groupId = payload?.group_id;
        queryClient.invalidateQueries({ queryKey: ["activeChats", employeeId] });
        if (!groupId) return;
        queryClient.invalidateQueries({ queryKey: ["teamChatAsks"] });
        queryClient.invalidateQueries({ queryKey: ["chatMessages", "TEAM", groupId] });
        queryClient.invalidateQueries({ queryKey: ["teamChatPeople", groupId] });
      });
    supabase.realtime.setAuth().finally(() => {
      if (!closed) channel.subscribe();
    });
    return () => {
      closed = true;
      supabase.removeChannel(channel);
    };
  }, [employeeId, queryClient]);
}
