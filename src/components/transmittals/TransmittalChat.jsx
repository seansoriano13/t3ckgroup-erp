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
import { AttachmentList, AttachmentPreviews } from "@/components/ui/Attachments";
import MentionTextarea, { NoteText } from "@/components/ui/MentionTextarea";
import ChatScroller from "@/components/ui/ChatScroller";
import { useFileAttachments } from "@/hooks/useFileAttachments";
import { usePagedChat } from "@/hooks/usePagedChat";
import { useTableRealtime } from "@/hooks/useTableRealtime";
import { ALLOWED_EXTENSIONS_STRING } from "@/utils/attachments";
import { formatDateWith } from "@/utils/formatDate";
import { transmittalChatService } from "@/services/transmittalChatService";
import { refusal } from "@/components/purchase-request/requestHooks";
import { transmittalChatPeopleKey, transmittalMessagesKey } from "./transmittalKeys";

function formatWhen(iso) {
  if (!iso) return "";
  return formatDateWith(iso, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }, { time: true });
}

// A message is only what a person wrote: no event lines on a slip's Chat.
const Message = memo(function Message({ message, highlighted = false }) {
  return (
    <li
      className={cn("flex gap-2.5 rounded-lg transition-colors duration-700", highlighted && "bg-mauve-3")}
      data-testid="transmittal-message"
      data-message-id={message.id}
      data-highlighted={highlighted || undefined}
    >
      <Avatar name={message.author?.name || "?"} src={message.author?.avatar_path} size="sm" />
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-semibold text-muted-foreground">
          {message.author?.name || "Someone"}
          <span className="font-normal text-muted-foreground/60">
            {" · "}
            {formatWhen(message.created_at)}
          </span>
        </p>
        <NoteText content={message.content} mentions={message.metadata?.mentions} className="text-sm break-words text-foreground" />
        <AttachmentList attachments={message.metadata?.attachments} className={message.content ? "mt-2" : "mt-1"} />
      </div>
    </li>
  );
});


