import { useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ListChecks, ListPlus, MessagesSquare, Users } from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { openRecordWindow } from "@/utils/recordLink";
import { sorHref } from "@/utils/sorLink";
import { messageTaskService } from "@/services/messageTaskService";

/** "Make a task" under a message, for the chats that list messages rather than draw bubbles. */
export function MakeTaskButtons({ make, message }) {
  if (!make.offers(message)) return null;
  return (
    // With a mouse they show on hover or keyboard focus; on touch they are always there.
    <div className="mt-0.5 flex flex-wrap gap-x-3 transition-opacity [@media(hover:hover)]:opacity-0 group-focus-within/message:!opacity-100 group-hover/message:!opacity-100">
      <Button type="button" variant="ghost" size="xs" className="px-1 text-muted-foreground" onClick={() => make.start(message, "TASK")}>
        <ListPlus aria-hidden="true" />
        Make a task
      </Button>
      {make.canGroup && (
        <Button type="button" variant="ghost" size="xs" className="px-1 text-muted-foreground" onClick={() => make.start(message, "GROUP_TASK")}>
          <Users aria-hidden="true" />
          Make a Group Task
        </Button>
      )}
    </div>
  );
}

/** "Became a task" under a message, one line a task. `tasks` comes from `useMessageTasks`. */
export function BecameTask({ tasks, onOpened, className }) {
  if (!tasks?.length) return null;
  return (
    <ul className={cn("flex min-w-0 flex-col gap-0.5 text-xs text-muted-foreground", className)}>
      {tasks.map((task) => {
        const what = task.kind === "GROUP_TASK" ? "Became a Group Task" : "Became a task";
        return (
          <li key={task.record_id} className="flex min-w-0 items-center gap-1.5" data-testid="became-task">
            <ListChecks size={12} className="shrink-0" aria-hidden="true" />
            <span className="shrink-0">{what}</span>
            {task.state === "open" ? (
              <Button
                type="button"
                variant="link"
                size="xs"
                className="h-auto min-w-0 shrink justify-start p-0 text-foreground underline"
                onClick={(e) => {
                  e.stopPropagation();
                  openRecordWindow({ id: task.record_id, type: task.kind });
                  onOpened?.();
                }}
              >
                <span className="truncate">{task.title || "Open"}</span>
              </Button>
            ) : (
              <span className="min-w-0 truncate">{task.state === "gone" ? "· it is gone" : "· you can't open it"}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const CHAT_PAGES = {
  IPAS: (id) => `/purchasing/ipas/${id}?view=chat`,
  TRANSMITTAL: (id) => `/purchasing/transmittals/${id}?view=chat`,
  SOR: (id) => sorHref(id),
};

/**
 * In a task's window: it was made from a chat message. The way back is offered only when the database
 * says this person can read that message; its text is never shown here.
 */
export function CameFromChat({ fromChatKind, ...props }) {
  return fromChatKind ? <ChatOrigin {...props} /> : null;
}

function ChatOrigin({ taskKind, taskId, className }) {
  const navigate = useNavigate();
  const { data } = useQuery({
    queryKey: ["taskChatSource", taskKind, taskId],
    queryFn: () => messageTaskService.source(taskKind, taskId),
    enabled: !!taskId,
  });

  const open = () => {
    const { chat_kind: kind, chat_id: id } = data;
    if (CHAT_PAGES[kind]) navigate(CHAT_PAGES[kind](id));
    else if (kind === "PURCHASE_REQUEST") openRecordWindow({ id, type: kind, view: "chat" });
    else window.dispatchEvent(new CustomEvent("OPEN_CHAT_MODAL", { detail: { entityId: id, entityType: kind } }));
  };

  return (
    <p className={cn("flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground", className)}>
      <MessagesSquare size={14} className="shrink-0" aria-hidden="true" />
      Made from a chat message.
      {data?.chat_id && (
        <Button type="button" variant="link" size="xs" className="h-auto p-0 text-foreground underline" onClick={open}>
          Open the chat
        </Button>
      )}
    </p>
  );
}
