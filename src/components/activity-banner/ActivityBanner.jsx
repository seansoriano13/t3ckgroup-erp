import { Link } from "react-router";
import { CalendarClock, X } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { useActivityBanner } from "@/hooks/useActivityBanner";
import { formatManilaTime } from "@/lib/manilaDate";
import { safeLink } from "@/services/meetingRequestService";
import { Button, buttonVariants } from "@/components/ui/button";
import { ExternalLink } from "@/components/ui/external-link";
import { cn } from "@/lib/utils";

const TONE = {
  soon: "border-amber-6 bg-amber-2 text-amber-11",
  now: "border-green-6 bg-green-2 text-green-11",
  next: "border-border bg-muted/60 text-muted-foreground",
};

function lead(state) {
  if (state.kind === "soon") return `Starts in ${state.minutes} min`;
  if (state.kind === "now") return "Happening now";
  return `Next at ${formatManilaTime(state.activity.starts_at)}`;
}

/**
 * Spec #1584 / #1594. A slim one-line bar above the page: the person's own approved Activity
 * today (filer, Lead or Participant), never a Group Task. It sits in the layout's frame, outside
 * the page column, so full-screen pages show it too. The purpose is the part that gives way on a
 * phone; the buttons stay.
 */
export default function ActivityBanner() {
  const { user } = useAuth();
  const { state, dismiss } = useActivityBanner(user);
  if (!state) return null;

  const { activity, more } = state;
  const link = safeLink(activity.meeting_link);
  const small = "h-6 shrink-0 px-2 text-xs";

  return (
    <div
      role="region"
      aria-label="Activity today"
      className={cn("flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-xs", TONE[state.kind])}
    >
      <CalendarClock size={14} className="shrink-0" aria-hidden="true" />
      <p className="min-w-0 flex-1 truncate font-semibold" title={activity.purpose}>
        <span>{lead(state)}</span>
        <span aria-hidden="true"> · </span>
        <span className="font-medium">{activity.purpose}</span>
      </p>
      {more > 0 && (
        <Link to="/calendar" className="shrink-0 font-semibold underline underline-offset-2">
          +{more} more
        </Link>
      )}
      {link && (
        <ExternalLink href={link} className={buttonVariants({ size: "xs", className: small })}>
          Join
        </ExternalLink>
      )}
      <Link
        to={`/calendar?entry=meeting:${activity.day_id}`}
        className={buttonVariants({ variant: "outline", size: "xs", className: small })}
      >
        View
      </Link>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Dismiss"
        onClick={() => dismiss(activity.day_id)}
        className="shrink-0"
      >
        <X size={14} />
      </Button>
    </div>
  );
}
