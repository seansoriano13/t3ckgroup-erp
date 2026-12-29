import { FileInput } from "@/components/ui/FileInput";
import { ExternalLink } from "@/components/ui/external-link";
import { useState, useRef, useEffect, useMemo, useCallback } from "react";
import { Dialog } from "@/components/ui/dialog";
import CopyLinkButton from "@/components/ui/CopyLinkButton";
import { copyCurrentLink } from "@/lib/copyCurrentLink";
import { RecordModalContent, RECORD_HEADER_BUTTON, RECORD_FOOTER_CLASS } from "@/components/ui/record-modal";
import { recordWindowSkeleton } from "@/components/record/RecordWindowSkeleton";
import RecordMoreMenu from "@/components/record/RecordMoreMenu";
import TabGroup from "@/components/ui/TabGroup";
import toast from "react-hot-toast";
import {
  X,
  CheckCircle2,
  Star,
  Calendar,
  FileText,
  Check,
  Trash2,
  Clock,
  Plus,
  User,
  Edit3,
  ShieldCheck,
  XCircle,
  Columns2,
  Send,
  Paperclip,
  ImageIcon,
  Zap,
  BookmarkPlus,
  Users,
} from "lucide-react";
import Spinner from "@/components/ui/Spinner";
import Dropdown from "@/components/ui/Dropdown";
import { FilterTriggerButton, FilterOptionList } from "@/components/ui/FilterDropdown";
import StatusBadge from "../../../components/StatusBadge";
import { Button } from "@/components/ui/button";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { Checkbox } from "@/components/ui/checkbox";
import { meetingRequestService } from "@/services/meetingRequestService";
import { Input } from "@/components/ui/input";
import ChecklistTaskRenderer from "../../../components/ChecklistTaskRenderer";
import GradeSelector from "../../../components/GradeSelector";
import { confirmDeleteToast, confirmActionToast } from "../../../components/ui/CustomToast";
import { activeChatService } from "../../../services/tasks/activeChatService";
import { formatDateOnly, formatDueDate } from "@/utils/formatDate";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { groupTaskActivityService } from "@/services/groupTaskActivityService";
import ChatScroller from "@/components/ui/ChatScroller";
import { usePagedChat, patchPagedMessage } from "@/hooks/usePagedChat";
import { groupTaskService } from "@/services/groupTaskService";
import { storageService } from "@/services/storageService";
import { MessageCircle, Link2 } from "lucide-react";
import HistoryTimeline from "@/components/HistoryTimeline";
import { useAuth } from "@/context/AuthContext";
import Avatar from "@/components/Avatar";
import { useEmployeeAvatarMap } from "@/hooks/useEmployeeAvatarMap";
import { cn } from "@/lib/utils";
import { groupRoleService } from "@/services/groupRoleService";
import GroupRoleManagerModal from "./GroupRoleManagerModal";
import GroupTaskMemberRail from "./GroupTaskMemberRail";
import GroupTaskMemberPanel from "./GroupTaskMemberPanel";
import GroupTaskReferences from "./GroupTaskReferences";
import { groupTaskTemplateService } from "@/services/groupTaskTemplateService";
import { computeDueDateOffsetDays } from "../utils/templateApply";
import { getDueCountdown, dueToneClass, dueDateInputValue, dueDateFromInput } from "../utils/dueCountdown";
import SaveGroupTaskTemplateModal from "./SaveGroupTaskTemplateModal";
import {
  hasChecklistContent,
  cleanChecklistForSave,
  resolveAssignment,
} from "@/utils/checklist";
import EmojiPicker from "@/components/ui/EmojiPicker";
import ReplyPreviewBar from "@/components/ui/ReplyPreviewBar";
import ReplyQuote from "@/components/ui/ReplyQuote";
import { canUnsend, isMessageRemoved } from "@/utils/chatUnsend";
import { chatUnsendService } from "@/services/chatUnsendService";
import SwipeToReplyWrapper from "@/components/ui/SwipeToReplyWrapper";
import { buildReplySnapshot } from "@/utils/chatReply";
import MentionTextarea from "@/components/ui/MentionTextarea";
import { supabase } from "@/lib/supabase";
import { notificationService } from "@/services/notificationService";
import { useFileAttachments } from "@/hooks/useFileAttachments";
import SorLink from "@/components/sor/SorLink";
import SorChatPane from "./SorChatPane";
import { AttachReferenceButton, PendingReferences, ReferenceCards } from "@/components/chat/References";
import { useChatReferences, useReferenceCards } from "@/components/chat/useChatReferences";
import MakeTaskForms from "@/components/chat/MakeTaskForms";
import { BecameTask, CameFromChat } from "@/components/chat/MessageTasks";
import { useMakeTask } from "@/components/chat/useMakeTask";
import { useMessageTasks } from "@/components/chat/useMessageTasks";
import { toStoredReferences } from "@/services/chatReferenceService";
import GroupTaskCalendarButton from "./GroupTaskCalendarButton";
import { useGroupTaskCalendarAction } from "./useGroupTaskCalendarAction";
import { AttachmentPreviews, AttachmentList } from "@/components/ui/Attachments";
import {
  ALLOWED_MIME_TYPES,
  ALLOWED_EXTENSIONS_STRING,
  MAX_ATTACHMENT_BYTES,
  MAX_VIDEO_BYTES,
  isAllowedAttachment,
  isOverLimit,
  sizeLimitMessage,
  formatBytes,
} from "@/utils/attachments";
import { TASK_STATUS } from "@/constants/status";
import ReadOnlyTaskBanner from "@/components/ReadOnlyTaskBanner";
import GroupTaskYourMove from "@/components/GroupTaskYourMove";

