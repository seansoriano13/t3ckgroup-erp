import { memo, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Clock, MessagesSquare, Paperclip, Send, Sparkles } from "lucide-react";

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
import { AttachmentList, AttachmentPreviews, UploadProgress } from "@/components/ui/Attachments";
import MentionTextarea, { NoteText } from "@/components/ui/MentionTextarea";
import ChatScroller from "@/components/ui/ChatScroller";
import { useFileAttachments } from "@/hooks/useFileAttachments";
import { usePagedChat } from "@/hooks/usePagedChat";
import { useTableRealtime } from "@/hooks/useTableRealtime";
import { ALLOWED_EXTENSIONS_STRING } from "@/utils/attachments";
import { getPermissionContext, isViewOnlyIpas } from "@/utils/permissions";
import { formatDateWith } from "@/utils/formatDate";
import { ipasChatService } from "@/services/ipasChatService";
import { AttachReferenceButton, PendingReferences, ReferenceCards } from "@/components/chat/References";
import { useChatReferences, useReferenceCards } from "@/components/chat/useChatReferences";
import MakeTaskForms from "@/components/chat/MakeTaskForms";
import { BecameTask, MakeTaskButtons } from "@/components/chat/MessageTasks";
import { useMakeTask } from "@/components/chat/useMakeTask";
import { useMessageTasks } from "@/components/chat/useMessageTasks";
import { toStoredReferences } from "@/services/chatReferenceService";
import { refusal } from "@/components/purchase-request/requestHooks";
import { ipasChatPeopleKey, ipasMessagesKey } from "./ipasKeys";

function formatWhen(iso) {
  if (!iso) return "";
  return formatDateWith(iso, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }, { time: true });
}

const CHANGE_LABELS = {
  kind: "Kind",
  paid_on: "Paid on",
  charged_on: "Date",
  amount: "Amount",
  percent_of_order: "% of order",
  forex_rate: "Forex rate",
  php_debited: "Pesos debited",
  charge_fee_php: "Bank charge",
  doc_stamp_php: "Doc stamp",
  misc_fee_php: "Misc fee",
  method: "Method",
  method_other: "Method (other)",
  check_no: "Check no.",
  proof_files: "Proof files",
  attachment: "Attachment",
  priority: "Priority",
  note: "Note",
};
const MONEY_KEYS = new Set(["amount", "php_debited", "charge_fee_php", "doc_stamp_php", "misc_fee_php"]);

