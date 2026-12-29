import { useQuery } from "@tanstack/react-query";
import { teamChatService } from "@/services/teamChatService";

/** The team chats being asked about now (#1960): each one's total and the reader's own answer. */
export function useTeamChatAsks() {
  return useQuery({ queryKey: ["teamChatAsks"], queryFn: () => teamChatService.listAsks() });
}
