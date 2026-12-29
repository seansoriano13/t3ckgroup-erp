import { isActivityNotification, signalActivityNotification } from "../lib/activityBannerSignal";
import React, { useState, useEffect, useMemo, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { notificationService } from "../services/notificationService";
import { useAuth } from "../context/AuthContext";
import { Bell, X, Trash2, MoreHorizontal, MailWarning, MailOpen } from "lucide-react";
import { useNavigate } from "react-router";
import { supabase } from "../lib/supabase";
import Dropdown from "./ui/Dropdown";
import { confirmDeleteToast } from "./ui/CustomToast";
import toast from "react-hot-toast";
import TabGroup from "./ui/TabGroup";
import Avatar from "./Avatar";
import { useEmployeeAvatarMap } from "../hooks/useEmployeeAvatarMap";
import Dot from "./ui/Dot";
import { Button } from "./ui/button";
import { Drawer, DrawerContent, DrawerTitle } from "./ui/drawer";
import { handleNotificationRoute } from "../utils/notificationRouter";
import { chatTypesOf, groupChatNotifications } from "../utils/groupChatNotifications";
import {
  addLiveNotification,
  appendOlderNotifications,
  mayHaveMore,
  NOTIFICATION_PAGE,
} from "../utils/notificationPaging";
import NotificationTypeIcon from "./NotificationTypeIcon";
import { tabsFor, typeInTab } from "../utils/notificationMeta";
import { getPermissionContext } from "../utils/permissions";
import { showNotificationPopup } from "../utils/notificationPopup";

// ─── Relative Timestamp ───────────────────────────────────────────────────────
function getRelativeTime(dateStr) {
  const now = Date.now();
  const then = new Date(dateStr).getTime();
  const diffMs = now - then;
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHrs = Math.floor(diffMin / 60);
  const diffDays = Math.floor(diffHrs / 24);
  const diffWeeks = Math.floor(diffDays / 7);
  const diffMonths = Math.floor(diffDays / 30);

  if (diffSec < 60) return "just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  if (diffHrs < 24) return `${diffHrs}h ago`;
  if (diffDays < 7) return `${diffDays}d ago`;
  if (diffWeeks < 5) return `${diffWeeks}w ago`;
  if (diffMonths < 12) return `${diffMonths}mo ago`;
  return new Date(dateStr).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function getFullDate(dateStr) {
  return new Date(dateStr).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// Safely renders notification message — handles cases where message is stored as JSON string
function safeRenderMessage(msg) {
  if (!msg) return "";
  if (typeof msg !== "string") return String(msg);
  const trimmed = msg.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object") {
        return parsed.text || parsed.message || parsed.body || parsed.content || msg;
      }
    } catch {
      // Not valid JSON — return as-is
    }
  }
  return msg;
}

// ─── Filter helper ────────────────────────────────────────────────────────────
const filterNotifs = (notifications, tab) => {
  if (tab === "UNREAD") return notifications.filter((n) => !n.is_read);
  if (tab === "ALL") return notifications;
  return notifications.filter((n) => typeInTab(n.type, tab));
};

