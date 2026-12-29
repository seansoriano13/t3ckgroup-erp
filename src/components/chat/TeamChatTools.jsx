import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Search, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import QueryError from "@/components/ui/QueryError";
import Spinner from "@/components/ui/Spinner";
import HighlightText from "@/components/HighlightText";
import { useChatJump } from "@/lib/chatJump";
import { teamChatService } from "@/services/teamChatService";
import { formatDateWith } from "@/utils/formatDate";

/** Rendered inside a ChatScroller: takes it to one message, once. */
export function JumpToMessage({ id, onDone }) {
  const jumpTo = useChatJump();
  const done = useRef(false);
  useEffect(() => {
    if (done.current || !jumpTo) return;
    done.current = true;
    jumpTo(id);
    onDone?.();
  }, [id, jumpTo, onDone]);
  return null;
}

/** A team chat's own search, a strip over the thread (no window of its own, ADR 0068). */
export function TeamChatSearch({ groupId, onPick, onClose }) {
  const [term, setTerm] = useState("");
  const wanted = term.trim();
  const query = useQuery({
    queryKey: ["chatMessages", "TEAM", groupId, "search", wanted],
    queryFn: () => teamChatService.search(groupId, wanted),
    enabled: wanted.length >= 2,
    placeholderData: keepPreviousData,
  });

  return (
    <div className="shrink-0 border-b border-border bg-muted/20 px-4 py-2" role="search">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            autoFocus
            aria-label="Search this chat"
            placeholder="Search this chat"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            className="h-9 pl-9 text-xs"
          />
        </div>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Close search" onClick={onClose}>
          <X size={16} />
        </Button>
      </div>
      {wanted.length >= 2 && (
        <div className="custom-scrollbar mt-2 max-h-52 overflow-y-auto">
          {query.isLoading ? (
            <div className="flex justify-center py-3">
              <Spinner size="sm" />
            </div>
          ) : query.isError ? (
            <QueryError title="Couldn't search the chat." onRetry={query.refetch} />
          ) : (query.data || []).length === 0 ? (
            <p className="py-3 text-center text-xs text-muted-foreground">No messages found.</p>
          ) : (
            <ul className="space-y-0.5">
              {query.data.map((m) => (
                <li key={m.id}>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => onPick(m.id)}
                    className="h-auto w-full flex-col items-start gap-0.5 whitespace-normal rounded-lg px-2 py-1.5 text-left"
                  >
                    <span className="text-[10px] font-semibold text-muted-foreground">
                      {m.authorName || "Someone"} ·{" "}
                      {formatDateWith(m.createdAt, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }, { time: true })}
                    </span>
                    <span className="line-clamp-2 w-full break-words text-xs font-normal text-foreground">
                      <HighlightText text={m.content} search={wanted} />
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
