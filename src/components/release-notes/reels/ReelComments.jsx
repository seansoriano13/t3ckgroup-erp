import { useEffect, useMemo, useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import toast from "react-hot-toast"
import { MessageCircleQuestion, Send, X } from "lucide-react"
import { cn } from "@/lib/utils"
import { formatWhenShort } from "@/lib/activityLog"
import { useAuth } from "@/context/AuthContext"
import { useEmployees } from "@/hooks/useEmployees"
import { releaseReelService } from "@/services/releaseReelService"
import { mentionsInText } from "@/utils/mentions"
import { getPermissionContext } from "@/utils/permissions"
import { refusal } from "@/utils/refusal"
import Avatar from "@/components/Avatar"
import ConfirmDialog from "@/components/ui/ConfirmDialog"
import EmptyState from "@/components/ui/EmptyState"
import MentionTextarea, { NoteText } from "@/components/ui/MentionTextarea"
import QueryError from "@/components/ui/QueryError"
import Spinner from "@/components/ui/Spinner"
import { Button } from "@/components/ui/button"
import { threadsOf } from "./commentThreads"
import { reelCommentsKey } from "./useReleaseReels"

const SHOWN_REPLIES = 2
const REFRESH_MS = 20_000

function Comment({ comment, mine, canRemove, marked, small, onReply, onRemove }) {
  const { author, content, removed_at: removed } = comment
  return (
    <div className="flex gap-2.5" data-comment={comment.id}>
      <Avatar employeeId={author?.id} name={author?.name || "?"} src={author?.avatar_path} size={small ? "xs" : "sm"} />
      <div className="min-w-0 flex-1">
        <div className={cn("w-fit max-w-full rounded-2xl bg-muted px-3 py-2 transition-shadow duration-700", marked && "ring-2 ring-primary")}>
          <p className="text-[13px] font-semibold text-foreground">{mine ? "You" : author?.name || "Someone"}</p>
          {removed ? (
            <p className="text-sm text-muted-foreground italic">Comment removed</p>
          ) : (
            <NoteText content={content} mentions={comment.mentions} className="text-sm wrap-break-word whitespace-pre-wrap text-foreground" />
          )}
        </div>
        <div className="flex items-center gap-1 pl-2 text-xs text-muted-foreground">
          <time dateTime={comment.created_at}>{formatWhenShort(comment.created_at)}</time>
          {!removed && (
            <Button type="button" variant="ghost" onClick={() => onReply(comment)} className="h-8 px-2 text-xs font-semibold text-muted-foreground">
              Reply
            </Button>
          )}
          {!removed && canRemove && (
            <Button type="button" variant="ghost" onClick={() => onRemove(comment)} className="h-8 px-2 text-xs font-semibold text-muted-foreground">
              Remove
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * The comments on one reel: threads with one level of replies, newest thread first, and a box that
 * mentions people with `@`. `markId` is the comment a notice opened.
 */
export default function ReelComments({ reel, markId, onAsk, onClose, className }) {
  const { user } = useAuth()
  const { isSuperAdmin } = getPermissionContext(user)
  const queryClient = useQueryClient()
  const list = useRef(null)
  const box = useRef(null)
  const [text, setText] = useState("")
  const [mentions, setMentions] = useState([])
  const [replyTo, setReplyTo] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [opened, setOpened] = useState(() => new Set())

  const comments = useQuery({
    queryKey: reelCommentsKey(reel.id),
    queryFn: () => releaseReelService.listComments(reel.id),
    refetchInterval: REFRESH_MS,
  })
  const { data: employees = [] } = useEmployees()
  const people = useMemo(() => employees.filter((e) => e.id !== user?.id).map(({ id, name }) => ({ id, name })), [employees, user?.id])
  const threads = useMemo(() => threadsOf(comments.data), [comments.data])

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: reelCommentsKey(reel.id) })
    queryClient.invalidateQueries({ queryKey: ["releaseReels"] })
  }
  const post = useMutation({
    mutationFn: ({ content }) =>
      releaseReelService.addComment(reel.id, content, { parentId: replyTo?.id ?? null, mentions: mentionsInText(mentions, content) }),
    onSuccess: () => {
      if (replyTo) setOpened((prev) => new Set(prev).add(replyTo.root))
      else list.current?.scrollTo?.({ top: 0, behavior: "smooth" })
      setText("")
      setMentions([])
      setReplyTo(null)
    },
    onError: (error) => toast.error(refusal(error)),
    onSettled: refresh,
  })
  const remove = useMutation({
    mutationFn: (id) => releaseReelService.removeComment(id),
    onError: (error) => toast.error(refusal(error)),
    onSettled: refresh,
  })

  const send = () => {
    const content = text.trim()
    if (content && !post.isPending) post.mutate({ content })
  }
  const reply = (comment) => {
    const { id, name } = comment.author ?? {}
    setReplyTo({ id: comment.id, root: comment.parent_id ?? comment.id, name: name ?? "Someone" })
    // As on Facebook, a reply starts with the person's name, so they are told.
    if (id && id !== user?.id) {
      setText((t) => (t.includes(`@${name}`) ? t : `@${name} ${t}`))
      setMentions((m) => (m.some((x) => x.id === id) ? m : [...m, { id, name }]))
    }
    box.current?.querySelector("textarea")?.focus()
  }

  // A notice opens on its comment, once it is on the page.
  const marked = Boolean(markId && comments.data?.some((c) => c.id === markId))
  useEffect(() => {
    if (marked) list.current?.querySelector(`[data-comment="${markId}"]`)?.scrollIntoView?.({ block: "center" })
  }, [marked, markId])

  const count = comments.data?.filter((c) => !c.removed_at).length ?? 0
  const shared = (comment) => ({
    comment,
    mine: comment.author?.id === user?.id,
    canRemove: comment.author?.id === user?.id || isSuperAdmin,
    marked: comment.id === markId,
    onReply: reply,
    onRemove: setRemoving,
  })

  return (
    // It fades in where it stands, like the sheets: a box that slides in makes the feed scroll after it.
    <section
      aria-label="Comments"
      data-sheet
      className={cn("flex min-h-0 flex-col bg-popover text-popover-foreground transition-opacity duration-200 starting:opacity-0", className)}
    >
      <header className="flex items-center gap-1 border-b border-border py-2 pr-2 pl-5">
        <h3 className="text-base font-semibold">
          Comments {count > 0 && <span className="font-normal text-muted-foreground tabular-nums">{count}</span>}
        </h3>
        <Button type="button" variant="ghost" onClick={onAsk} className="ml-auto h-11 px-3 text-sm font-semibold">
          <MessageCircleQuestion aria-hidden="true" /> Ask IT privately
        </Button>
        <Button type="button" variant="ghost" size="icon" onClick={onClose} aria-label="Close comments" className="size-11 rounded-full">
          <X className="size-5" />
        </Button>
      </header>

      <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
        {comments.isLoading ? (
          <div className="flex justify-center py-8">
            <Spinner />
          </div>
        ) : comments.isError ? (
          <QueryError title="Couldn't load the comments." onRetry={comments.refetch} />
        ) : threads.length === 0 ? (
          <EmptyState title="No comments yet" description="Ask a question or say what you think. Everyone in the company can read it." className="py-8" />
        ) : (
          <ul className="space-y-4">
            {threads.map(({ comment, replies }) => {
              const all = opened.has(comment.id) || replies.length <= SHOWN_REPLIES || replies.some((r) => r.id === markId)
              return (
                <li key={comment.id}>
                  <Comment {...shared(comment)} />
                  {replies.length > 0 && (
                    <ul className="mt-2 space-y-2 pl-10">
                      {!all && (
                        <li>
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={() => setOpened((prev) => new Set(prev).add(comment.id))}
                            className="h-9 px-2 text-xs font-semibold text-muted-foreground"
                          >
                            View {replies.length - SHOWN_REPLIES} earlier {replies.length - SHOWN_REPLIES === 1 ? "reply" : "replies"}
                          </Button>
                        </li>
                      )}
                      {(all ? replies : replies.slice(-SHOWN_REPLIES)).map((r) => (
                        <li key={r.id}>
                          <Comment {...shared(r)} small />
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <form
        ref={box}
        className="border-t border-border px-3 pt-2 pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
        onSubmit={(event) => {
          event.preventDefault()
          send()
        }}
      >
        {replyTo && (
          <p className="flex items-center gap-1 px-2 text-xs text-muted-foreground">
            Replying to {replyTo.name}
            <Button type="button" variant="ghost" onClick={() => setReplyTo(null)} className="h-8 px-2 text-xs font-semibold">
              Cancel
            </Button>
          </p>
        )}
        <div className="flex items-end gap-2 rounded-2xl border border-border bg-card p-1.5 focus-within:ring-2 focus-within:ring-ring/40">
          <MentionTextarea
            rows={1}
            aria-label="Write a comment"
            value={text}
            onChange={setText}
            people={people}
            mentions={mentions}
            onMentionsChange={setMentions}
            onEnterSubmit={send}
            maxLength={1000}
            disabled={post.isPending}
            placeholder="Write a comment, or @ a name"
            className="custom-scrollbar block field-sizing-content max-h-28 min-h-10 w-full resize-none border-none bg-transparent px-2.5 py-2.5 text-base leading-5 outline-none md:text-sm"
          />
          <Button type="submit" size="icon" aria-label="Send comment" disabled={!text.trim() || post.isPending} className="size-10 shrink-0 rounded-xl">
            {post.isPending ? <Spinner size="sm" /> : <Send className="size-4" />}
          </Button>
        </div>
      </form>

      <ConfirmDialog
        open={Boolean(removing)}
        onOpenChange={(open) => !open && setRemoving(null)}
        layer="dialog-over"
        title="Remove this comment?"
        description="Its words are deleted for everyone. Any replies stay."
        confirmLabel="Remove"
        tone="destructive"
        onConfirm={() => {
          remove.mutate(removing.id)
          setRemoving(null)
        }}
      />
    </section>
  )
}