// ─── Component ────────────────────────────────────────────────────────────────
export default function NotificationDrawer({ isOpen, onClose }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const avatarMap = useEmployeeAvatarMap();

  const userRef = useRef(user);
  useEffect(() => {
    userRef.current = user;
  }, [user]);

  const [activeTab, setActiveTab] = useState("ALL");
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [noMoreOlder, setNoMoreOlder] = useState(false);

  // ── Data ──────────────────────────────────────────────────────────────────
  const { data: notifications = [], isLoading } = useQuery({
    queryKey: ["notifications", user?.id],
    queryFn: () => notificationService.getMyNotifications(user?.id),
    enabled: !!user?.id && isOpen,
  });

  const refreshBell = () =>
    queryClient.invalidateQueries({ queryKey: ["notificationUnreadCount", userRef.current?.id] });

  // Real-time subscription
  useEffect(() => {
    if (!user?.id) return;
    const subscription = notificationService.subscribeToNotifications(
      user.id,
      (newNotif, eventType) => {
        refreshBell();
        if (eventType !== "DELETE" && isActivityNotification(newNotif)) signalActivityNotification();
        if (eventType === "DELETE") {
          queryClient.setQueryData(["notifications", user.id], (old) =>
            old?.filter((n) => n.id !== newNotif?.id),
          );
          return;
        }
        if (eventType === "UPDATE") {
          // Read/unread flips patch in place; a merge (#851) moves it to the top and pops.
          let movedToTop = false;
          queryClient.setQueryData(["notifications", user.id], (old) => {
            // Nothing loaded yet: leave it, so opening the drawer fetches the full list.
            if (!old) {
              movedToTop = !newNotif.is_read;
              return old;
            }
            const prev = old.find((n) => n.id === newNotif.id);
            movedToTop =
              !newNotif.is_read && (!prev || prev.created_at !== newNotif.created_at);
            if (!movedToTop) {
              return old.map((n) => (n.id === newNotif.id ? { ...n, ...newNotif } : n));
            }
            return [
              { ...(prev || {}), ...newNotif },
              ...old.filter((n) => n.id !== newNotif.id),
            ];
          });
          if (movedToTop) {
            const url = avatarMap.get(newNotif.sender_id || newNotif.sender?.id);
            showNotificationPopup(newNotif, navigate, userRef.current, url, () => markRowReadRef.current(newNotif));
          }
          return;
        }
        // Only patch a list that was already loaded. Seeding an empty cache here
        // left the drawer showing just this one item until the cache went stale.
        queryClient.setQueryData(["notifications", user.id], (old) =>
          old ? addLiveNotification(old, newNotif) : old,
        );
        
        const avatarUrl = avatarMap.get(newNotif.sender_id || newNotif.sender?.id);
        showNotificationPopup(newNotif, navigate, userRef.current, avatarUrl, () =>
          markRowReadRef.current(newNotif),
        );
      },
    );
    return () => {
      if (subscription) supabase.removeChannel(subscription);
    };
  }, [user?.id, queryClient, navigate, avatarMap]);

  // ── Mutations ─────────────────────────────────────────────────────────────
  // Every change shows at once, and a list fetch that was already on its way
  // can't paint the old state back over it: the fetch is cancelled first, and
  // the list is fetched again once the change is saved. A change that fails is
  // said out loud and the list is reloaded from the server, so a row never
  // looks read when it isn't (the click still opens the record either way).
  const listKey = ["notifications", user?.id];
  const patchList = (apply) =>
    queryClient.setQueryData(listKey, (old) => (old ? apply(old) : old));

  const panelChange = ({ mutationFn, apply, done, failed }) => ({
    mutationFn,
    onMutate: async (vars) => {
      const wasFetching = queryClient.isFetching({ queryKey: listKey }) > 0;
      await queryClient.cancelQueries({ queryKey: listKey });
      patchList((old) => apply(old, vars));
      return { wasFetching };
    },
    onSuccess: () => {
      if (done) toast.success(done);
    },
    onError: () => toast.error(failed),
    onSettled: (_data, error, _vars, context) => {
      refreshBell();
      if (error || context?.wasFetching || queryClient.isFetching({ queryKey: listKey }) > 0) {
        queryClient.invalidateQueries({ queryKey: listKey });
      }
    },
  });

  const READ_FAILED = "Couldn't mark it as read. Please try again.";

  const markReadMutation = useMutation(
    panelChange({
      mutationFn: (id) => notificationService.markAsRead(id),
      apply: (old, id) => old.map((n) => (n.id === id ? { ...n, is_read: true } : n)),
      failed: READ_FAILED,
    }),
  );

  const markManyReadMutation = useMutation(
    panelChange({
      mutationFn: (ids) => notificationService.markManyAsRead(ids),
      apply: (old, ids) => old.map((n) => (ids.includes(n.id) ? { ...n, is_read: true } : n)),
      failed: READ_FAILED,
    }),
  );

  // A chat's row stands for every message of that chat, loaded or not.
  const markChatReadMutation = useMutation(
    panelChange({
      mutationFn: ({ types, referenceId }) => notificationService.markChatAsRead(user?.id, types, referenceId),
      apply: (old, { types, referenceId }) =>
        old.map((n) =>
          types.includes(n.type) && String(n.reference_id) === String(referenceId) ? { ...n, is_read: true } : n,
        ),
      failed: READ_FAILED,
    }),
  );
  const markRowRead = (notif) => {
    const types = chatTypesOf(notif);
    if (types) markChatReadMutation.mutate({ types, referenceId: notif.reference_id });
    else if (notif.groupIds?.length > 1) markManyReadMutation.mutate(notif.groupIds);
    else markReadMutation.mutate(notif.id);
  };
  // A popup opened from a live notice reads it too, as a click in the list does.
  const markRowReadRef = useRef(markRowRead);
  useEffect(() => {
    markRowReadRef.current = markRowRead;
  });

  const markUnreadMutation = useMutation(
    panelChange({
      mutationFn: (id) => notificationService.markAsUnread(id),
      apply: (old, id) => old.map((n) => (n.id === id ? { ...n, is_read: false } : n)),
      done: "Marked as unread",
      failed: "Couldn't mark it as unread. Please try again.",
    }),
  );

  const markAllReadMutation = useMutation(
    panelChange({
      mutationFn: () => notificationService.markAllAsRead(user?.id),
      apply: (old) => old.map((n) => ({ ...n, is_read: true })),
      failed: "Couldn't mark them all as read. Please try again.",
    }),
  );

  const markAllUnreadMutation = useMutation(
    panelChange({
      mutationFn: () => notificationService.markAllAsUnread(user?.id),
      apply: (old) => old.map((n) => ({ ...n, is_read: false })),
      done: "All notifications reset to unread",
      failed: "Couldn't mark them all as unread. Please try again.",
    }),
  );

  const deleteNotifMutation = useMutation(
    panelChange({
      mutationFn: (id) => notificationService.deleteNotification(id),
      apply: (old, id) => old.filter((n) => n.id !== id),
      done: "Notification removed",
      failed: "Couldn't remove it. Please try again.",
    }),
  );

  // ── Derived state ─────────────────────────────────────────────────────────
  const filteredNotifs = useMemo(
    () => groupChatNotifications(filterNotifs(notifications, activeTab)),
    [notifications, activeTab],
  );

  // The feed loads the newest page only; this pulls the next older page so a
  // long unread pile can be reached and cleared.
  const handleLoadOlder = async () => {
    const oldest = notifications[notifications.length - 1];
    if (!oldest || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const older = await notificationService.getOlderNotifications(user?.id, oldest);
      queryClient.setQueryData(["notifications", user?.id], (old = []) =>
        appendOlderNotifications(old, older),
      );
      if (older.length < NOTIFICATION_PAGE) setNoMoreOlder(true);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLoadingOlder(false);
    }
  };

  // ── Handler ───────────────────────────────────────────────────────────────
  const handleNotificationClick = (notif) => {
    if (!notif.is_read) markRowRead(notif);
    handleNotificationRoute(notif, user, navigate, onClose);
  };

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <Drawer open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DrawerContent className="max-sm:w-full pb-[env(safe-area-inset-bottom)]">
        {/* Header */}
        {/* On a phone the Mark buttons wrap under the title, so the Close button stays on screen. */}
        <div className="p-4 sm:p-6 border-b border-border flex flex-wrap justify-between items-center gap-x-2 gap-y-3 bg-card shrink-0">
          <div className="min-w-0 flex-1">
            <DrawerTitle className="text-xl font-bold text-foreground flex items-center gap-2 leading-normal">
              <Bell size={20} className="text-foreground" /> Notifications
            </DrawerTitle>
            <p className="mt-0.5 text-xs text-muted-foreground">Your universal action hub</p>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            aria-label="Close notifications"
            className="order-2 sm:order-3 h-auto w-auto p-1.5 text-muted-foreground hover:text-foreground hover:bg-muted/50 rounded-full transition-colors"
          >
            <X size={20} />
          </Button>
          <div className="order-3 sm:order-2 flex w-full sm:w-auto items-center gap-2">
            <Button
              variant="outline"
              onClick={() => markAllReadMutation.mutate()}
              size="sm"
            >
              Mark all read
            </Button>
            <Button
              variant="outline"
              onClick={() => markAllUnreadMutation.mutate()}
              size="sm"
            >
              Mark all unread
            </Button>
          </div>
        </div>

        {/* Tabs. On a phone they fold into one dropdown, which lines up with the heading above it. */}
        <div className="p-2 shrink-0 max-sm:px-4">
          <TabGroup
            variant="underline"
            tabs={tabsFor(getPermissionContext(user))}
            activeTab={activeTab}
            onChange={setActiveTab}
            fullWidth={true}
          />
        </div>

        {/* Feed */}
        <div className="flex-1 overflow-y-auto custom-scrollbar">
          {isLoading ? (
            <div className="p-10 text-center text-muted-foreground italic text-sm font-medium animate-pulse">
              Syncing timeline...
            </div>
          ) : filteredNotifs.length === 0 ? (
            <div className="p-10 text-center flex flex-col items-center">
              <Bell size={32} className="text-slate-300/50 mb-3" />
              <p className="text-foreground font-bold">You're all caught up!</p>
              <p className="text-muted-foreground text-xs mt-1">
                No alerts for this filter.
              </p>
            </div>
          ) : (
            filteredNotifs.map((notif) => (
              <NotifItem
                key={notif.id}
                notif={notif}
                avatarMap={avatarMap}
                onMarkRead={() => markRowRead(notif)}
                onMarkUnread={() => markUnreadMutation.mutate(notif.id)}
                onDelete={() =>
                  confirmDeleteToast(
                    "Delete Notification?",
                    "This will permanently remove this alert from your hub.",
                    () => deleteNotifMutation.mutate(notif.id),
                  )
                }
                onClick={() => handleNotificationClick(notif)}
              />
            ))
          )}
          {!isLoading && mayHaveMore(notifications) && !noMoreOlder && (
            <div className="p-4 flex justify-center">
              <Button
                variant="outline"
                onClick={handleLoadOlder}
                disabled={loadingOlder}
              >
                {loadingOlder ? "Loading..." : "Load older notifications"}
              </Button>
            </div>
          )}
        </div>
      </DrawerContent>
    </Drawer>
  );
}

