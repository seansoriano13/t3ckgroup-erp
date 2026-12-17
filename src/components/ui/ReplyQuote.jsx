import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useChatJump } from "@/lib/chatJump";

const QUOTE_CLASS =
  "mb-1.5 pl-2 py-0.5 border-l-2 border-current/30 rounded-sm text-[11px] opacity-75 max-w-full";

/**
 * The quoted snippet rendered inside a message bubble when that message
 * was sent as a reply to an earlier one.
 *
 * Inside a ChatScroller, clicking it jumps to the quoted Message (loading
 * older Messages if needed) and flashes it. Elsewhere it is a plain quote.
 */
export default function ReplyQuote({ replyTo, className }) {
  const jumpTo = useChatJump();
  if (!replyTo) return null;

  const body = (
    <>
      <p className="font-bold truncate">{replyTo.authorName}</p>
      <p className={cn("font-normal truncate", replyTo.removed && "italic")}>
        {replyTo.removed ? "Message removed" : replyTo.content}
      </p>
    </>
  );

  if (!jumpTo || replyTo.id == null) {
    return <div className={cn(QUOTE_CLASS, className)}>{body}</div>;
  }

  return (
    <Button
      type="button"
      variant="ghost"
      title="Go to the original message"
      aria-label={`Go to ${replyTo.authorName}'s original message`}
      onClick={(e) => {
        e.stopPropagation();
        jumpTo(replyTo.id);
      }}
      data-reply-quote=""
      className={cn(
        QUOTE_CLASS,
        "h-auto w-full min-w-0 flex flex-col items-stretch justify-start gap-0 pr-2",
        "border-0 border-l-2 border-current/30 whitespace-normal text-left leading-normal",
        "cursor-pointer hover:bg-current/10 hover:text-inherit hover:opacity-100",
        className,
      )}
    >
      {body}
    </Button>
  );
}
