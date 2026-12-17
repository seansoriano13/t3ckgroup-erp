import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { STATUS_WORDS_KEY } from "@/components/calendar/activityStatusWords";
import { meetingRequestService } from "@/services/meetingRequestService";
import SettingsCard from "./SettingsCard";

const ALL_WORDS_KEY = [...STATUS_WORDS_KEY, "with-hidden"];

/**
 * The words people have typed as an Activity's Status (CONTEXT.md, Status), most used first. They are offered to
 * everyone while typing; HR hides a typo so it is not offered again. Hiding never takes it off an Activity.
 */
export default function ActivityStatusWords() {
  const queryClient = useQueryClient();
  const words = useQuery({ queryKey: ALL_WORDS_KEY, queryFn: () => meetingRequestService.statusWords({ includeHidden: true }) });
  const toggle = useMutation({
    mutationFn: ({ id, hidden }) => meetingRequestService.setStatusWordHidden(id, hidden),
    onSuccess: (_r, { word, hidden }) => {
      toast.success(hidden ? `“${word}” is no longer offered.` : `“${word}” is offered again.`);
      return queryClient.invalidateQueries({ queryKey: STATUS_WORDS_KEY });
    },
    onError: (err) => toast.error(err.message),
  });
  const list = words.data ?? [];
  const shown = list.filter((w) => !w.hidden).length;

  return (
    <SettingsCard
      title="Activity Statuses"
      description="What people typed as an Activity's Status, most used first. Everyone is offered these while typing. Hide a typo so it is not offered again; the Activities that have it keep it."
      action={list.length > 0 && <span className="text-xs font-medium tabular-nums text-muted-foreground">{`${shown} offered`}</span>}
      className="overflow-hidden"
      data-testid="activity-status-words"
      aria-label="Activity Statuses"
    >
      {words.isLoading ? (
        <p className="px-5 py-4 text-xs text-muted-foreground">Loading…</p>
      ) : words.error ? (
        <p className="px-5 py-4 text-xs text-muted-foreground">The list could not load. {words.error.message}</p>
      ) : list.length === 0 ? (
        <p className="px-5 py-4 text-xs text-muted-foreground">No Status has been set yet. The first one typed on an Activity shows here.</p>
      ) : (
        <ul className="divide-y divide-border">
          {list.map((w) => (
            <li key={w.id} className="flex items-center justify-between gap-3 px-5 py-2">
              <span className={cn("min-w-0 flex-1 truncate text-[13px] font-medium", w.hidden ? "text-muted-foreground line-through" : "text-foreground")}>
                {w.word}
              </span>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{w.uses === 1 ? "Used once" : `Used ${w.uses} times`}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={toggle.isPending}
                aria-label={w.hidden ? `Offer “${w.word}” again` : `Hide “${w.word}”`}
                onClick={() => toggle.mutate({ id: w.id, word: w.word, hidden: !w.hidden })}
                className="h-7 w-24 shrink-0 px-2 text-xs"
              >
                {w.hidden ? "Offer again" : "Hide"}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </SettingsCard>
  );
}