// ─── NotifItem ────────────────────────────────────────────────────────────────
function NotifItem({
  notif,
  avatarMap,
  onMarkRead,
  onMarkUnread,
  onDelete,
  onClick,
}) {
  return (
    <div
      onClick={onClick}
      className={`p-6 border-b border-border transition-colors cursor-pointer ${
        !notif.is_read
          ? "bg-mauve-4 hover:bg-mauve-5"
          : "bg-mauve-3 hover:bg-mauve-4"
      }`}
    >
      <div className="flex gap-4 items-start">
        {/* Avatar / Icon */}
        <div className="relative shrink-0">
          {notif.sender_id || notif.sender?.id ? (
            <Avatar employeeId={notif.sender_id || notif.sender?.id}
              name={notif.sender?.name || "User"}
              src={
                avatarMap.get(notif.sender_id || notif.sender?.id) ?? undefined
              }
              size="md"
              className={!notif.is_read ? "ring-2 ring-mauve-6" : ""}
            />
          ) : (
            <div
              className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${notif.is_read ? "bg-muted" : "bg-primary/10"}`}
            >
              <NotificationTypeIcon type={notif.type} />
            </div>
          )}

          {/* Type badge overlay */}
          {(notif.sender_id || notif.sender?.id) && (
            <div className="absolute -bottom-1 -right-1 w-4 h-4 bg-card border border-border rounded-full flex items-center justify-center shadow-sm z-10">
              <NotificationTypeIcon type={notif.type} size={10} />
            </div>
          )}
        </div>

        {/* Content */}
        <div className="flex-1 min-w-0">
          <div className="flex justify-between items-start mb-1 gap-2">
            <h4
              className={`text-sm font-bold truncate ${notif.is_read ? "text-muted-foreground" : "text-foreground"}`}
            >
              {notif.title}
            </h4>
            {notif.groupCount > 1 && (
              <span className="shrink-0 rounded-full bg-muted px-2 text-[11px] font-bold text-foreground">
                {notif.groupCount} messages
              </span>
            )}
          </div>
          <p className="text-xs text-muted-foreground leading-relaxed font-normal">
            {safeRenderMessage(notif.message)}
          </p>
          <div className="mt-1.5 text-[12px] text-muted-foreground flex items-center gap-1.5">
            <span title={getFullDate(notif.created_at)} className="cursor-default">
              {getRelativeTime(notif.created_at)}
            </span>
            {notif.sender && (
              <>
                <span>•</span>
                <span>By {notif.sender.name}</span>
              </>
            )}
          </div>
        </div>

        {/* Actions */}
        <div
          className="flex flex-col items-end gap-2 shrink-0"
          onClick={(e) => e.stopPropagation()}
        >
          <Dropdown
            placement="bottom-end"
            usePortal={true}
            popoverClassName="bg-card border border-border rounded-xl shadow-2xl z-popover popover-enter"
            trigger={({ isOpen }) => (
              <Button
                variant="ghost"
                size="icon-sm"
                className={`h-auto w-auto p-1.5 rounded-full hover:bg-muted transition-colors ${isOpen ? "bg-muted text-foreground" : "text-muted-foreground"}`}
              >
                <MoreHorizontal size={16} />
              </Button>
            )}
          >
            {({ close }) => (
              <div
                className="p-1 min-w-[160px] flex flex-col bg-card border border-border rounded-lg shadow-xl"
                onClick={(e) => e.stopPropagation()}
              >
                {!notif.is_read ? (
                  <Button
                    variant="ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      onMarkRead();
                      close();
                    }}
                    className="h-auto justify-start flex items-center gap-2 px-3 py-2 rounded-md text-xs font-medium text-foreground hover:bg-muted transition-colors text-left"
                  >
                    <MailOpen size={14} /> Mark as read
                  </Button>
                ) : (
                  <Button
                    variant="ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      onMarkUnread();
                      close();
                    }}
                    className="h-auto justify-start flex items-center gap-2 px-3 py-2 rounded-md text-xs font-medium text-foreground hover:bg-muted transition-colors text-left"
                  >
                    <MailWarning size={14} /> Mark as unread
                  </Button>
                )}
                <div className="h-px bg-border my-1" />
                <Button
                  variant="ghost"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete();
                    close();
                  }}
                  className="h-auto justify-start flex items-center gap-2 px-3 py-2 rounded-md text-xs font-medium text-red-500 hover:bg-red-500/10 transition-colors text-left"
                >
                  <Trash2 size={14} /> Delete
                </Button>
              </div>
            )}
          </Dropdown>
          {!notif.is_read && (
            <Dot
              size="w-2 h-2"
              color="bg-primary/100"
              className="mr-1.5 mt-1"
            />
          )}
        </div>
      </div>
    </div>
  );
}
