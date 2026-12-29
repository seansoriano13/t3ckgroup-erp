import { memo, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Clock, MessagesSquare, Paperclip, Send } from "lucide-react";

import { cn } from "@/lib/utils";
import { useAuth } from "@/context/AuthContext";
import Avatar from "@/components/Avatar";
import EmptyState from "@/components/ui/EmptyState";
import EmojiPicker from "@/components/ui/EmojiPicker";
import QueryError from "@/components/ui/QueryError";
import Spinner from "@/components/ui/Spinner";
import { Button } from "@/components/ui/button";
import { FileInput } from "@/components/ui/FileInput";
import BrochureLibraryPicker from "@/components/BrochureLibraryPicker";
import FileLibraryPicker from "@/components/FileLibraryPicker";
import { AttachmentList, AttachmentPreviews } from "@/components/ui/Attachments";
import MentionTextarea, { NoteText } from "@/components/ui/MentionTextarea";
import ChatScroller from "@/components/ui/ChatScroller";
import { useFileAttachments } from "@/hooks/useFileAttachments";
import { usePagedChat } from "@/hooks/usePagedChat";
import { useTableRealtime } from "@/hooks/useTableRealtime";
import { ALLOWED_EXTENSIONS_STRING } from "@/utils/attachments";
import { getPermissionContext, isViewOnlyIpas } from "@/utils/permissions";
import { formatDateWith } from "@/utils/formatDate";
import { transmittalChatService } from "@/services/transmittalChatService";
import { AttachReferenceButton, PendingReferences, ReferenceCards } from "@/components/chat/References";
import { useChatReferences, useReferenceCards } from "@/components/chat/useChatReferences";
import MakeTaskForms from "@/components/chat/MakeTaskForms";
import { BecameTask, MakeTaskButtons } from "@/components/chat/MessageTasks";
import { useMakeTask } from "@/components/chat/useMakeTask";
import { useMessageTasks } from "@/components/chat/useMessageTasks";
import { toStoredReferences } from "@/services/chatReferenceService";
import { refusal } from "@/utils/refusal";
import { transmittalChatPeopleKey, transmittalMessagesKey } from "./transmittalKeys";

function formatWhen(iso) {
  if (!iso) return "";
  return formatDateWith(iso, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }, { time: true });
}

// What a person wrote, or the database's note of an edit made to the slip.
const Message = memo(function Message({ message, cards, tasks, make, highlighted = false }) {
  return (
    <li
      className={cn("group/message flex gap-2.5 rounded-lg transition-colors duration-700", highlighted && "bg-mauve-3")}
      data-testid="transmittal-message"
      data-message-id={message.id}
      data-highlighted={highlighted || undefined}
    >
      <Avatar employeeId={message.author?.id} name={message.author?.name || "?"} src={message.author?.avatar_path} size="sm" />
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-semibold text-muted-foreground">
          {message.author?.name || "Someone"}
          <span className="font-normal text-muted-foreground/60">
            {" · "}
            {formatWhen(message.created_at)}
          </span>
        </p>
        <NoteText content={message.content} mentions={message.metadata?.mentions} className="text-sm break-words whitespace-pre-wrap text-foreground" />
        <AttachmentList attachments={message.metadata?.attachments} className={message.content ? "mt-2" : "mt-1"} />
        <ReferenceCards references={message.metadata?.recordRefs} cards={cards} className="mt-1.5" />
        <BecameTask tasks={tasks} className="mt-1.5" />
        <MakeTaskButtons make={make} message={message} />
      </div>
    </li>
  );
});



/**
 * A Transmittal's own Chat. Everyone who can open the slip reads here, and posts unless
 * they are only View only on it (#1849; the preparer and the staff lists still post). They
 * can mention anyone who can open Transmittals. Who is notified is the database's call: the
 * people mentioned; otherwise the preparer and everyone who posted before.
 *
 * `focusOnMount` (a chat notification opened the slip with ?view=chat) refetches the
 * thread, marks the newest message that mentions the reader, and puts the cursor in the box.
 */