import { Textarea } from "@/components/ui/textarea";
import { FieldBox } from "@/components/ui/FieldBox";
import { CAPTION_BASE } from "@/lib/captionStyle";
import { isGroupTaskEvaluator } from "../../../utils/groupTaskEvaluator";
import { isSuperAdminRow } from "../../../utils/personAccess";
import { RecordBackButton, RecordOnScreen } from "@/components/record/recordBack";
import { useUnsavedRecordWork } from "@/hooks/useRecordTrail";
export default function GroupTaskDetailModal({
  isOpen,
  onClose,
  task,
  currentUserId,
  onMarkDone,
  onOpenRateModal,
  onDelete,
  onRevertDone,
  isMarkingDone,
  isReverting,
  isDeleting,
  isSuperAdmin,
  isHead,
  isHr,
  canManage = false,
  employees = [],
  onChangeEvaluator,
  isChangingEvaluator,
  onSendToEvaluation,
  onReopen,
  isReopening,
  isSendingToEvaluation,
  onAddMember,
  isAddingMember,
  onUpdateMember,
  onRemoveMember,
  isUpdatingMember,
  isRemovingMember,
  onVerify,
  onReject,
  isVerifying,
  isRejecting,
  onInlineCheck,
  onUpdateTask,
  isUpdatingTask,
  onAddAttachment,
  isUploadingAttachment,
  searchTerm,
}) {
  const [isSplitScreen, setIsSplitScreen] = useState(false);
  // #1361: one Calendar action for the header button and the phone More menu.
  const calendar = useGroupTaskCalendarAction(task);
  const [activeTab, setActiveTab] = useState("overview");
  const [showRejectForm, setShowRejectForm] = useState(false);
  const [rejectRemarks, setRejectRemarks] = useState("");

  // --- Inline chat state ---
  const { user } = useAuth();
  // #1254: the cancel dialog offers to take the Group Task's live Calendar entry with it.
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [alsoCancelActivity, setAlsoCancelActivity] = useState(true);
  const { data: liveActivity = null } = useQuery({
    queryKey: ["group-task-live-activity", task?.id],
    queryFn: () => meetingRequestService.liveGroupTaskActivity(task.id),
    enabled: !!task?.id,
  });
  const queryClient = useQueryClient();
  const fileInputRef = useRef(null);
  const [messageContent, setMessageContent] = useState("");
  const [mentions, setMentions] = useState([]);
  const [replyingTo, setReplyingTo] = useState(null);
  const references = useChatReferences();
  const { clear: clearReferences } = references;
  const attachmentState = useFileAttachments();
  const {
    files: attachments,
    isUploading,
    addFiles,
    addFromPaste,
    removeFile: removeAttachment,
    clear: clearAttachments,
  } = attachmentState;
  const avatarMap = useEmployeeAvatarMap();
  


  const [isEditingTask, setIsEditingTask] = useState(false);
  const [taskEditDraft, setTaskEditDraft] = useState({ title: "", description: "", dueDate: "", startDate: "", leadTime: "" });

  const [isRoleManagerOpen, setIsRoleManagerOpen] = useState(false);
  // Covers the whole pick → Cloudinary upload → persist round trip for the
  // member-submission attachment picker below — isUploadingAttachment alone
  // only reflects the (fast) DB write, leaving the slow Cloudinary upload
  // with no visible feedback at all.
  const [isUploadingMemberFile, setIsUploadingMemberFile] = useState(false);
  const [selectedMemberId, setSelectedMemberId] = useState(null);
  // Holds the in-progress edit for the selected member, or a brand new member
  // when `id` is null. One shape covers both so the shared panel does not need
  // to know which case it is rendering.
  const [draft, setDraft] = useState(null);
  const [isSaveTemplateModalOpen, setIsSaveTemplateModalOpen] = useState(false);

  const { data: roles = [], isLoading: isRolesLoading } = useQuery({
    queryKey: ["groupRoles"],
    queryFn: groupRoleService.getRoles,
    enabled: isOpen,
  });

  const saveTemplateMutation = useMutation({
    mutationFn: (name) => {
      const draftMembers = (task.members || []).map(m => {
        const { description, checklist } = resolveAssignment(m);
        return {
          employeeId: m.employee_id,
          taskDescription: description,
          checklist: m.checklist || (checklist.length > 0 ? checklist : null),
          role: m.role || "",
          customRole: m.custom_role || "",
        };
      });

      return groupTaskTemplateService.createTemplate({
        name,
        title: task.title?.trim() || null,
        description: task.description?.trim() || null,
        dueDateOffsetDays: task.due_date ? computeDueDateOffsetDays(task.due_date) : null,
        createdBy: user.id,
        members: draftMembers,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["groupTaskTemplates"] });
      toast.success("Template saved.");
      setIsSaveTemplateModalOpen(false);
    },
    onError: (err) => toast.error(err.message),
  });

  const handleEditClick = (member) => {
    if (isReadOnly) return;
    // Resolved rather than read raw, so editing a row that predates the 0016
    // backfill does not drop its serialised checklist into the description box
    // and then save it back as prose.
    const { description, checklist } = resolveAssignment(member);
    const resolvedChecklist = member.checklist || (checklist.length > 0 ? checklist : null);
    setDraft({
      id: member.id,
      employeeId: member.employee_id,
      taskDescription: description,
      checklist: resolvedChecklist,
      showChecklist: Boolean(resolvedChecklist && (Array.isArray(resolvedChecklist) ? resolvedChecklist.length > 0 : true)),
      role: member.role || "",
      customRole: member.custom_role || "",
    });
  };

  const handleStartAddMember = () => {
    if (isReadOnly) return;
    setSelectedMemberId(null);
    setDraft({
      id: null,
      employeeId: null,
      taskDescription: "",
      checklist: null,
      showChecklist: false,
      role: "",
      customRole: "",
    });
  };

  const handleCancelEdit = () => setDraft(null);

  const handleDraftChange = (field, value) =>
    setDraft((prev) => (prev ? { ...prev, [field]: value } : prev));

  const normaliseDraftChecklist = (value) => {
    return cleanChecklistForSave(value);
  };

  const handleSaveDraft = async () => {
    if (!draft || isReadOnly) return;
    // An assignment is valid with description text OR checklist items — the
    // old code required description text, which would now reject a
    // checklist-only assignment.
    if (!draft.taskDescription.trim() && !hasChecklistContent(draft.checklist))
      return;

    const payload = {
      taskDescription: draft.taskDescription.trim(),
      checklist: normaliseDraftChecklist(draft.checklist),
      role: draft.role,
      customRole: draft.customRole,
    };

    if (draft.id) {
      await onUpdateMember(draft.id, payload);
    } else {
      if (!draft.employeeId) return;
      await onAddMember({ employeeId: draft.employeeId, ...payload });
    }
    setDraft(null);
  };

  const handleStartTaskEdit = () => {
    if (isReadOnly) return;
    setTaskEditDraft({
      title: task.title || "",
      description: task.description || "",
      dueDate: dueDateInputValue(task.due_date),
      startDate: task.start_date || "",
      leadTime: task.lead_time || "",
    });
    setIsEditingTask(true);
  };

  const countdown = task?.status === "ACTIVE" ? getDueCountdown(task?.due_date) : null;

  const handleSaveTaskEdit = async () => {
    if (isReadOnly) return;
    if (!taskEditDraft.title.trim()) {
      toast.error("Title is required");
      return;
    }
    if (!taskEditDraft.startDate || !taskEditDraft.dueDate) {
      toast.error("Start Date and Due Date are required.");
      return;
    }
    const { dueDate, ...rest } = taskEditDraft;
    const payload =
      dueDate === dueDateInputValue(task.due_date)
        ? rest
        : { ...rest, dueDate: dueDateFromInput(dueDate, task.due_date) };
    await onUpdateTask(payload);
    setIsEditingTask(false);
  };

  const handleRemoveMember = (memberId) => {
    if (isReadOnly) return;
    confirmDeleteToast(
      "Remove Member",
      "Are you sure you want to remove this member from the task?",
      () => {
        onRemoveMember(memberId);
      },
    );
  };

  const { data: logs = [], isLoading: isLoadingLogs } = useQuery({
    queryKey: ["groupHistory", task?.id],
    queryFn: () => groupTaskService.getGroupTaskHistory(task.id),
    enabled: !!task?.id && isOpen && activeTab === "history",
  });

  const employeeOptions = useMemo(() => {
    return employees
      .filter((e) => !isSuperAdminRow(e))
      .map((e) => ({ value: e.id, label: e.name, department: e.department }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [employees]);

  // Resets the modal when it opens. The idiomatic alternative is to remount on
  // a `key`, but that is the caller's decision to make and it changes what
  // happens when the same task is reopened — a half-typed message survives a
  // remount-on-id and does not survive this. Both call sites are also not
  // alike: GlobalDetailManager mounts the modal only while it is open and so
  // resets for free, while the group-tasks page keeps it mounted forever and
  // depends on this. So the reset stays here until someone decides which
  // reopen behaviour they want.
  useEffect(() => {
    if (isOpen) {
      setIsSplitScreen(false);
      setActiveTab("overview");
      setSelectedMemberId(null);
      setShowRejectForm(false);
      setRejectRemarks("");
      setMessageContent("");
      setMentions([]);
      clearAttachments();
      clearReferences();

      setIsEditingTask(false);
      setReplyingTo(null);
      handleCancelEdit();
      setIsSaveTemplateModalOpen(false);
    }
  }, [isOpen, clearAttachments, clearReferences]);

  // --- Inline chat: fetch messages ---
  // Pages newest-first. The key extends ["chatMessages", "GROUP_TASK", id] so
  // prefix invalidations still reach it, yet stays apart from the chat list's
  // whole-thread query under the bare key.
  const chatKey = ["chatMessages", "GROUP_TASK", task?.id, "paged"];
  const chat = usePagedChat({
    queryKey: chatKey,
    fetchPage: ({ before, limit }) =>
      groupTaskActivityService.getCommentsPage(task.id, { before, limit, includeEvents: true }),
    enabled: !!task?.id && isOpen && isSplitScreen,
  });
  const rawMessages = chat.messages;
  const cards = useReferenceCards(rawMessages);
  const became = useMessageTasks("GROUP_TASK", rawMessages);
  const makeTask = useMakeTask("GROUP_TASK");
  const isLoadingChat = chat.isLoading;

  const { data: readReceipts = [] } = useQuery({
    queryKey: ["chatReadReceipts", "GROUP_TASK", task?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from("chat_read_receipts")
        .select("user_id, last_read_at")
        .eq("entity_type", "GROUP_TASK")
        .eq("entity_id", String(task.id));
      return data || [];
    },
    enabled: !!task?.id && isOpen && isSplitScreen,
  });

  const chatMessages = useMemo(() => {
    if (!rawMessages || rawMessages.length === 0) return [];
    
    // Calculate seenBy logic
    const userToLastSeenMsgId = {};
    for (const receipt of readReceipts) {
      if (receipt.user_id === user?.id) continue;
      
      const readAt = new Date(receipt.last_read_at).getTime();
      let latestMsg = null;
      for (const m of rawMessages) {
        if (new Date(m.createdAt).getTime() <= readAt) {
          if (!latestMsg || new Date(m.createdAt).getTime() > new Date(latestMsg.createdAt).getTime()) {
            latestMsg = m;
          }
        }
      }
      if (latestMsg) {
        if (latestMsg.authorId === receipt.user_id) {
          let latestNotTheirs = null;
          for (const m of rawMessages) {
            if (new Date(m.createdAt).getTime() <= readAt && m.authorId !== receipt.user_id) {
              if (!latestNotTheirs || new Date(m.createdAt).getTime() > new Date(latestNotTheirs.createdAt).getTime()) {
                latestNotTheirs = m;
              }
            }
          }
          if (latestNotTheirs) latestMsg = latestNotTheirs;
          else latestMsg = null;
        }

        if (latestMsg) {
          if (!userToLastSeenMsgId[latestMsg.id]) userToLastSeenMsgId[latestMsg.id] = [];
          const emp = employees.find(e => e.id === receipt.user_id);
          let name = emp?.name;
          if (!name) {
            const commentByThem = rawMessages.find(c => c.authorId === receipt.user_id);
            name = commentByThem ? commentByThem.authorName : "Unknown";
          }
          
          userToLastSeenMsgId[latestMsg.id].push({
            id: receipt.user_id,
            name: name,
            src: avatarMap.get(receipt.user_id)
          });
        }
      }
    }

    return rawMessages.map(m => ({
      ...m,
      seenBy: userToLastSeenMsgId[m.id] || []
    }));
  }, [rawMessages, readReceipts, user, employees, avatarMap]);

  const unsendMessage = async (message) => {
    if (!message?.id || !task?.id) return;
    const queryKey = ["chatMessages", "GROUP_TASK", task.id, "paged"];
    patchPagedMessage(queryClient, queryKey, message.id, (m) => ({
      ...m,
      content: "Message removed",
      metadata: { removed: true },
    }));
    try {
      await chatUnsendService.unsend("committee_task_activity", message.id);
    } catch (err) {
      console.error("Failed to unsend message:", err);
    }
    queryClient.invalidateQueries({ queryKey });
  };

  const toggleReaction = async (message, emoji) => {
    if (!message || !emoji || !task?.id) return;
    const currentReactions = message.metadata?.reactions || {};
    const usersWithEmoji = currentReactions[emoji] || [];
    const hasReacted = usersWithEmoji.includes(user?.id);

    const newReactions = { ...currentReactions };
    let isAdding = false;
    if (hasReacted) {
      newReactions[emoji] = usersWithEmoji.filter((id) => id !== user?.id);
      if (newReactions[emoji].length === 0) delete newReactions[emoji];
    } else {
      newReactions[emoji] = [...usersWithEmoji, user?.id];
      isAdding = true;
    }
    const newMetadata = { ...(message.metadata || {}), reactions: newReactions };
    const queryKey = ["chatMessages", "GROUP_TASK", task.id, "paged"];

    patchPagedMessage(queryClient, queryKey, message.id, (m) => ({ ...m, metadata: newMetadata }));

    try {
      const { error } = await supabase.rpc("toggle_chat_reaction", {
        p_table: "committee_task_activity",
        p_message_id: message.id,
        p_user_id: user?.id,
        p_emoji: emoji,
      });
      if (error) throw error;

      if (isAdding && message.authorId && message.authorId !== user?.id) {
        notificationService.createNotification({
          recipient_id: message.authorId,
          sender_id: user.id,
          type: "GROUP_TASK_REACTION",
          title: "New Reaction",
          message: `${user?.user_metadata?.name || user?.name || "Someone"} reacted with ${emoji} to your message`,
          reference_id: task.id,
        });
      }
    } catch (err) {
      console.error("Failed to toggle reaction:", err);
      queryClient.invalidateQueries({ queryKey });
    }
  };

  // Real-time subscription for inline chat
  useEffect(() => {
    if (!isSplitScreen || !task?.id || !isOpen) return;
    const channel = groupTaskActivityService.subscribeToActivity(
      task.id,
      () => {
        queryClient.invalidateQueries({
          queryKey: ["chatMessages", "GROUP_TASK", task.id],
        });
      },
      "-split",
    );
    return () => {
      groupTaskActivityService.unsubscribeFromActivity(channel);
    };
  }, [isSplitScreen, task?.id, isOpen, queryClient]);

  // Real-time listener for read receipts
  useEffect(() => {
    if (!isSplitScreen || !task?.id || !isOpen) return;

    const channel = supabase
      .channel(`read-receipts-grouptask-${task.id}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "chat_read_receipts",
          filter: `entity_id=eq.${task.id}`,
        },
        () => {
          queryClient.invalidateQueries({
            queryKey: ["chatReadReceipts", "GROUP_TASK", task.id],
          });
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [isSplitScreen, task?.id, isOpen, queryClient]);

  // --- Inline chat: send message mutation ---
  const sendMessageMutation = useMutation({
    mutationFn: ({ content, attachmentUrls = [], replyTo = null, messageMentions = [], recordRefs = [] }) => {
      const metadata = {};
      if (recordRefs.length > 0) metadata.recordRefs = recordRefs;
      if (attachmentUrls.length > 0) metadata.attachments = attachmentUrls;
      if (replyTo) metadata.replyTo = replyTo;
      if (messageMentions.length > 0) metadata.mentions = messageMentions;
      return groupTaskActivityService.addComment(
        task.id,
        user.id,
        content,
        Object.keys(metadata).length > 0 ? metadata : null,
      );
    },
    onSuccess: () => {
      setMessageContent("");
      clearAttachments();
      setMentions([]);
      setReplyingTo(null);
      references.clear();
      queryClient.invalidateQueries({
        queryKey: ["chatMessages", "GROUP_TASK", task?.id],
      });
      queryClient.invalidateQueries({ queryKey: ["activeChats", user?.id] });
    },
  });

  const handleSendMessage = useCallback(
    async (e) => {
      e?.preventDefault();
      const hasText = messageContent.trim();
      const hasFiles = attachments.length > 0;
      if ((!hasText && !hasFiles && references.items.length === 0) || !task?.id) return;
      if (isUploading || sendMessageMutation.isPending) return;
      try {
        let attachmentUrls = [];
        if (hasFiles) {
          attachmentUrls = await attachmentState.upload();
        }
        sendMessageMutation.mutate({ content: messageContent.trim(), attachmentUrls, replyTo: replyingTo, messageMentions: mentions, recordRefs: toStoredReferences(references.items) });
      } catch (err) {
        toast.error("Failed to upload chat attachments");
        console.error("Failed to upload chat attachments:", err);
      }
    },
    [messageContent, attachments, task?.id, isUploading, sendMessageMutation, replyingTo, mentions, attachmentState, references.items],
  );

  // Helper: time ago
  const timeAgo = (dateString) => {
    if (!dateString) return "";
    const d = new Date(dateString);
    const diffMs = new Date() - d;
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);
    if (diffMins < 1) return "Just now";
    if (diffMins < 60) return `${diffMins}m`;
    if (diffHours < 24) return `${diffHours}h`;
    if (diffDays < 7) return `${diffDays}d`;
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  };

  // Helper: render URLs as links
  const renderContent = (text, messageMentions = [], isMe = false) => {
    if (!text) return null;
    const urlRegex = /(https?:\/\/[^\s]+)/g;
    const names = (messageMentions || []).map((m) => m.name).filter(Boolean);
    const escaped = names.length > 0 ? names.slice().sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") : null;
    const mentionRegex = escaped ? new RegExp(`(@(?:${escaped}))`, "g") : null;

    const parts = text.split(urlRegex);
    return parts.map((part, i) => {
      if (urlRegex.test(part)) {
        return (
          <ExternalLink
            key={`url-${i}`}
            href={part}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-2 opacity-90 hover:opacity-100 break-all"
            onClick={(e) => e.stopPropagation()}
          >
            {part}
          </ExternalLink>
        );
      } else if (mentionRegex) {
        const mParts = part.split(mentionRegex);
        return mParts.map((mPart, j) => {
          if (/^@/.test(mPart) && names.some((n) => `@${n}` === mPart)) {
            return (
              <span
                key={`mention-${i}-${j}`}
                className={cn(
                  "rounded px-1 font-semibold",
                  isMe ? "bg-primary-foreground/20 text-primary-foreground" : "bg-primary/20 text-primary/90",
                )}
              >
                {mPart}
              </span>
            );
          }
          return <span key={`text-${i}-${j}`}>{mPart}</span>;
        });
      }
      return <span key={`text-${i}`}>{part}</span>;
    });
  };

  // Mark as read when opened (same pattern as TaskDetails)
  useEffect(() => {
    if (isOpen && task?.id && currentUserId) {
      activeChatService.markAsRead(currentUserId, "GROUP_TASK", task.id);
    }
  }, [isOpen, task?.id, currentUserId]);

  const resolveEmployeeName = (id) => {
    if (!id) return "Unknown";
    // 1. Try task members (most reliable for all users)
    const member = task.members?.find((m) => m.employee_id === id);
    if (member?.employee?.name) return member.employee.name;

    // 2. Fall back to the employees prop, fetched for every viewer
    const emp = employees.find((e) => e.id === id);
    if (emp?.name) return emp.name;

    return "Unknown";
  };

  // These two must sit above the `!task` early return below — hooks cannot be
  // called conditionally, so they read through `task?.` instead.
  // Memoised so the `|| []` fallback does not hand orderedMembers a fresh
  // array identity on every render.
  const members = useMemo(() => task?.members || [], [task?.members]);

  // The row a member opens this modal for is almost always their own, so it
  // goes first and starts selected rather than being hunted for in a list.
  const orderedMembers = useMemo(() => {
    const mine = members.filter((m) => m.employee_id === currentUserId);
    const others = members.filter((m) => m.employee_id !== currentUserId);
    return [...mine, ...others];
  }, [members, currentUserId]);

  /**
   * Which member the panel is actually showing.
   *
   * Derived rather than corrected in an effect. Both rules below used to run as
   * a setState after render, which paints one frame against a member who is no
   * longer there — and on a list that changes while the modal is open (a member
   * removed, a task reloaded) that frame is the one the viewer sees.
   *
   *   · Nothing selected yet — open on the first member. `orderedMembers` puts
   *     the viewer first, so that is normally themselves, and a head or HR who
   *     is not on the task lands on the top of the list instead.
   *   · The selected member is gone — fall back to the first. Held off while a
   *     draft is open, so an in-progress edit is not yanked out from under the
   *     person making it.
   */
  const effectiveMemberId = useMemo(() => {
    if (!isOpen) return selectedMemberId;
    if (!selectedMemberId) return orderedMembers[0]?.id ?? null;
    if (!draft && !orderedMembers.some((m) => m.id === selectedMemberId)) {
      return orderedMembers[0]?.id ?? null;
    }
    return selectedMemberId;
  }, [isOpen, orderedMembers, selectedMemberId, draft]);

  useUnsavedRecordWork(isOpen && isEditingTask, "Discard your changes to this Group Task?");

  if (!task) return recordWindowSkeleton({ label: "Group Task", isOpen, onClose });

  // A cancelled (or, if ever written, held) group task is a frozen record:
  // it opens for reading — including chat — but no member can be ticked, no
  // member added/edited/removed, and no task-level edit or delete may
  // happen. See issue #396. `status` here is the raw committee_tasks value,
  // not modeled by GROUP_TASK_STATUS, so the individual-task constants are
  // reused rather than duplicating the magic strings.
  const isReadOnly =
    task.status === TASK_STATUS.CANCELLED || task.status === TASK_STATUS.ON_HOLD;

  const isCreator = task.created_by === currentUserId;
  // Only heads, HR and Super Admins edit, add or remove members, and delete (#656).
  const canManageTask = canManage;
  // Who rates is not always who created: a Stage Action task is rated by the
  // SOR's Deal Owner.
  const isEvaluator = isGroupTaskEvaluator(task, currentUserId);
  // The creator, Super Admins and Heads can hand the rating to someone else,
  // which is also how a task made before evaluators existed gets one.
  const canChangeEvaluator =
    (isCreator || isSuperAdmin || isHead) &&
    !isReadOnly &&
    task.status !== "HR_VERIFIED" &&
    typeof onChangeEvaluator === "function";
  const evaluatorId = task.evaluator_id ?? task.created_by;
  const evaluatorName =
    task.evaluator?.name ||
    (evaluatorId === task.created_by ? task.creator?.name : null) ||
    employees.find((e) => e.id === evaluatorId)?.name ||
    "Unknown";
  const isHrPending = task.status === "HR_PENDING";
  const isHrVerified = task.status === "HR_VERIFIED";
  // Members can still mark their part done, or take it back, while the task waits
  // for its evaluator: taking it back reopens the task.
  const isOpenForWork =
    task.status === "ACTIVE" || task.status === "AWAITING_EVALUATION";
  const canSendToEvaluation =
    task.status === "ACTIVE" &&
    !isReadOnly &&
    typeof onSendToEvaluation === "function" &&
    (isCreator || isEvaluator || isSuperAdmin || isHead);
  // The server also checks that a Head shares the creator's department.
  const canReopen =
    task.status === TASK_STATUS.ON_HOLD &&
    (isCreator || isSuperAdmin || isHead) &&
    typeof onReopen === "function";
  const isCompletedOrBeyond =
    task.status === "COMPLETED" || isHrPending || isHrVerified;

  // Map display status: COMPLETED/HR_PENDING/HR_VERIFIED → "COMPLETED"
  const displayStatus = isCompletedOrBeyond ? "COMPLETED" : task.status;

  const selectedMember =
    orderedMembers.find((m) => m.id === effectiveMemberId) || null;

  const handleDelete = () => {
    if (isReadOnly) return;
    if (liveActivity) {
      setAlsoCancelActivity(true);
      setConfirmCancel(true);
      return;
    }
    confirmDeleteToast(
      "Delete Group Task",
      "Are you sure you want to delete this group task? This action cannot be undone.",
      () => {
        onDelete();
      },
    );
  };

  return (
    <>
    <ConfirmDialog
      open={confirmCancel}
      onOpenChange={setConfirmCancel}
      title="Delete Group Task"
      description="Are you sure you want to delete this group task? This action cannot be undone."
      confirmLabel="Confirm Deletion"
      tone="destructive"
      onConfirm={() => onDelete({ cancelActivity: alsoCancelActivity })}
    >
      <div className="flex items-center gap-2 text-sm">
        <Checkbox checked={alsoCancelActivity} onCheckedChange={(v) => setAlsoCancelActivity(!!v)} />
        Also cancel its Calendar entry
      </div>
    </ConfirmDialog>
    <Dialog key="window" open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <RecordModalContent
        showCloseButton={false}
        layer="record"
        className="flex flex-col"
      >
        {isOpen && <RecordOnScreen name={`Group Task: ${task.title}`} />}
        {/* CONTENT WRAPPER — split when isSplitScreen */}
        <div className={cn("flex flex-1 min-h-0 overflow-hidden", isSplitScreen ? "flex-row" : "flex-col")}>

        {/* TASK PANEL (left in split, full in normal) */}
        <div className="flex flex-col flex-1 min-h-0 min-w-0 overflow-hidden">

        {/* HEADER */}
        <div className="flex items-start justify-between px-6 pt-5 pb-4 border-b border-mauve-3/40 shrink-0 relative overflow-hidden bg-card max-sm:px-4 laptop:pt-3 laptop:pb-2">
          <div className="space-y-1 mt-1 flex-1 min-w-0 max-w-3xl">
            <div className="flex items-center justify-between mb-2.5 w-full">
              <div className="flex min-w-0 items-center gap-2">
                <RecordBackButton />
                <StatusBadge status={displayStatus} />
                {(isHrPending || isHrVerified) && (
                  <div
                    title={
                      isHrVerified ? "Verified by HR" : "Pending HR Verification"
                    }
                    className="flex items-center"
                  >
                    {isHrVerified ? (
                      <CheckCircle2 size={14} className="text-green-9" />
                    ) : (
                      <Clock size={14} className="text-amber-9" />
                    )}
                  </div>
                )}
              </div>
              {/* Edit button moved to footer */}
            </div>

            {isEditingTask ? (
              <div className="space-y-3 mt-2 animate-in fade-in slide-in-from-top-2 w-full pr-4">
                <div>
                  <FieldBox label="Title" className="mb-1 block" />
                  <Input 
                    value={taskEditDraft.title}
                    onChange={(e) => setTaskEditDraft(p => ({ ...p, title: e.target.value }))}
                    className="h-9 text-base font-bold bg-background/50 border-border/50 w-full"
                    placeholder="Task Title"
                  />
                </div>
                <div>
                  <FieldBox label="Description" className="mb-1 block" />
                  <Textarea
                    value={taskEditDraft.description}
                    onChange={(e) => setTaskEditDraft(p => ({ ...p, description: e.target.value }))}
                    className="h-20 min-h-0 resize-y rounded-lg px-3 py-2 text-[13px] md:text-[13px]"
                    placeholder="Task Description…"
                  />
                </div>
                <div className="flex flex-wrap gap-3">
                  {[
                    { key: "startDate", label: "Start Date", type: "date" },
                    { key: "dueDate", label: "Due Date", type: "date" },
                    { key: "leadTime", label: "Lead Time", type: "text", placeholder: "e.g. 120 calendar days" },
                  ].map(({ key, label, type, placeholder }) => (
                    <div key={key} className="w-48">
                      <FieldBox label={label} className="mb-1 block" />
                      <Input
                        type={type}
                        value={taskEditDraft[key]}
                        onChange={(e) => setTaskEditDraft(p => ({ ...p, [key]: e.target.value }))}
                        className="h-9 bg-background/50 border-border/50 text-sm"
                        placeholder={placeholder}
                      />
                    </div>
                  ))}
                </div>
                <div className="flex justify-end gap-2 pt-1">
                  <Button type="button" variant="ghost" size="sm" onClick={() => setIsEditingTask(false)} className="h-8 px-3 text-xs">
                    Cancel
                  </Button>
                  <Button type="button" size="sm" onClick={handleSaveTaskEdit} disabled={isUpdatingTask} className="h-8 px-4 text-xs">
                    {isUpdatingTask ? "Saving…" : "Save changes"}
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <h2 className="text-2xl font-black text-foreground tracking-tight leading-tight">
                  {task.title}
                </h2>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-semibold text-muted-foreground mt-2">
                  {task.start_date && (
                    <div className="flex items-center gap-1.5">
                      <Calendar size={14} className="text-mauve-9" /> Starts{" "}
                      {formatDateOnly(task.start_date)}
                    </div>
                  )}
                  {task.due_date && (
                    <div className="flex items-center gap-1.5">
                      <Calendar size={14} className="text-mauve-9" /> Due{" "}
                      {formatDueDate(task.due_date)}
                      {countdown && (
                        <span className={dueToneClass(countdown.tone)}>
                          ({countdown.label})
                        </span>
                      )}
                    </div>
                  )}
                  {task.lead_time && (
                    <div className="flex items-center gap-1.5">
                      <Clock size={14} className="text-mauve-9" /> Lead time{" "}
                      {task.lead_time}
                    </div>
                  )}
                </div>
                {task.opportunity_id && (
                  <div className="pt-2">
                    <SorLink opportunityId={task.opportunity_id} variant="inline" />
                  </div>
                )}
              </>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1 pl-3">
            {/* #1361: on phones Calendar, Chat and Copy link live in the More menu, so Close stays on screen */}
            <GroupTaskCalendarButton action={calendar.action} className="max-sm:hidden" />
            {calendar.dialog}
            {!isSplitScreen && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => {
                  window.dispatchEvent(
                    new CustomEvent("OPEN_CHAT_MODAL", {
                      detail: { entityId: task.id, entityType: "GROUP_TASK", entityTitle: task.title },
                    }),
                  );
                }}
                title="Open Conversation in Chat Modal"
                aria-label="Open Conversation in Chat Modal"
                className={cn(RECORD_HEADER_BUTTON, "text-mauve-9 hover:bg-mauve-3 hover:text-mauve-11 max-sm:hidden")}
              >
                <MessageCircle size={16} />
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => {
                setIsSplitScreen((prev) => !prev);
              }}
              className={cn(
                "hidden lg:inline-flex",
                RECORD_HEADER_BUTTON,
                isSplitScreen
                  ? "text-primary bg-primary/10 hover:bg-primary/20"
                  : "text-muted-foreground hover:text-foreground hover:bg-muted/80",
              )}
              title={isSplitScreen ? "Exit Split Screen" : "Split Screen (Task + Chat)"}
              aria-label={isSplitScreen ? "Exit Split Screen" : "Split Screen (Task + Chat)"}
            >
              <Columns2 size={14} />
            </Button>
            <CopyLinkButton size="icon" iconSize={16} className={cn(RECORD_HEADER_BUTTON, "max-sm:hidden")} />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onClose}
              className={cn(RECORD_HEADER_BUTTON, "text-muted-foreground hover:bg-muted hover:text-foreground")}
              aria-label="Close"
            >
              <X size={16} />
            </Button>
          </div>
        </div>

        {/* TABS (inside left panel) */}
        <TabGroup
          variant="underline"
          label="Group task sections"
          tabs={[
            { value: "overview", label: "Overview" },
            { value: "history", label: "History" },
          ]}
          activeTab={activeTab}
          onChange={setActiveTab}
          className="shrink-0 bg-card px-6 max-sm:px-4"
        />

        {/* TASK CONTENT */}
        <div className="overflow-y-auto min-h-0 custom-scrollbar bg-card/50 p-6 max-sm:p-4 laptop:py-4 space-y-8 flex-1">
          {activeTab === "overview" ? (
            <>
              {/* References pinned at the top (#1607): hand-made tasks only. Creator and managers edit. */}
              <CameFromChat taskKind="GROUP_TASK" taskId={task.id} fromChatKind={task.from_chat_kind} />

              <GroupTaskReferences task={task} canEdit={(isCreator || canManageTask) && !isReadOnly} />

              {isReadOnly && (
                <ReadOnlyTaskBanner
                  noun="Group Task"
                  held={task.status === TASK_STATUS.ON_HOLD}
                  heldAt={task.held_at}
                  cancelReason={task.cancel_reason}
                  canReopen={canReopen}
                />
              )}

              {/* The engine's Your move card (#1522): only while Group Tasks are Live and the viewer rates or verifies. */}
              {!isReadOnly && (isEvaluator || isSuperAdmin || isHr) && (
                <GroupTaskYourMove
                  task={task}
                  busy={isVerifying || isRejecting}
                  onRate={onOpenRateModal}
                  onVerify={() => onVerify()}
                  onReturn={() => setShowRejectForm(true)}
                />
              )}

              {/* Who rates it. Up here because it decides who the rating waits on. */}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span className={`${CAPTION_BASE} tracking-wider text-muted-foreground`}>
                  Evaluated by
                </span>
                {canChangeEvaluator ? (
                  <Dropdown
                    usePortal
                    className="w-full max-w-xs"
                    trigger={({ isOpen }) => (
                      <FilterTriggerButton
                        label={evaluatorName}
                        isActive
                        isOpen={isOpen}
                        icon={Users}
                        disabled={isChangingEvaluator}
                        className="h-9"
                      />
                    )}
                  >
                    {({ close }) => (
                      <FilterOptionList
                        options={employeeOptions}
                        value={evaluatorId}
                        onChange={(val) => {
                          close();
                          if (val && val !== evaluatorId) onChangeEvaluator(val);
                        }}
                        close={close}
                      />
                    )}
                  </Dropdown>
                ) : (
                  <span className="text-[13px] font-semibold text-foreground">{evaluatorName}</span>
                )}
              </div>

              {/* Description */}
              {!isEditingTask && task.description && (
                <div className="mb-2">
                  <p className="max-w-[70ch] text-[15px] text-foreground leading-relaxed whitespace-pre-wrap break-words">
                    {task.description}
                  </p>
                </div>
              )}

              {/* MEMBERS — detail / master. The selected assignment (the
                  viewer's own, on open) leads; the member rail sits to its
                  left, and below it on narrow screens. */}
              {/* On a phone the Created by line below already draws the rule, so the box drops its bottom edge rather than show two lines. */}
              <div className="flex flex-col xl:flex-row border border-border rounded-2xl overflow-hidden bg-card max-sm:rounded-none max-sm:border-x-0 max-sm:border-b-0 max-sm:bg-transparent">
                <div className="flex-1 flex flex-col min-w-0 min-h-0">
                  {draft ? (
                    <>
                      <div className="px-6 pt-4 shrink-0">
                        <h4 className="text-xs font-bold text-foreground uppercase tracking-widest">
                          {draft.id ? "Edit Assignment" : "Add New Member"}
                        </h4>
                      </div>

                      <GroupTaskMemberPanel
                        member={draft}
                        employeeOptions={employeeOptions}
                        roles={roles}
                        isRolesLoading={isRolesLoading}
                        onManageRoles={() => setIsRoleManagerOpen(true)}
                        onChange={handleDraftChange}
                        maxDueDate={task?.due_date}
                        canEditAssignment={!draft.id}
                      />

                      <div className="px-6 py-3 border-t border-border flex justify-end gap-2 shrink-0">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={handleCancelEdit}
                          className="h-8 px-4 rounded-lg text-xs"
                        >
                          Cancel
                        </Button>
                        <Button
                          type="button"
                          disabled={
                            isAddingMember ||
                            isUpdatingMember ||
                            (!draft.id && !draft.employeeId) ||
                            (!draft.taskDescription.trim() &&
                              !hasChecklistContent(draft.checklist))
                          }
                          onClick={handleSaveDraft}
                          className="h-8 px-6 rounded-lg text-xs"
                        >
                          {draft.id
                            ? isUpdatingMember
                              ? "Saving…"
                              : "Save changes"
                            : isAddingMember
                              ? "Adding…"
                              : "Add Member"}
                        </Button>
                      </div>
                    </>
                  ) : selectedMember ? (
                    (() => {
                      const member = selectedMember;
                      const isMe = member.employee_id === currentUserId;
                      const canSeeGrade = isCreator || isEvaluator || isSuperAdmin || isMe;
                      const showGrade =
                        isCompletedOrBeyond && canSeeGrade && member.grade > 0;

                      // resolveAssignment so rows predating the 0016 backfill,
                      // whose checklist is still inside task_description, render
                      // as a checklist rather than as a wall of JSON.
                      const {
                        description: memberDescription,
                        checklist: checklistItems,
                      } = resolveAssignment(member);
                      const hasUncheckedItems = checklistItems.some(
                        (i) => !i.checked,
                      );
                      const isDone = member.status === "DONE";

                      return (
                        <div className="flex-1 min-h-0 px-6 py-5 max-sm:px-3 flex flex-col gap-5">
                          {/* Identity + controls */}
                          <div className="flex items-start justify-between gap-2 border-b border-border/50 pb-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-extrabold text-sm text-foreground tracking-tight">
                                {member.employee?.name}
                              </span>
                              {isMe && (
                                <span className="text-label font-bold bg-primary text-primary-foreground px-2 py-0.5 rounded shadow-sm uppercase tracking-wider">
                                  You
                                </span>
                              )}
                              {/* Role lives on the rail row; here the
                                  assignment itself leads. */}
                              <span
                                className={`text-label font-bold px-2 py-0.5 rounded shadow-sm uppercase tracking-wider ${
                                  isDone
                                    ? "bg-green-9/10 text-green-10 border border-green-500/20"
                                    : "bg-warning/10 text-amber-10 border border-amber-500/20"
                                }`}
                              >
                                {member.status}
                              </span>
                            </div>

                            {!isReadOnly && (canManageTask || (isMe && isOpenForWork && member.status === "PENDING")) && (
                              <div className="flex items-center gap-1 shrink-0">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  onClick={() => handleEditClick(member)}
                                  className="rounded-lg text-muted-foreground hover:bg-violet-2 hover:text-violet-10"
                                  title="Edit Assignment"
                                  aria-label="Edit Assignment"
                                >
                                  <Edit3 size={14} />
                                </Button>
                                {canManageTask && (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-sm"
                                    onClick={() => handleRemoveMember(member.id)}
                                    disabled={isRemovingMember}
                                    className="rounded-lg text-muted-foreground hover:bg-destructive/5 hover:text-destructive"
                                    title="Remove Member"
                                    aria-label="Remove Member"
                                  >
                                    <Trash2 size={14} />
                                  </Button>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Description */}
                          <div className="flex flex-col gap-1.5">
                            <FieldBox label="Specific Task" className="block" />
                            {memberDescription?.trim() ? (
                              <div className="text-[13px] text-foreground bg-muted/20 p-4 rounded-xl border border-border/50 leading-relaxed whitespace-pre-wrap">
                                {memberDescription}
                              </div>
                            ) : (
                              <p className="text-[13px] text-muted-foreground italic">
                                No assignment details recorded.
                              </p>
                            )}
                          </div>

                          {/* Checklist — the assignee ticks their own items, and
                              only until they submit. DONE is what opens them to
                              grading, so the list has to freeze at the same
                              moment. */}
                          {checklistItems.length > 0 && (
                            <div className="flex flex-col gap-1.5">
                              <div className="flex items-center justify-between">
                                <FieldBox label="Checklist" className="block" />
                                <span className="text-label font-bold text-muted-foreground tabular-nums">
                                  {checklistItems.filter((i) => i.checked).length}
                                  /{checklistItems.length}
                                </span>
                              </div>
                              <div className="bg-muted/30 rounded-xl p-3 border border-border/50">
                                <ChecklistTaskRenderer
                                  description={member.checklist || checklistItems}
                                  syncKey={`member:${member.id}`}
                                  isOwner={isMe}
                                  disabled={!isMe || isDone || isReadOnly}
                                  searchTerm={searchTerm}
                                  onInlineCheck={(next) => {
                                    if (isReadOnly) return undefined;
                                    // The renderer shows the tick at once and
                                    // sends saves one at a time, newest last.
                                    const save = onInlineCheck
                                      ? onInlineCheck(member.id, next)
                                      : groupTaskService.updateMemberChecklist(
                                          member.id,
                                          next,
                                          task.id,
                                          currentUserId,
                                        );
                                    return Promise.resolve(save).catch((err) => {
                                      toast.error(err?.message || "Could not save that change. Try again.");
                                      throw err;
                                    });
                                  }}
                                />
                              </div>
                            </div>
                          )}

                          {/* The "no assignment details" fallback was merged into the description render block above */}

                          {/* Attachments Section */}
                          <div className="flex flex-col gap-2 mt-2">
                            <div className="flex items-center justify-between gap-3">
                              <div className="flex items-baseline gap-2 min-w-0">
                                <FieldBox label="Attachments" className="block" />
                                {member.attachments?.length > 0 && (
                                  <span className="text-label font-bold text-muted-foreground tabular-nums">
                                    {member.attachments.length}
                                  </span>
                                )}
                              </div>
                              {isMe && member.status === "PENDING" && isOpenForWork && (
                                <FileInput
                                  multiple
                                  accept={ALLOWED_EXTENSIONS_STRING}
                                  variant="outline"
                                  size="sm"
                                  disabled={isUploadingAttachment || isUploadingMemberFile}
                                  className="h-7 gap-1.5 rounded-lg px-2.5 text-[11px] font-semibold"
                                  onFiles={async (files) => {
                                    setIsUploadingMemberFile(true);
                                    try {
                                      for (const file of files) {
                                        if (!isAllowedAttachment(file)) {
                                          toast.error(`${file.name} is not a supported file type.`);
                                          continue;
                                        }
                                        if (isOverLimit(file)) {
                                          toast.error(`${file.name}: ${sizeLimitMessage(file)}.`);
                                          continue;
                                        }
                                        try {
                                          const descriptor = await storageService.uploadFileToCloudinary(file);
                                          await onAddAttachment(member.id, descriptor);
                                        } catch (err) {
                                          console.error(err);
                                          toast.error(`Failed to upload ${file.name}`);
                                        }
                                      }
                                    } finally {
                                      setIsUploadingMemberFile(false);
                                    }
                                  }}>
                                  <Paperclip size={12} />
                                  {isUploadingAttachment || isUploadingMemberFile ? "Uploading…" : "Add File"}
                                </FileInput>
                              )}
                            </div>

                            {member.attachments && member.attachments.length > 0 ? (
                              <AttachmentList
                                attachments={member.attachments}
                                className="p-3 bg-muted/20 rounded-xl border border-border/50"
                              />
                            ) : (
                              <div className="flex flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-border/70 bg-muted/10 px-4 py-5 text-center">
                                <Paperclip size={16} className="text-muted-foreground/50" />
                                <p className="text-[13px] text-muted-foreground">No attachments yet</p>
                                {isMe && member.status === "PENDING" && isOpenForWork && (
                                  <p className="text-[11px] text-muted-foreground/70">
                                    Images and documents up to {formatBytes(MAX_ATTACHMENT_BYTES)} each, videos up to {formatBytes(MAX_VIDEO_BYTES)}.
                                  </p>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Grade + actions */}
                          <div className="flex items-end justify-between gap-4 pt-1 mt-auto">
                            {showGrade ? (
                              <div className="flex-1">
                                <div className="text-label font-bold text-muted-foreground uppercase tracking-widest mb-1.5">
                                  Grade
                                </div>
                                <div className="flex flex-col gap-1.5">
                                  <GradeSelector grade={member.grade} finalized />
                                  {member.grade_remarks && (
                                    <div className="text-xs text-muted-foreground bg-card border border-border/50 p-2 rounded-lg italic">
                                      "{member.grade_remarks}"
                                    </div>
                                  )}
                                </div>
                              </div>
                            ) : (
                              <div />
                            )}

                            {isMe &&
                              member.status === "PENDING" &&
                              isOpenForWork && (
                                <Button
                                  onClick={() => onMarkDone(member.id)}
                                  disabled={isMarkingDone || hasUncheckedItems}
                                  title={
                                    hasUncheckedItems
                                      ? "Check all items first"
                                      : ""
                                  }
                                  className="ml-auto h-auto gap-1.5 rounded-lg bg-green-9 px-4 py-2 text-xs font-bold shadow-sm hover:bg-green-9"
                                >
                                  <CheckCircle2 size={16} />
                                  {isMarkingDone
                                    ? "Marking…"
                                    : "Submit for Review"}
                                </Button>
                              )}

                            {isDone && isOpenForWork && (
                              <Button
                                variant="outline"
                                onClick={() => onRevertDone(member.id)}
                                disabled={isReverting}
                                className={`ml-auto h-auto gap-1.5 rounded-lg border-amber-500/20 bg-warning/10 px-4 py-2 ${CAPTION_BASE} tracking-widest text-amber-10 hover:bg-warning/20`}
                              >
                                {isReverting ? "…" : "Revert"}
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    })()
                  ) : (
                    // py-6: below the side-by-side layout the line no longer sits flush against the Members bar.
                    <div className="flex-1 flex items-center justify-center px-4 py-6 text-center text-[13px] text-muted-foreground">
                      No members on this group task yet.
                    </div>
                  )}
                </div>

                <div className="order-first w-full shrink-0 border-b border-border xl:w-[220px] xl:border-b-0 xl:border-r xl:min-h-[420px]">
                  <GroupTaskMemberRail
                    members={orderedMembers}
                    selectedId={draft && !draft.id ? null : effectiveMemberId}
                    onSelect={(id) => {
                      setDraft(null);
                      setSelectedMemberId(id);
                    }}
                    onAdd={
                      canManageTask && !isReadOnly ? handleStartAddMember : undefined
                    }
                    currentUserId={currentUserId}
                    avatarMap={avatarMap}
                    resolveEmployee={(m) => ({
                      id: m.employee_id,
                      name: m.employee?.name,
                    })}
                    mode="detail"
                    chipsBelow="xl"
                    className="border-r-0"
                  />
                </div>
              </div>

              {/* HR Remarks */}
              {task.hr_remarks && (
                <div className="bg-destructive/10 border border-red-500/20 p-5 rounded-2xl mt-6 shadow-sm">
                  <h4 className="text-label font-bold text-destructive uppercase tracking-widest mb-2 flex items-center gap-1.5">
                    <FileText size={12} /> HR Remarks
                  </h4>
                  <p className="text-sm text-red-900 dark:text-red-200/90 leading-relaxed font-medium">
                    {task.hr_remarks}
                  </p>
                </div>
              )}

              {/* Who set it up — kept, but last: assignees open this to do
                  their part, not to see who filed it. */}
              <dl className="pt-5 border-t border-border">
                <dt className={`${CAPTION_BASE} tracking-wider text-muted-foreground`}>
                  Created by
                </dt>
                <dd className="mt-1 text-[13px] font-semibold text-foreground">
                  {task.creator?.name || "Unknown"}
                </dd>
              </dl>
            </>
          ) : (
            <div className="p-0">
              <HistoryTimeline
                logs={(logs || []).map((log) => {
                  // Pre-filter ratings based on visibility rules
                  const rawRatings = log.details?.ratings;
                  const visibleRatings = Array.isArray(rawRatings)
                    ? rawRatings
                        .filter((r) => {
                          if (isCreator || isEvaluator || isSuperAdmin) return true;
                          const member = task.members?.find(
                            (m) => m.id === r.memberId,
                          );
                          return member?.employee_id === currentUserId;
                        })
                        .map((r) => {
                          const member = task.members?.find(
                            (m) => m.id === r.memberId,
                          );
                          return {
                            ...r,
                            memberName: resolveEmployeeName(
                              member?.employee_id,
                            ),
                          };
                        })
                    : [];

                  const rawMembers = log.details?.members;
                  const formattedMembers = Array.isArray(rawMembers)
                    ? rawMembers.map((m) => ({
                        ...m,
                        name: resolveEmployeeName(m.employee_id),
                      }))
                    : [];

                  return {
                    ...log,
                    details: {
                      ...log.details,
                      ratings:
                        visibleRatings.length > 0 ? visibleRatings : null,
                      members:
                        formattedMembers.length > 0 ? formattedMembers : null,
                    },
                  };
                })}
                isLoading={isLoadingLogs}
                type="GROUP"
              />
            </div>
          )}
        </div>{/* End task content */}
        </div>{/* End task panel */}

        {/* INLINE CHAT PANEL */}
        {isSplitScreen && (
          <div className="w-[380px] shrink-0 flex flex-col bg-card border-l border-border">
            {/* Chat Header */}
            <div className="h-14 px-4 border-b border-border flex items-center gap-3 shrink-0 bg-card/80 backdrop-blur-sm">
              <div className="p-1.5 rounded-lg bg-primary/10">
                <MessageCircle size={14} className="text-primary" />
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="text-sm font-black truncate">Conversation</h3>
                <p className="text-label text-muted-foreground font-bold uppercase tracking-wider">Group Task Chat</p>
              </div>
            </div>

            {/* Messages Area */}
            <ChatScroller
              firstKey={chatMessages[0]?.id}
              lastKey={chatMessages[chatMessages.length - 1]?.id}
              lastIsMine={chatMessages[chatMessages.length - 1]?.authorId === user?.id}
              hasMore={chat.hasMore}
              isFetchingMore={chat.isFetchingMore}
              onLoadMore={chat.loadMore}
              scrollClassName="py-3 space-y-1"
            >
              {isLoadingChat ? (
                <div className="flex items-center justify-center h-full gap-2 text-muted-foreground italic text-xs">
                  <Spinner size="sm" /> Fetching messages…
                </div>
              ) : chatMessages.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full opacity-30 select-none gap-2">
                  <MessageCircle size={48} strokeWidth={1} />
                  <p className="text-sm font-black">Start a conversation</p>
                </div>
              ) : (
                chatMessages.map((m) => {
                  const isMe = m.authorId === user?.id;

                  if (m.type === "SYSTEM") {
                    return (
                      <div key={m.id} className="flex items-start gap-2 py-2 px-3 opacity-60">
                        <div className="w-5 h-5 rounded-full bg-muted flex items-center justify-center shrink-0 mt-0.5">
                          <Zap size={10} className="text-muted-foreground" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-[11px] text-muted-foreground italic leading-relaxed">{m.content}</p>
                          <p className="text-label text-muted-foreground/60 mt-0.5">{timeAgo(m.createdAt)}</p>
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={m.id}
                      data-chat-message-id={m.id}
                      className={cn("flex gap-2 px-3 py-1.5", isMe ? "flex-row-reverse" : "flex-row")}
                    >
                      <Avatar employeeId={m.authorId}
                        name={m.authorName || "?"}
                        src={avatarMap.get(m.authorId) ?? undefined}
                        size="sm"
                        className={cn(
                          m.authorIsHead || m.authorIsSuperAdmin
                            ? "bg-amber-3 text-amber-10 border-amber-6"
                            : m.authorIsHr
                              ? "bg-blue-3 text-blue-10 border-blue-6"
                              : "",
                        )}
                      />
                      <div className={cn("max-w-[75%] min-w-0 flex flex-col", isMe ? "items-end" : "items-start")}>
                        <div className="flex items-center gap-1.5 mb-1 px-1">
                          <span className="text-label font-bold text-muted-foreground uppercase tracking-tight">
                            {isMe ? "You" : m.authorName}
                          </span>
                          {m.authorIsHead && (
                            <span className="text-label bg-amber-3/50 text-amber-11 px-1 rounded font-black uppercase">Head</span>
                          )}
                          {m.authorIsHr && (
                            <span className="text-label bg-blue-3/50 text-blue-11 px-1 rounded font-black uppercase">HR</span>
                          )}
                          {m.authorIsSuperAdmin && (
                            <span className="text-label bg-primary/10 text-foreground px-1 rounded font-black uppercase">Admin</span>
                          )}
                        </div>
                        <SwipeToReplyWrapper
                          isMe={isMe}
                          copyText={isMessageRemoved(m) ? undefined : m.content}
                          onReply={isMessageRemoved(m) ? undefined : () => setReplyingTo(buildReplySnapshot(m))}
                          onReact={isMessageRemoved(m) ? undefined : (emoji) => toggleReaction(m, emoji)}
                          onUnsend={canUnsend(m, user?.id) ? () => unsendMessage(m) : undefined}
                          onMakeTask={makeTask.offers(m) ? () => makeTask.start(m, "TASK") : undefined}
                          onMakeGroupTask={makeTask.offers(m) && makeTask.canGroup ? () => makeTask.start(m, "GROUP_TASK") : undefined}
                        >
                          <div
                            className={cn(
                              "px-3 py-2 rounded-2xl text-xs shadow-sm whitespace-pre-wrap break-words min-w-0",
                              isMe
                                ? "bg-primary text-primary-foreground rounded-tr-none"
                                : "bg-muted border border-border rounded-tl-none",
                            )}
                            style={{ wordBreak: "break-word" }}
                          >
                            {isMessageRemoved(m) ? (
                              <p className="italic opacity-70">Message removed</p>
                            ) : (
                              <>
                                <ReplyQuote replyTo={m.metadata?.replyTo} />
                                {m.content && <p>{renderContent(m.content, m.metadata?.mentions, isMe)}</p>}
                                {m.metadata?.attachments?.length > 0 && (
                                  <div className={cn(m.content ? "mt-2" : "")}>
                                    <AttachmentList attachments={m.metadata.attachments} />
                                  </div>
                                )}
                                <ReferenceCards
                                  references={m.metadata?.recordRefs}
                                  cards={cards}
                                  className={cn("whitespace-normal", (m.content || m.metadata?.attachments?.length > 0) && "mt-2")}
                                />
                              </>
                            )}
                          </div>
                        </SwipeToReplyWrapper>
                        {Object.keys(m.metadata?.reactions || {}).length > 0 && (
                          <div className={cn("flex flex-wrap gap-1 mt-1", isMe ? "justify-end" : "justify-start")}>
                            {Object.entries(m.metadata.reactions).map(([emoji, users]) => {
                              const iReacted = users.includes(user?.id);
                              return (
                                <Button
                                  key={emoji}
                                  variant="outline"
                                  onClick={() => toggleReaction(m, emoji)}
                                  className={cn(
                                    "h-auto flex items-center gap-1 text-label font-bold px-1.5 py-0.5 rounded-full bg-card hover:bg-muted transition-colors",
                                    iReacted ? "border-foreground/40 text-foreground bg-muted" : "border-border text-muted-foreground",
                                  )}
                                >
                                  <span>{emoji}</span>
                                  <span>{users.length}</span>
                                </Button>
                              );
                            })}
                          </div>
                        )}
                        <BecameTask tasks={became.get(m.id)} className="mt-1 px-1" />
                        <div className={cn("flex items-center gap-1 mt-0.5", isMe ? "flex-row-reverse" : "flex-row")}>
                          <span className="text-label text-muted-foreground/60 px-1 font-medium">
                            {timeAgo(m.createdAt)}
                          </span>
                          {/* Read Receipts Avatars */}
                          {m.seenBy?.length > 0 && (
                            <div className={cn("flex items-center gap-0.5", isMe ? "mr-1" : "ml-1")}>
                              {m.seenBy.map(u => (
                                <Avatar employeeId={u.id}
                                  key={u.id}
                                  name={u.name || "?"}
                                  src={u.src}
                                  size="xs"
                                  className="w-3.5 h-3.5 text-label"
                                  title={`Seen by ${u.name}`}
                                />
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </ChatScroller>

            {/* Input Area */}
            <form onSubmit={handleSendMessage} className="p-3 border-t border-border bg-muted/10 shrink-0">
              <FileInput
                ref={fileInputRef}
                accept={ALLOWED_MIME_TYPES.join(",")}
                multiple
                onFiles={addFiles}
              />

              <div className="bg-card border border-border rounded-2xl p-1.5 focus-within:ring-2 ring-mauve-8/20 transition-shadow">
                <ReplyPreviewBar
                  replyingTo={replyingTo}
                  onCancel={() => setReplyingTo(null)}
                  className="rounded-t-xl -mx-1.5 -mt-1.5 mb-1.5"
                />
                {/* Pending attachment strip */}
                {attachments.length > 0 && (
                  <div className="mb-2 px-2 pt-2">
                    <AttachmentPreviews
                      files={attachments}
                      onRemove={removeAttachment}
                      disabled={isUploading || sendMessageMutation.isPending}
                    />
                  </div>
                )}

                <PendingReferences
                  references={references}
                  onTextChange={setMessageContent}
                  disabled={sendMessageMutation.isPending}
                  className="mb-1.5"
                />
                <MentionTextarea
                  value={messageContent}
                  onChange={setMessageContent}
                  onPaste={(e) => {
                    addFromPaste(e);
                    references.onPaste(e);
                  }}
                  onEnterSubmit={handleSendMessage}
                  people={employees}
                  mentions={mentions}
                  onMentionsChange={setMentions}
                  placeholder="Write a message or paste a file…"
                  className="w-full bg-transparent resize-none border-none shadow-none focus-visible:ring-0 text-sm block px-3 py-1.5 outline-none custom-scrollbar disabled:opacity-50 min-h-[36px]"
                  rows={1}
                  disabled={sendMessageMutation.isPending || isUploading}
                />

                <div className="flex items-center justify-between px-2 pt-0.5 pb-0.5">
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => fileInputRef.current?.open()}
                      disabled={sendMessageMutation.isPending || isUploading}
                      className="text-muted-foreground hover:bg-transparent hover:text-foreground disabled:opacity-40"
                      title="Attach photo"
                      aria-label="Attach photo"
                    >
                      <Paperclip size={14} />
                    </Button>
                    <AttachReferenceButton references={references} disabled={sendMessageMutation.isPending || isUploading} />
                    <EmojiPicker
                      onSelect={(emoji) => setMessageContent((prev) => prev + emoji)}
                      disabled={sendMessageMutation.isPending || isUploading}
                    />
                  </div>
                  <Button
                    disabled={
                      (!messageContent.trim() && attachments.length === 0 && references.items.length === 0) ||
                      sendMessageMutation.isPending ||
                      isUploading
                    }
                    type="submit"
                    size="sm"
                    className="h-7 px-3 rounded-xl font-bold gap-1.5 text-xs"
                  >
                    {isUploading ? (
                      <><Spinner size="sm" /> Uploading</>
                    ) : sendMessageMutation.isPending ? (
                      "…"
                    ) : (
                      <>Send <Send size={12} /></>
                    )}
                  </Button>
                </div>
              </div>
            </form>
          </div>
        )}

        <MakeTaskForms make={makeTask} />

        {/* SOR CHAT PANEL (#753): only for SOR-sourced tasks the viewer may read */}
        {isSplitScreen && task.opportunity_id && (
          <SorChatPane opportunityId={task.opportunity_id} isOpen={isOpen} employees={employees} />
        )}

        </div>

        {/* FOOTER — Close and Delete on the left, the record's actions on the right (same order as the Task record) */}
        <div className={`${RECORD_FOOTER_CLASS} rounded-b-2xl`}>
          <div className="flex shrink-0 items-center gap-1 sm:gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={onClose}
              className="h-8 rounded-lg px-4 text-sm font-bold text-mauve-11 hover:bg-mauve-3 hover:text-mauve-12"
            >
              Close
            </Button>

            {/* Delete Task Button */}
            {canManageTask && !isReadOnly && (
              <Button
                type="button"
                variant="ghost"
                onClick={handleDelete}
                disabled={isDeleting}
                className="h-8 rounded-lg px-2.5 sm:px-4 text-sm font-bold text-mauve-11 hover:bg-red-3 hover:text-red-11 gap-1.5"
                title="Delete Task"
                aria-label="Delete Task"
              >
                <Trash2 size={15} className={isDeleting ? "animate-pulse" : undefined} />
                <span className="hidden sm:inline">{isDeleting ? "Deleting…" : "Delete"}</span>
              </Button>
            )}
          </div>

          <div className="flex min-w-0 items-center justify-end gap-2 sm:gap-2.5">
            {/* Phones: Edit, Save as Template and the header's Calendar, Chat and Copy link fold into More */}
            <div className="sm:hidden">
              <RecordMoreMenu
                items={[
                  calendar.action && { key: "calendar", ...calendar.action },
                  !isSplitScreen && {
                    key: "chat",
                    label: "Open Chat",
                    icon: MessageCircle,
                    onSelect: () =>
                      window.dispatchEvent(
                        new CustomEvent("OPEN_CHAT_MODAL", {
                          detail: { entityId: task.id, entityType: "GROUP_TASK", entityTitle: task.title },
                        }),
                      ),
                  },
                  { key: "copy-link", label: "Copy link", icon: Link2, onSelect: copyCurrentLink },
                  canManageTask && !isEditingTask && !isReadOnly && {
                    key: "edit",
                    label: "Edit Task",
                    icon: Edit3,
                    onSelect: handleStartTaskEdit,
                  },
                  (isCreator || isSuperAdmin) && !isEditingTask && {
                    key: "template",
                    label: "Save as Template",
                    icon: BookmarkPlus,
                    onSelect: () => setIsSaveTemplateModalOpen(true),
                  },
                ].filter(Boolean)}
              />
            </div>

            {/* Edit Task Button */}
            {canManageTask && !isEditingTask && !isReadOnly && (
              <Button
                type="button"
                variant="outline"
                onClick={handleStartTaskEdit}
                className="max-sm:hidden h-8 rounded-lg px-4 text-sm font-bold gap-1.5"
                title="Edit Task"
              >
                <Edit3 size={14} /> Edit Task
              </Button>
            )}

            {/* Save as Template Button */}
            {(isCreator || isSuperAdmin) && !isEditingTask && (
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsSaveTemplateModalOpen(true)}
                className="max-sm:hidden h-8 rounded-lg px-4 text-sm font-bold gap-1.5"
                title="Save as Template"
              >
                <BookmarkPlus size={14} /> Save as Template
              </Button>
            )}

            {canReopen && (
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  confirmActionToast(
                    "Reopen Group Task",
                    "Reopen this group task? It returns to its earlier status and its due date moves out by the time it was on hold.",
                    "Reopen",
                    "reopen",
                    onReopen,
                  )
                }
                disabled={isReopening}
                className="h-8 rounded-lg px-3 sm:px-4 text-sm font-bold"
              >
                {isReopening ? "Reopening…" : "Reopen"}
              </Button>
            )}

            {canSendToEvaluation && (
              <Button
                type="button"
                variant="outline"
                onClick={onSendToEvaluation}
                disabled={isSendingToEvaluation}
                className="h-8 rounded-lg px-3 sm:px-4 text-sm font-bold"
                title="Send to the evaluator even though some members are not done"
              >
                {isSendingToEvaluation ? "Sending…" : "Send to evaluation"}
              </Button>
            )}

            {/* Rate Button for the evaluator and Super Admins: only once the task waits for its rating, the one
                status the approval engine takes a rating at (an active task is refused). */}
            {(isEvaluator || isSuperAdmin) &&
              task.status === "AWAITING_EVALUATION" && (
                <Button
                  onClick={onOpenRateModal}
                  className="h-8 px-4 sm:px-6 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground flex items-center gap-2"
                  title={task.hr_remarks ? "Resubmit" : "Rate"}
                >
                  <Star size={16} fill="currentColor" />
                  <span className="font-bold">
                    {task.hr_remarks ? "Resubmit" : "Rate"}
                  </span>
                </Button>
              )}

            {/* HR Verification Actions */}
            {isHr && isHrPending && (
              <>
                {showRejectForm ? (
                  <div className="flex items-center gap-2 animate-in fade-in">
                    <Input
                      type="text"
                      value={rejectRemarks}
                      onChange={(e) => setRejectRemarks(e.target.value)}
                      placeholder="Reason for rejection…"
                      containerClassName="w-[220px]" className="h-8 px-3 bg-card border border-border rounded-lg text-xs text-foreground outline-none focus:border-red-400 transition-colors"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        setShowRejectForm(false);
                        setRejectRemarks("");
                      }}
                      className="h-8 px-3 rounded-lg text-xs text-muted-foreground"
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      disabled={!rejectRemarks.trim() || isRejecting}
                      onClick={() => {
                        onReject(rejectRemarks);
                        setShowRejectForm(false);
                        setRejectRemarks("");
                      }}
                      className="h-8 px-5 rounded-lg text-xs bg-destructive hover:bg-destructive text-primary-foreground font-bold"
                    >
                      {isRejecting ? "Rejecting…" : "Confirm Reject"}
                    </Button>
                  </div>
                ) : (
                  <>
                    <Button
                      type="button"
                      onClick={() => setShowRejectForm(true)}
                      className="h-8 px-5 rounded-lg text-xs bg-destructive/10 text-destructive border border-red-500/20 hover:bg-destructive/20 font-bold flex items-center gap-1.5"
                      variant="ghost"
                    >
                      <XCircle size={14} /> Reject
                    </Button>
                    <Button
                      type="button"
                      disabled={isVerifying}
                      onClick={() => onVerify()}
                      className="h-8 px-6 rounded-lg shadow-lg shadow-green-200 bg-green-9 hover:bg-green-9 text-primary-foreground flex items-center gap-2 font-bold text-xs"
                    >
                      <ShieldCheck size={16} />
                      {isVerifying ? "Verifying…" : "Verify & Approve"}
                    </Button>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </RecordModalContent>
      <GroupRoleManagerModal
        isOpen={isRoleManagerOpen}
        onClose={() => setIsRoleManagerOpen(false)}
      />
      <SaveGroupTaskTemplateModal
        isOpen={isSaveTemplateModalOpen}
        onClose={() => setIsSaveTemplateModalOpen(false)}
        taskDraft={{
          title: task.title,
          description: task.description,
          dueDate: task.due_date,
          members: task.members || [],
        }}
        onSave={(name) => saveTemplateMutation.mutate(name)}
        isSaving={saveTemplateMutation.isPending}
      />
    </Dialog>
    </>
  );
}
