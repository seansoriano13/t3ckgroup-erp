import { useCallback, useState } from "react";

import { useAuth } from "@/context/AuthContext";
import { panelOnScreen } from "@/lib/windows";
import { canManageGroupTasks, getPermissionContext } from "@/utils/permissions";
import { isMessageRemoved } from "@/utils/chatUnsend";

/**
 * "Make a task" on the messages of one chat (#1959). `start(message, as)` with `as` "TASK" or
 * "GROUP_TASK" fills a form that `MakeTaskForms` shows; nothing is saved until the person saves it.
 */
export function useMakeTask(chatKind) {
  const { user } = useAuth();
  const [draft, setDraft] = useState(null);
  const canGroup = canManageGroupTasks(getPermissionContext(user));

  const start = useCallback(
    (message, as = "TASK") =>
      setDraft({
        key: `${message.id}:${as}:${Date.now()}`,
        as,
        chatKind,
        messageId: message.id,
        text: message.content ?? "",
        references: message.metadata?.recordRefs ?? [],
        files: message.metadata?.attachments?.filter((f) => !f?.linked) ?? [],
        // Over a chat window the form is its next step (ADR 0068).
        step: panelOnScreen() ? "the chat" : undefined,
      }),
    [chatKind],
  );
  const close = useCallback(() => setDraft(null), []);
  /** A person's message that is still there: not the database's own lines. */
  const offers = useCallback(
    (message) => !isMessageRemoved(message) && !message.metadata?.event && message.type !== "SYSTEM",
    [],
  );

  return { draft, start, close, offers, canGroup };
}