function changeLabel(key) {
  return CHANGE_LABELS[key] || key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

function changeValue(key, value) {
  if (value === null || value === undefined || value === "") return "none";
  if (typeof value === "number") {
    if (MONEY_KEYS.has(key)) return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (key === "percent_of_order") return `${value}%`;
  }
  return String(value);
}

// An edit line: each changed field with its old value muted and struck through and its new value in
// normal ink on a light tint. Only changed fields are listed (the database sends only those).
function ChangeList({ changes }) {
  const rows = Object.entries(changes || {});
  if (!rows.length) return null;
  return (
    <dl className="mt-1 space-y-0.5 text-sm" data-testid="ipas-event-changes">
      {rows.map(([key, change]) => (
        <div key={key} className="flex flex-wrap items-baseline gap-x-2" data-change={key}>
          <dt className="text-xs text-muted-foreground">{changeLabel(key)}</dt>
          <dd className="flex flex-wrap items-baseline gap-x-1.5 break-words">
            <del className="text-muted-foreground line-through decoration-muted-foreground/60" data-testid="change-from">
              {changeValue(key, change?.from)}
            </del>
            <span className="text-muted-foreground" aria-hidden="true">
              {"→"}
            </span>
            <ins className="rounded bg-mauve-4 px-1 text-foreground no-underline" data-testid="change-to">
              {changeValue(key, change?.to)}
            </ins>
          </dd>
        </div>
      ))}
    </dl>
  );
}

// An event line is posted by the database (a status change), never typed: it reads like the Purchase
// Request chat's event lines, quiet and in italics, under whoever made the change.
const Message = memo(function Message({ message, cards, tasks, make, highlighted = false }) {
  const isEvent = !!message.metadata?.event;
  const changes = isEvent && message.metadata?.changes && Object.keys(message.metadata.changes).length ? message.metadata.changes : null;
  // With a change list the sentence stops at the closing bracket: the list carries the rest.
  const cut = changes && message.content ? message.content.indexOf("): ") : -1;
  const lead = cut > -1 ? message.content.slice(0, cut + 1) : message.content;
  return (
    <li
      className={cn("group/message flex gap-2.5 rounded-lg transition-colors duration-700", highlighted && "bg-mauve-3")}
      data-testid="ipas-message"
      data-message-id={message.id}
      data-event={message.metadata?.event || undefined}
      data-highlighted={highlighted || undefined}
    >
      {isEvent ? (
        <div className="flex size-6 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground" aria-hidden="true">
          <Sparkles size={12} />
        </div>
      ) : (
        <Avatar employeeId={message.author?.id} name={message.author?.name || "?"} src={message.author?.avatar_path} size="sm" />
      )}
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-semibold text-muted-foreground">
          {message.author?.name || (isEvent ? "System" : "Someone")}
          <span className="font-normal text-muted-foreground/60">
            {" · "}
            {formatWhen(message.created_at)}
          </span>
        </p>
        <NoteText
          content={lead}
          mentions={message.metadata?.mentions}
          className={cn("text-sm break-words", isEvent ? "text-muted-foreground italic" : "text-foreground")}
        />
        {changes ? <ChangeList changes={changes} /> : null}
        <AttachmentList attachments={message.metadata?.attachments} className={message.content ? "mt-2" : "mt-1"} />
        <ReferenceCards references={message.metadata?.recordRefs} cards={cards} className="mt-1.5" />
        <BecameTask tasks={tasks} className="mt-1.5" />
        <MakeTaskButtons make={make} message={message} />
      </div>
    </li>
  );
});

/**
 * The IPAS's own Chat. Everyone who can open the IPAS reads and posts here, and can
 * mention anyone else who can open it. Who is notified is the database's call: the
 * people mentioned; otherwise whoever raised the IPAS and everyone who posted before.
 *
 * `focusOnMount` (a chat notification opened the IPAS) refetches the thread and marks
 * the newest message that mentions the reader.
 */
export default function IpasChat({ ipasId, focusOnMount = false, className = "" }) {
  const { user } = useAuth();
  // View only reads the chat and posts nothing (#1849).
  const canPost = !isViewOnlyIpas(getPermissionContext(user));
  const queryClient = useQueryClient();
  const attachments = useFileAttachments();
  const { files, isUploading } = attachments;
  const fileInputRef = useRef(null);
  const [text, setText] = useState("");
  const [mentions, setMentions] = useState([]);
  const references = useChatReferences();

  useTableRealtime("ipas_messages", {
    invalidateKeys: ipasId ? [ipasMessagesKey(ipasId)] : [],
    debounceMs: 300,
  });

  const messagesQuery = usePagedChat({
    queryKey: ipasMessagesKey(ipasId),
    fetchPage: ({ before, limit }) => ipasChatService.listMessagesPage(ipasId, { before, limit }),
    enabled: !!ipasId,
  });
  const { data: everyone = [] } = useQuery({
    queryKey: ipasChatPeopleKey,
    queryFn: () => ipasChatService.listPeople(),
    staleTime: 5 * 60 * 1000,
  });
  const messages = messagesQuery.messages;
  const cards = useReferenceCards(messages);
  const became = useMessageTasks("IPAS", messages);
  const makeTask = useMakeTask("IPAS");
  const people = everyone.filter((p) => p.id !== user?.id);

  const [highlightId, setHighlightId] = useState(null);
  const [mentionCheck, setMentionCheck] = useState(0);
  const checkedMention = useRef(0);
  const sectionRef = useRef(null);
  useEffect(() => {
    if (focusOnMount) sectionRef.current?.scrollIntoView?.({ block: "start" });
  }, [focusOnMount]);
  useEffect(() => {
    if (!focusOnMount || !ipasId) return undefined;
    let live = true;
    queryClient
      .invalidateQueries({ queryKey: ipasMessagesKey(ipasId) })
      .finally(() => live && setMentionCheck((n) => n + 1));
    return () => {
      live = false;
    };
  }, [focusOnMount, ipasId, queryClient]);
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
      ipasChatService.postMessage(ipasId, user?.id, content, { attachments: uploaded, mentions, references: toStoredReferences(references.items) }),
    onSuccess: () => {
      setText("");
      setMentions([]);
      attachments.clear();
      references.clear();
    },
    onError: (err) => toast.error(refusal(err)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ipasMessagesKey(ipasId) }),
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
      id="ipas-chat"
      data-testid="ipas-chat"
      aria-label="IPAS chat"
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
            description={canPost ? "Talk about this IPAS here. Type @ to mention someone." : "Nothing has been said about this IPAS."}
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
          <UploadProgress attachments={attachments} className="mb-2" />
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
              placeholder="Message about this IPAS — type @ to mention someone"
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
