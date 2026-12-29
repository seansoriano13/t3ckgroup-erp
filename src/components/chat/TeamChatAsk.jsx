import { useEffect } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";

import { Button } from "@/components/ui/button";
import QueryError from "@/components/ui/QueryError";
import Spinner from "@/components/ui/Spinner";
import { useTeamChatAsks } from "@/hooks/useTeamChatAsks";
import { formatManilaDate } from "@/lib/manilaDate";
import { teamChatService } from "@/services/teamChatService";
import { refusal } from "@/utils/refusal";

/**
 * "Move the chat here?" (#1960), where a team chat's message box will be. It
 * shows the total and the reader's own answer; nothing knows who else answered.
 */
export default function TeamChatAskCard({ groupId, userId }) {
  const queryClient = useQueryClient();
  const query = useTeamChatAsks();
  const ask = query.data?.find((a) => a.group_id === groupId);
  // Over (opened, or the deadline passed) since the list was read: read the list again.
  const isOver = query.isSuccess && !query.isFetching && !ask;

  const reload = () => {
    queryClient.invalidateQueries({ queryKey: ["teamChatAsks"] });
    queryClient.invalidateQueries({ queryKey: ["activeChats", userId] });
  };

  useEffect(() => {
    if (isOver) queryClient.invalidateQueries({ queryKey: ["activeChats", userId] });
  }, [isOver, queryClient, userId]);

  const answer = useMutation({
    mutationFn: (isIn) => teamChatService.answer(groupId, isIn),
    onSuccess: (state) => {
      if (state === "off") toast.error("This question has closed. Nothing changed.");
      reload();
    },
    onError: (err) => toast.error(refusal(err)),
  });

  const box = "rounded-xl border border-border bg-muted p-3";
  if (query.isLoading) {
    return (
      <div className={`${box} flex justify-center`}>
        <Spinner size="sm" />
      </div>
    );
  }
  if (query.isError) return <QueryError title="Couldn't load the question." onRetry={query.refetch} />;
  if (!ask) {
    return <p className={`${box} text-center text-xs font-bold text-muted-foreground`}>This question is no longer open.</p>;
  }

  return (
    <section aria-label="Move the chat here?" className={`${box} flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between`}>
      <div className="min-w-0 space-y-0.5">
        <h4 className="text-sm font-bold text-foreground">Move the chat here?</h4>
        <p className="text-xs text-foreground" aria-live="polite">
          <span className="font-bold tabular-nums">{ask.answered}</span> of <span className="font-bold tabular-nums">{ask.needed}</span> needed have
          said I'm in. Answer by {formatManilaDate(ask.deadline)}.
        </p>
        <p className="text-xs text-muted-foreground">Nobody can see who answered.</p>
      </div>
      {ask.mine ? (
        <div className="flex shrink-0 items-center justify-between gap-3 sm:justify-end">
          <span className="text-xs font-bold text-foreground">You're in.</span>
          <Button type="button" variant="outline" disabled={answer.isPending} onClick={() => answer.mutate(false)}>
            Take it back
          </Button>
        </div>
      ) : (
        <Button type="button" className="shrink-0" disabled={answer.isPending} onClick={() => answer.mutate(true)}>
          {answer.isPending && <Spinner size="sm" />} I'm in
        </Button>
      )}
    </section>
  );
}
