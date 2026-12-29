import { useMemo } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { messageTaskService, messageTasksKey } from "@/services/messageTaskService";
import { isRecordId } from "@/utils/recordLink";

const NONE = new Map();

/** The tasks made from a thread's messages, read in one call: Map of message id to its rows. */
export function useMessageTasks(chatKind, messages) {
  const ids = useMemo(() => (messages ?? []).map((m) => m.id).filter(isRecordId).sort(), [messages]);
  const { data } = useQuery({
    queryKey: [...messageTasksKey, chatKind, ids],
    queryFn: () => messageTaskService.became(chatKind, ids),
    enabled: !!chatKind && ids.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });

  return useMemo(() => {
    if (!data?.length) return NONE;
    const byMessage = new Map();
    for (const row of data) byMessage.set(row.message_id, [...(byMessage.get(row.message_id) ?? []), row]);
    return byMessage;
  }, [data]);
}