export default function TransmittalChat({ transmittalId, preparedById = null, focusOnMount = false, className = "" }) {
  const { user } = useAuth();
  const ctx = getPermissionContext(user);
  const canPost = !isViewOnlyIpas(ctx) || ctx.isTransmittalStaff || preparedById === user?.id;
  const queryClient = useQueryClient();
  const attachments = useFileAttachments();
  const { files, isUploading } = attachments;
  const fileInputRef = useRef(null);
  const [text, setText] = useState("");
  const [mentions, setMentions] = useState([]);
  const references = useChatReferences();

  useTableRealtime("transmittal_messages", {
    invalidateKeys: transmittalId ? [transmittalMessagesKey(transmittalId)] : [],
    debounceMs: 300,
  });

  const messagesQuery = usePagedChat({
    queryKey: transmittalMessagesKey(transmittalId),
    fetchPage: ({ before, limit }) => transmittalChatService.listMessagesPage(transmittalId, { before, limit }),
    enabled: !!transmittalId,
  });
  const { data: everyone = [] } = useQuery({
    queryKey: transmittalChatPeopleKey,
    queryFn: () => transmittalChatService.listPeople(),
    staleTime: 5 * 60 * 1000,
  });
  const messages = messagesQuery.messages;
  const cards = useReferenceCards(messages);
  const became = useMessageTasks("TRANSMITTAL", messages);
  const makeTask = useMakeTask("TRANSMITTAL");
  const people = everyone.filter((p) => p.id !== user?.id);

  const [highlightId, setHighlightId] = useState(null);
  const [mentionCheck, setMentionCheck] = useState(0);
  const checkedMention = useRef(0);
  const sectionRef = useRef(null);
  useEffect(() => {
    if (focusOnMount) sectionRef.current?.scrollIntoView?.({ block: "start" });
  }, [focusOnMount]);
  useEffect(() => {
    if (!focusOnMount || !transmittalId) return undefined;
    let live = true;
    queryClient
      .invalidateQueries({ queryKey: transmittalMessagesKey(transmittalId) })
      .finally(() => live && setMentionCheck((n) => n + 1));
    return () => {
      live = false;
    };
  }, [focusOnMount, transmittalId, queryClient]);
  useEffect(() => {
    if (mentionCheck === checkedMention.current) return;
    checkedMention.current = mentionCheck;
    const target = [...messages].reverse().find((m) => m.metadata?.mentions?.some((p) => p.id === user?.id));
    if (!target) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- marks the mentioned message once the refetch lands
    setHighlightId(target.id);
    document.querySelector(`[data-message-id="${target.id}"]`)?.scrollIntoView?.({ block: "center" });
  }, [mentionCheck, messages, user?.id]);

  const postMutation = useMutation({
    mutationFn: ({ content, uploaded }) =>
      transmittalChatService.postMessage(transmittalId, user?.id, content, { attachments: uploaded, mentions, references: toStoredReferences(references.items) }),
    onSuccess: () => {
      setText("");
      setMentions([]);
      attachments.clear();
      references.clear();
    },
    onError: (err) => toast.error(refusal(err)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: transmittalMessagesKey(transmittalId) }),
  });
  const isPosting = isUploading || postMutation.isPending;

  const handlePost = async () => {
    const content = text.trim();
    if ((!content && files.length === 0 && references.items.length === 0) || isPosting) return;
    let uploaded = [];
    try {
      uploaded = await attachments.upload();
    } catch (err) {
      toast.error(`Could not upload the file. ${refusal(err)}`);
      return;
    }
    postMutation.mutate({ content, uploaded });
  };

  return (
    <section
      ref={sectionRef}
      id="transmittal-chat"
      data-testid="transmittal-chat"
      aria-label="Transmittal chat"
      className={cn("flex h-[32rem] min-h-0 flex-col rounded-xl border border-border bg-card", className)}
    >
      <div className="flex items-center gap-2 border-b border-border/60 px-4 py-3">
        <MessagesSquare size={14} className="text-muted-foreground" />
        <h3 className="text-sm font-semibold text-foreground">Chat</h3>
      </div>

      <ChatScroller
        firstKey={messages[0]?.id}
        lastKey={messages[messages.length - 1]?.id}
        lastIsMine={messages[messages.length - 1]?.author?.id === user?.id}
        hasMore={messagesQuery.hasMore}
        isFetchingMore={messagesQuery.isFetchingMore}
        onLoadMore={messagesQuery.loadMore}
      >
        {messagesQuery.isLoading ? (
          <div className="flex justify-center py-8">
            <Spinner />
          </div>
        ) : messagesQuery.isError ? (
          <QueryError title="Couldn't load the chat." onRetry={messagesQuery.refetch} />
        ) : messages.length === 0 ? (
          <EmptyState
            icon={MessagesSquare}
            title="No messages yet"
            description={canPost ? "Talk about this slip here. Type @ to mention someone." : "Nothing has been said about this slip."}
            className="py-10"
          />
        ) : (
          <ul className="space-y-3">
            {messages.map((m) => (
              <Message key={m.id} message={m} cards={cards} tasks={became.get(m.id)} make={makeTask} highlighted={m.id === highlightId} />
            ))}
          </ul>
        )}
      </ChatScroller>

      {canPost && (
        <form
          className="shrink-0 border-t border-border/50 px-4 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            handlePost();
          }}
        >
          <FileInput ref={fileInputRef} multiple accept={ALLOWED_EXTENSIONS_STRING} onFiles={attachments.addFiles} />
          <BrochureLibraryPicker compact disabled={isPosting} onPick={attachments.addLinked} />
          <FileLibraryPicker compact disabled={isPosting} onPick={attachments.addLinked} />
          {files.length > 0 && (
            <div className="mb-2">
              <AttachmentPreviews files={files} onRemove={attachments.removeFile} disabled={isPosting} />
            </div>
          )}
          <PendingReferences references={references} onTextChange={setText} disabled={isPosting} className="mb-2" />
          <div className="flex w-full min-w-0 max-w-full flex-col rounded-2xl border border-border bg-card p-1.5 ring-mauve-8/20 transition-shadow focus-within:ring-2">
            <MentionTextarea
              rows={2}
              aria-label="Message"
              value={text}
              onChange={setText}
              people={people}
              mentions={mentions}
              onMentionsChange={setMentions}
              onPaste={(e) => {
                attachments.addFromPaste(e);
                references.onPaste(e);
              }}
              onEnterSubmit={handlePost}
              autoFocus={focusOnMount}
              disabled={isPosting}
              placeholder="Message about this slip — type @ to mention someone"
              className="custom-scrollbar block w-full resize-none border-none bg-transparent px-3 py-2.5 text-sm shadow-none outline-none focus-visible:ring-0 disabled:opacity-50"
            />
            <div className="flex items-center justify-between px-2 pb-0.5 pt-1">
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  title={`Attach files (max ${attachments.max})`}
                  aria-label="Attach files"
                  disabled={isPosting || files.length >= attachments.max}
                  onClick={() => fileInputRef.current?.open()}
                  className="h-auto w-auto text-muted-foreground transition-colors hover:bg-transparent hover:text-foreground disabled:opacity-40"
                >
                  <Paperclip size={15} />
                </Button>
                <AttachReferenceButton references={references} disabled={isPosting} />
                <EmojiPicker onSelect={(emoji) => setText((prev) => prev + emoji)} disabled={isPosting} />
                <span className="flex items-center gap-1 text-[10px] font-medium text-muted-foreground">
                  <Clock size={10} /> Enter to send
                </span>
              </div>
              <Button
                type="submit"
                size="sm"
                disabled={(!text.trim() && files.length === 0 && references.items.length === 0) || isPosting}
                className="h-8 gap-2 rounded-xl px-4 font-bold"
              >
                {isUploading ? (
                  <>
                    <Spinner size="sm" /> Uploading
                  </>
                ) : isPosting ? (
                  "..."
                ) : (
                  <>
                    Send <Send size={14} />
                  </>
                )}
              </Button>
            </div>
          </div>
        </form>
      )}
      <MakeTaskForms make={makeTask} />
    </section>
  );
}
