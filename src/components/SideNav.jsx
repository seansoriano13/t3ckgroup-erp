import BetaTag from "@/components/ui/BetaTag";
import BugReportButton from "./BugReportButton";
import HelpButton from "./help/HelpButton";
import { RAIL_QUERY } from "@/hooks/useScreenBand";
import { useReleaseNotesDot } from "@/hooks/useReleaseNotesDot";

// Below this width, with no saved choice, the side menu opens as the icon rail.
const RAIL_BELOW = 1280; // keep in step with RAIL_QUERY
import {
  Plus,
  Bell,
  MessageCircle,
  LayoutList,
  UserRound,
  ListCheck,
  Bolt,
  ShieldCheck,
  Users,
  Crown,
  Target,
  X,
  ClipboardList,
  ChevronDown,
  PanelLeft,
  PanelRight,
  SquarePen,
  Megaphone,
  UsersRound,
  LayoutTemplate,
} from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useQuery } from "@tanstack/react-query";
import { notificationService } from "../services/notificationService";
import { activeChatService } from "../services/tasks/activeChatService";
import NotificationDrawer from "./NotificationDrawer";
import RecordTrail from "./record/RecordTrail";
import { usePushNotificationClick } from "../hooks/usePushNotificationClick";

import GlobalDetailManager from "./GlobalDetailManager";
import { useNavigate, useLocation, NavLink } from "react-router";
import Avatar from "./Avatar";
import Reveal from "./record/Reveal";
import { useState, useEffect, useMemo, useRef } from "react";
import Dropdown from "./ui/Dropdown";
import { Button } from "./ui/button";
import { Drawer, DrawerClose, DrawerContent, DrawerTitle } from "./ui/drawer";
import { groupTaskService } from "../services/groupTaskService";
import { employeeService } from "../services/employeeService";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Clock } from "lucide-react";
import { opportunityService } from "../services/opportunityService";
import {
  applyBeta,
  getFilteredNavigationGroups,
  getFilteredQuickActions,
} from "../constants/navigation";
import { useActivitySettings } from "../hooks/useActivitySettings";
import { useMemosToSign } from "../hooks/useMemosToSign";
import { useNavBeta } from "../hooks/useNavBeta";
import { useNavBadges } from "../hooks/useNavBadges";
import { useTeamChatLive } from "../hooks/useTeamChatLive";
import { CAPTION_BASE } from "@/lib/captionStyle";
import { activeGroupKey } from "@/lib/navSection";
import { routeLabel } from "@/lib/routeTitle";
import { canRegisterSor, getPermissionContext } from "../utils/permissions";
import { isStaging, isLocal } from "@/lib/appEnv";
import { lazyWindow } from "@/lib/lazyWindow";

// The menu's windows load their code on first open, not with the app's first
// download. Each is mounted closed and then opened, so its opening animation plays.
const sideNavWindow = (load, name, openProp) => lazyWindow(load, { name, openProp, mountClosedFirst: true });
const ComprehensiveChatModal = sideNavWindow(() => import("./ComprehensiveChatModal"), "ComprehensiveChatModal");
const BroadcastModal = sideNavWindow(() => import("./BroadcastModal"), "BroadcastModal");
const LogTaskModal = sideNavWindow(() => import("./LogTaskModal"), "LogTaskModal");
const CreateGroupTaskModal = sideNavWindow(
  () => import("../pages/group-tasks/_components/CreateGroupTaskModal"),
  "CreateGroupTaskModal",
);
const ApplyLeaveModal = sideNavWindow(() => import("./offsets/ApplyLeaveModal"), "ApplyLeaveModal");
const MeetingRequestDialog = sideNavWindow(() => import("./calendar/MeetingRequestDialog"), "MeetingRequestDialog", "open");
const OpportunityFormModal = sideNavWindow(() => import("./sor/OpportunityFormModal"), "OpportunityFormModal");
const NewPurchaseRequestDialog = sideNavWindow(
  () => import("./purchase-request/NewPurchaseRequestDialog"),
  "NewPurchaseRequestDialog",
  "open",
);
// Only role simulators see the Role Switcher, and only they download it (it reads categories and employees).
const RoleSwitcher = lazyWindow(() => import("./RoleSwitcher"), { name: "RoleSwitcher", openProp: null, prefetch: false, quiet: true });

const CHAT_PARAM = "chat";
const OPEN_CHAT_EVENT = "OPEN_CHAT_MODAL";

/**
 * The chat window, loaded on first open. It also loads when the address names a
 * chat (`?chat=`, a link or a refresh) or when something asks to open a chat
 * (OPEN_CHAT_MODAL). Until its code is here this listens on its behalf, then
 * passes that first request on once the window is listening itself.
 */
function ChatWindow({ isOpen, onClose }) {
  const { search } = useLocation();
  const hasChatParam = new URLSearchParams(search).has(CHAT_PARAM);
  const isLoaded = ComprehensiveChatModal.useIsLoaded();
  const [pendingRequest, setPendingRequest] = useState(null);
  // Once asked for, the window stays mounted (the lazy window keeps it), and listens itself once loaded.
  const [isAsked, setIsAsked] = useState(false);
  if (!isAsked && (isOpen || hasChatParam || pendingRequest)) setIsAsked(true);
  const isListening = isAsked && isLoaded;

  useEffect(() => {
    if (isListening) return undefined;
    const onRequest = (event) => setPendingRequest({ detail: event.detail });
    window.addEventListener(OPEN_CHAT_EVENT, onRequest);
    return () => window.removeEventListener(OPEN_CHAT_EVENT, onRequest);
  }, [isListening]);

  useEffect(() => {
    if (!isListening || !pendingRequest) return undefined;
    // The window mounted in this same commit and its listener is attached. Passing
    // the request on a moment later lets it show closed first, so it opens with its animation.
    const timer = window.setTimeout(() => {
      setPendingRequest(null);
      window.dispatchEvent(new CustomEvent(OPEN_CHAT_EVENT, { detail: pendingRequest.detail }));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [isListening, pendingRequest]);

  return (
    <ComprehensiveChatModal
      isOpen={isOpen}
      onClose={onClose}
      load={hasChatParam || Boolean(pendingRequest)}
      onLoadFailed={() => setPendingRequest(null)}
    />
  );
}

export default function SideNav() {
  const { user, logout } = useAuth();
  const bugPerms = getPermissionContext(user);
  const bugReportReader = bugPerms.isSuperAdmin || bugPerms.hasBugReportAccess;
  const { isRoleSimulator } = bugPerms;
  // Reads the Activity settings (#1064) so the New button's label and the type names follow them.
  useActivitySettings();
  const navigate = useNavigate();
  const location = useLocation();
  const menuButtonRef = useRef(null);
  const envLabel = isStaging ? "STAGING" : isLocal ? "LOCAL" : null;
  const envColor = isStaging ? "#f97316" : "#22c55e";
  usePushNotificationClick(user, navigate);
  // Which entries carry the Beta tag (Settings > Beta tags).
  const { data: navBeta } = useNavBeta();
  const navBadges = useNavBadges(user);
  // Memos still to sign (#1585): the count stays on the Memos entry until the person signs.
  const { count: memosToSign } = useMemosToSign(user);
  const badges = useMemo(() => ({ ...navBadges, memos: memosToSign }), [navBadges, memosToSign]);

  const handleQuickAction = (actionId) => {
    setIsMobileOpen(false);
    if (actionId === "task") setIsLogTaskOpen(true);
    else if (actionId === "group-task") setIsCreateGroupOpen(true);
    else if (actionId === "offset") setIsApplyOffsetOpen(true);
    else if (actionId === "meeting-request") setIsMeetingRequestOpen(true);
    else if (actionId === "sor") setIsOpportunityOpen(true);
    else if (actionId === "purchase-request") setIsPurchaseRequestOpen(true);
  };

  // Mobile Toggle State
  const [isMobileOpen, setIsMobileOpen] = useState(false);
  const [isLogTaskOpen, setIsLogTaskOpen] = useState(false);
  const [isCreateGroupOpen, setIsCreateGroupOpen] = useState(false);
  const [isBroadcastOpen, setIsBroadcastOpen] = useState(false);
  const [isApplyOffsetOpen, setIsApplyOffsetOpen] = useState(false);
  const [isMeetingRequestOpen, setIsMeetingRequestOpen] = useState(false);
  const [isOpportunityOpen, setIsOpportunityOpen] = useState(false);
  const [isPurchaseRequestOpen, setIsPurchaseRequestOpen] = useState(false);

  const getInitialExpandedState = (userId) => {
    const defaults = {
      workspace: true,
      operations: true,
      sales: true,
      approvals: true,
      human_resources: false,
      administration: false,
    };

    if (!userId) return defaults;

    try {
      const saved = localStorage.getItem(`erp_sidebar_groups_${userId}`);
      if (saved) {
        return { ...defaults, ...JSON.parse(saved) };
      }
    } catch {
      // Ignore storage errors
    }
    return defaults;
  };

  // Accordion State with localStorage persistence
  const [expandedGroups, setExpandedGroups] = useState(() =>
    getInitialExpandedState(user?.id)
  );

  useEffect(() => {
    if (user?.id) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setExpandedGroups(getInitialExpandedState(user.id));
    }
  }, [user?.id]);

  const toggleGroup = (groupKey) => {
    setExpandedGroups((prev) => {
      const next = { ...prev, [groupKey]: !prev[groupKey] };
      if (user?.id) {
        try {
          localStorage.setItem(
            `erp_sidebar_groups_${user.id}`,
            JSON.stringify(next)
          );
        } catch {
          // Ignore storage errors
        }
      }
      return next;
    });
  };

  // Issue #206: the sidebar collapses to an icon rail app-wide, remembered
  // per person beside the group accordion state above. Mobile ignores this —
  // its drawer is a full overlay, not a rail — so the toggle only renders and
  // only changes layout at the md breakpoint.
  const getInitialCollapsed = (userId) => {
    // Below 1280px the rail is the default (UI-167, widened by ADR 0051 for the
    // laptop band): an expanded sidebar leaves too little content on a small
    // laptop. A saved choice still wins; one tap on the rail toggle opens it.
    const narrow =
      typeof window !== "undefined" && window.innerWidth < RAIL_BELOW;
    if (!userId) return narrow;
    try {
      const saved = localStorage.getItem(`erp_sidebar_collapsed_${userId}`);
      if (saved === "1") return true;
      if (saved === "0") return false;
      return narrow;
    } catch {
      return narrow;
    }
  };
  const [isCollapsed, setIsCollapsed] = useState(() => getInitialCollapsed(user?.id));

  useEffect(() => {
    if (user?.id) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setIsCollapsed(getInitialCollapsed(user.id));
    }
  }, [user?.id]);

  // With no saved choice the rail follows the viewport across 1280; a saved
  // choice keeps winning.
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return undefined;
    const mq = window.matchMedia(RAIL_QUERY);
    const onChange = () => {
      if (user?.id) setIsCollapsed(getInitialCollapsed(user.id));
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [user?.id]);

  const toggleCollapsed = () => {
    setIsCollapsed((prev) => {
      const next = !prev;
      if (user?.id) {
        try {
          localStorage.setItem(`erp_sidebar_collapsed_${user.id}`, next ? "1" : "0");
        } catch {
          // Ignore storage errors
        }
      }
      return next;
    });
  };

  // Notification State
  const [isNotifOpen, setIsNotifOpen] = useState(false);
  // Counted by the server over every notification, with the drawer's rules
  // (a chat's messages are one row). Refreshed by the drawer after each change.
  const { data: unreadCount = 0 } = useQuery({
    queryKey: ["notificationUnreadCount", user?.id],
    queryFn: () => notificationService.getUnreadCount(),
    enabled: !!user?.id,
  });

  // Active Chats State
  const [isChatsOpen, setIsChatsOpen] = useState(false);
  const { data: activeChats = [] } = useQuery({
    queryKey: ["activeChats", user?.id],
    queryFn: () => activeChatService.getActiveChats(user?.id),
    enabled: !!user?.id,
  });
  useTeamChatLive(user?.id);
  const unreadChatsCount = activeChats.filter((c) => c.is_unread).length;

  const queryClient = useQueryClient();

  const { data: employees = [] } = useQuery({
    queryKey: ["employees"],
    queryFn: () => employeeService.getAllEmployees(),
    enabled: !!user?.id,
  });

  const createGroupMutation = useMutation({
    mutationFn: (payload) => groupTaskService.createGroupTask(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["groupTasks"] });
      toast.success("Group Task created!");
      setIsCreateGroupOpen(false);
    },
    onError: (err) => toast.error(err.message),
  });

  const createOpportunityMutation = useMutation({
    mutationFn: (payload) => opportunityService.createOpportunity(payload, user?.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["opportunities"] });
      toast.success("Opportunity Registered!");
      setIsOpportunityOpen(false);
    },
    onError: (err) => toast.error(err.message),
  });

  // Get domain-driven filtered groups and quick actions from declarative registry
  const activeGroups = applyBeta(getFilteredNavigationGroups(user, badges), navBeta, "links");
  const releaseNotesDot = useReleaseNotesDot(user);
  // A nav item's `dot` names which "something new" dot it shows.
  const navDots = { releaseNotes: releaseNotesDot };
  const quickActionGroups = applyBeta(getFilteredQuickActions(user), navBeta, "items");
  const currentGroupKey = activeGroupKey(activeGroups, location.pathname);

  // React Select setup for Profile Dropdown
  const profileOptions = [
    { value: "profile", label: "Profile" },
    { value: "settings", label: "Settings" },
    { value: "sign-out", label: "Sign out" },
  ];

  const handleProfileSelect = (selected) => {
    if (selected?.value === "sign-out") {
      setIsMobileOpen(false);
      logout();
      return;
    }
    if (selected) {
      navigate(`/${selected.value}`);
      setIsMobileOpen(false);
    }
  };

  // The (+) menu body, shared by the side menu and the phone top bar so both
  // list the same items.
  const renderQuickMenu = ({ close }) => (
    <div className="p-1.5 min-w-[190px] flex flex-col gap-1.5 bg-mauve-3 rounded-xl shadow-lg border border-border">
                    {quickActionGroups.map((catGroup, groupIdx) => (
                      <div key={catGroup.category} className="flex flex-col gap-0.5">
                        {groupIdx > 0 && (
                          <div className="h-[1px] bg-border/60 my-1 -mx-0.5" />
                        )}
                        <span className={`px-2.5 py-0.5 ${CAPTION_BASE} tracking-wider text-muted-foreground`}>
                          {catGroup.category}
                        </span>
                        {catGroup.items.map((item) => {
                          const Icon = item.icon;
                          return (
                            <Button
                              key={item.id}
                              variant="ghost"
                              onClick={() => {
                                close();
                                handleQuickAction(item.id);
                              }}
                              className="h-auto justify-start flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-[13px] font-semibold text-sidebar-foreground hover:bg-sidebar-accent transition-colors text-left"
                            >
                              <Icon size={14} className="text-sidebar-foreground/70" />
                              <span>{item.label}</span>
                              {item.beta && <BetaTag hover={item.betaHover} />}
                            </Button>
                          );
                        })}
                      </div>
                    ))}
                  </div>
  );

  // The same panel renders in the desktop aside (rail-capable) and the mobile
  // Drawer (always full width), so it takes `collapsed` rather than reading state.
  const renderSidebarBody = (collapsed, showRailToggle = false, showMobileClose = false) => (
    <>
        {/* 1. Header (Profile Dropdown + Quick Actions) */}
        <div className="px-3 pt-6 pb-2 flex flex-col gap-2.5 laptop:pt-4 laptop:gap-2">
          {/* Row 1: Profile Selector */}
          {/* Desktop collapse toggle — a rail is icons-only, so this is the one
              control that survives collapsing to it. Sits in the header row
              (above the avatar on the rail) so it never overlaps the profile. */}
          <div className={`flex items-center gap-1.5 ${collapsed ? "md:flex-col-reverse" : ""}`}>
          <div className="flex-1 min-w-0 w-full">
            {/* Portalled: the rail is only 68px wide and scrolls, so an in-place menu is cut off by it and by the page beside it. */}
            <Dropdown
              className="flex-1 min-w-0"
              usePortal
              matchTriggerWidth={false}
              trigger={({ isOpen }) => (
                <div
                  className={`flex items-center gap-2.5 px-3 py-2 laptop:py-1 rounded-lg transition-colors ${collapsed ? "md:justify-center md:px-0" : "justify-between"} ${isOpen ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/50"
                    }`}
                >
                  <div className="flex items-center gap-2.5 overflow-hidden w-full group cursor-pointer transition-opacity">
                    <Avatar employeeId={user?.id}
                      src={user?.picture}
                      name={user?.name || "U"}
                      size="md"
                      className="rounded-md shadow-sm shrink-0"
                    />
                    <span className={`font-semibold text-[14px] truncate text-sidebar-foreground tracking-wide mt-[0.5px] ${collapsed ? "md:hidden" : ""}`}>
                      {user?.name || "User"}
                    </span>
                  </div>
                  <ChevronDown
                    size={14}
                    className={`text-sidebar-foreground/60 transition-transform duration-200 shrink-0 ${isOpen ? "rotate-180" : ""} ${collapsed ? "md:hidden" : ""}`}
                  />
                </div>
              )}
            >
              {({ close }) => (
                <div className="p-1.5 min-w-[215px] flex flex-col gap-0.5 bg-muted rounded-xl ">
                  {profileOptions.map((option) => (
                    <Button
                      key={option.value}
                      variant="ghost"
                      onClick={() => {
                        handleProfileSelect(option);
                        close();
                      }}
                      className="h-auto justify-start flex items-center gap-2.5 px-3 py-2 rounded-lg text-foreground text-sm font-semibold hover:bg-sidebar-accent transition-colors text-left"
                    >
                      <span>{option.label}</span>
                    </Button>
                  ))}
                </div>
              )}
            </Dropdown>
          </div>
          {showRailToggle && (
            <Button
              variant="outline"
              size="icon"
              onClick={toggleCollapsed}
              title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              className="hidden md:flex shrink-0 h-7 w-7 rounded-md border-sidebar-border bg-sidebar text-sidebar-foreground/70 hover:text-sidebar-foreground hover:bg-sidebar-accent transition-colors"
            >
              {collapsed ? <PanelRight size={14} strokeWidth={2} /> : <PanelLeft size={14} strokeWidth={2} />}
            </Button>
          )}
          {showMobileClose && (
            <DrawerClose
              render={
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Close"
                  title="Close"
                  className="size-9 shrink-0 text-sidebar-foreground/80 hover:text-sidebar-foreground bg-sidebar border-sidebar-border rounded-md shadow-sm"
                />
              }
            >
              <X size={16} strokeWidth={2} aria-hidden="true" />
            </DrawerClose>
          )}
          </div>

          {/* Row 2: Action Buttons — stacks vertically on the collapsed rail,
              where there isn't width for four icons side by side. */}
          <div className={`flex items-center gap-1.5 ${collapsed ? "md:flex-col" : ""}`}>
            {/* Broadcast — super admins only */}
            {getPermissionContext(user).isSuperAdmin && (
              <Button
                variant="outline"
                onClick={() => {
                  setIsMobileOpen(false);
                  setIsBroadcastOpen(true);
                }}
                className={`h-auto flex items-center justify-center p-2 laptop:p-1.5 rounded-lg border-sidebar-border bg-sidebar-accent text-sidebar-foreground/80 hover:text-sidebar-foreground hover:bg-sidebar-accent/50 hover:border-sidebar-accent ${collapsed ? "md:w-full" : ""}`}
                title="Broadcast"
              >
                <Megaphone size={15} strokeWidth={2.2} />
              </Button>
            )}

            {/* Notifications */}
            <Button
              variant="outline"
              onClick={() => {
                setIsNotifOpen(true);
                setIsMobileOpen(false);
              }}
              className={`h-auto relative flex-1 flex items-center justify-center p-2 laptop:p-1.5 rounded-lg ${collapsed ? "md:w-full md:flex-none" : ""} ${isNotifOpen ? "bg-sidebar-accent text-sidebar-primary border-sidebar-primary/30 shadow-sm" : "border-sidebar-border bg-sidebar-accent text-sidebar-foreground/80 hover:text-sidebar-foreground hover:bg-sidebar-accent/50 hover:border-sidebar-accent"}`}
              title="Notifications"
            >
              <Bell size={15} strokeWidth={2.2} />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-sidebar-primary px-1 text-[9px] font-bold text-primary-foreground shadow-sm ring-2 ring-sidebar">
                  {unreadCount}
                </span>
              )}
            </Button>

            {/* Chats */}
            <Button
              variant="outline"
              onClick={() => {
                setIsChatsOpen(true);
                setIsMobileOpen(false);
              }}
              className={`h-auto relative flex-1 flex items-center justify-center p-2 laptop:p-1.5 rounded-lg ${collapsed ? "md:w-full md:flex-none" : ""} ${isChatsOpen ? "bg-sidebar-accent text-sidebar-primary border-sidebar-primary/30 shadow-sm" : "border-sidebar-border bg-sidebar-accent text-sidebar-foreground/80 hover:text-sidebar-foreground hover:bg-sidebar-accent/50 hover:border-sidebar-accent"}`}
              title="Chats"
            >
              <MessageCircle size={15} strokeWidth={2.2} />
              {unreadChatsCount > 0 && (
                <span className="absolute -top-1 -right-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-sidebar-primary px-1 text-[9px] font-bold text-primary-foreground shadow-sm ring-2 ring-sidebar">
                  {unreadChatsCount}
                </span>
              )}
            </Button>

            {/* Quick Action (+) Button */}
            {quickActionGroups.length > 0 && (
              <Dropdown
                placement="bottom-end"
                className={collapsed ? "md:w-full" : "flex-1"}
                usePortal={true}
                trigger={({ isOpen }) => (
                  <Button
                    variant="outline"
                    // laptop:py-1.5 like the bell and chat buttons beside it, so all four are the same height.
                    className={`h-auto w-full relative flex-1 flex items-center justify-center py-2 px-3 laptop:py-1.5 rounded-lg ${
                      isOpen
                        ? "bg-sidebar-accent text-sidebar-primary border-sidebar-primary/10 shadow-sm"
                        : "border-sidebar-border bg-sidebar-accent text-sidebar-foreground/80 hover:text-sidebar-foreground hover:bg-sidebar-accent/50 hover:border-sidebar-accent"
                    }`}
                    title="Create new..."
                  >
                    <Plus size={15} strokeWidth={2.5} />
                  </Button>
                )}
              >
                {renderQuickMenu}
              </Dropdown>
            )}
          </div>
        </div>

        {/* 4. Combined Workspace Menus */}
        <div className="px-3 flex-1 flex flex-col text-sidebar-foreground/80">
          <nav className="flex flex-col gap-5 mb-6 mt-2">
            {activeGroups.map((group) => {
              const key = group.key;
              // The group that holds the current page is always open; the saved
              // choice is left alone and applies again once you move elsewhere.
              const isExpanded =
                key === currentGroupKey || (expandedGroups[key] ?? group.defaultExpanded ?? true);
              // A collapsed rail has no room for a header or an accordion —
              // every group just shows its icons, ignoring the per-group
              // expand/collapse state (which resumes as soon as it's expanded).
              const showLinks = collapsed || isExpanded;
              const badgeOf = (l) => (l.badgeKey && badges?.[l.badgeKey]) || 0;
              // All already holds what its sibling pages count, so the closed group shows the larger of the two.
              const groupBadgeCount = Math.max(
                group.links.filter((l) => l.requiresBadge).reduce((acc, l) => acc + badgeOf(l), 0),
                group.links.filter((l) => !l.requiresBadge).reduce((acc, l) => acc + badgeOf(l), 0),
              );

              return (
                <div key={key} className="flex flex-col">
                  <div
                    onClick={() => toggleGroup(key)}
                    className={`px-3 mb-1.5 flex items-center justify-between text-sidebar-foreground/60 group/header cursor-pointer transition-colors hover:text-sidebar-foreground ${collapsed ? "md:hidden" : ""}`}
                  >
                    <span className="text-[11px] font-black tracking-widest uppercase">
                      {group.label}
                    </span>
                    {group.beta && <BetaTag hover={group.betaHover} className="mr-auto ml-2" />}
                    <div className="flex items-center gap-2">
                      {!isExpanded && groupBadgeCount > 0 && (
                        <span
                          data-testid={`group-badge-${key}`}
                          className="flex h-4 min-w-[16px] items-center justify-center rounded-full bg-sidebar-primary px-1 text-[9px] font-bold text-primary-foreground shadow-sm"
                        >
                          {groupBadgeCount}
                        </span>
                      )}
                      <ChevronDown
                        size={14}
                        className={`transition-transform duration-200 ${isExpanded ? "rotate-180" : ""
                          }`}
                      />
                    </div>
                  </div>
                  <Reveal open={showLinks} className="flex flex-col gap-1">
                    {group.links.map((navLink) => {
                      const Icon = navLink.icon;
                      const linkBadge = navLink.badgeKey ? badges?.[navLink.badgeKey] || 0 : 0;

                      return (
                        // On a laptop the sidebar is narrower, so the link's padding and text are a little smaller
                        // and long names like "Commission Dashboard" show whole.
                        <NavLink
                          key={navLink.label}
                          to={navLink.link}
                          end={!!navLink.exactMatch}
                          onClick={() => setIsMobileOpen(false)}
                          title={navLink.label}
                          className={({ isActive, isPending }) =>
                            `flex gap-3 laptop:gap-2 items-center px-3 laptop:px-2 py-2 laptop:py-1.5 rounded-md transition-colors ${collapsed ? "md:justify-center md:px-2" : ""} ${isActive
                              ? "bg-sidebar-accent text-sidebar-primary shadow-sm"
                              // Clicked, still on the way: marked at once, so the click is seen to land.
                              : isPending ? "bg-sidebar-accent text-sidebar-foreground" : "hover:text-sidebar-foreground hover:bg-sidebar-accent/50 text-sidebar-foreground/80"
                            }`
                          }
                        >
                          {({ isActive }) => (
                            <>
                              <Icon
                                size={15}
                                strokeWidth={2.2}
                                className={`shrink-0 transition-colors ${isActive ? "text-sidebar-primary" : "text-sidebar-foreground/60"
                                  }`}
                              />
                              <span
                                className={`truncate text-[13.5px] laptop:text-[13px] mt-[0.5px] transition-colors flex-1 ${collapsed ? "md:hidden" : ""} ${isActive ? "font-bold text-sidebar-primary" : "font-medium"
                                  }`}
                              >
                                {navLink.label}
                              </span>
                              {navLink.dot && navDots[navLink.dot] && (
                                <span data-testid="release-notes-dot" aria-label="New release" className="h-2 w-2 shrink-0 rounded-full bg-sidebar-primary" />
                              )}
                              {navLink.beta && <BetaTag hover={navLink.betaHover} className={collapsed ? "md:hidden" : ""} />}
                              {linkBadge > 0 && (
                                <span
                                  data-testid={`link-badge-${navLink.label}`}
                                  onClick={
                                    navLink.badgeLink
                                      ? (e) => {
                                          e.preventDefault();
                                          setIsMobileOpen(false);
                                          navigate(navLink.badgeLink);
                                        }
                                      : undefined
                                  }
                                  className={`shrink-0 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-sidebar-primary/15 text-sidebar-primary px-1.5 text-[10px] font-bold ${collapsed ? "md:hidden" : ""}`}
                                >
                                  {linkBadge}
                                </span>
                              )}
                            </>
                          )}
                        </NavLink>
                      );
                    })}
                  </Reveal>
                </div>
              );
            })}
          </nav>

          {isRoleSimulator && (
            <div className={collapsed ? "md:hidden" : ""}>
              <RoleSwitcher />
            </div>
          )}

          {/* Footer: the bug report lives here (it used to float over the last
              table column). Pinned to the bottom of the menu's scroll, so a
              long menu (Super Admin, heads) never pushes it off screen. */}
          <div
            data-testid="sidenav-footer"
            className="sticky bottom-0 z-10 -mx-3 mt-auto border-t border-sidebar-border bg-sidebar px-3 pt-3 pb-4 laptop:pb-3"
          >
            <div className="grid gap-2">
              <HelpButton collapsed={collapsed} />
              <BugReportButton collapsed={collapsed} />
            </div>
          </div>
        </div>
    </>
  );

  return (
    <>
      {/* Phone top bar: 48px, sticky at the top of the app frame (a flex child
          in the column layout), below md only. Replaces the floating menu
          button that sat over page titles. */}
      <header
        data-testid="mobile-top-bar"
        className="md:hidden flex shrink-0 items-center gap-2 border-b border-sidebar-border bg-sidebar px-2 pt-[env(safe-area-inset-top)] h-[calc(3rem+env(safe-area-inset-top))] sticky top-0 z-bar"
      >
        <Button
          ref={menuButtonRef}
          variant="ghost"
          size="icon"
          onClick={() => setIsMobileOpen(true)}
          aria-label="Open navigation"
          aria-expanded={isMobileOpen}
          className="size-10 shrink-0 text-sidebar-foreground/80 hover:text-sidebar-foreground"
        >
          <PanelRight size={18} strokeWidth={2} />
        </Button>
        <h1 className="min-w-0 flex-1 truncate text-[15px] font-semibold text-sidebar-foreground">
          {routeLabel(location.pathname, { bugReportReader: bugReportReader })}
        </h1>
        {envLabel && (
          <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-black tracking-wide text-white" style={{ backgroundColor: envColor }}>
            {envLabel}
          </span>
        )}
        {quickActionGroups.length > 0 && (
          <Dropdown
            placement="bottom-end"
            usePortal={true}
            trigger={({ isOpen }) => (
              <Button
                variant="ghost"
                size="icon"
                aria-label="Create new"
                aria-expanded={isOpen}
                className="size-10 shrink-0 text-sidebar-foreground/80 hover:text-sidebar-foreground"
              >
                <Plus size={18} strokeWidth={2.5} />
              </Button>
            )}
          >
            {renderQuickMenu}
          </Dropdown>
        )}
        <BugReportButton variant="icon" />
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setIsNotifOpen(true)}
          aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications"}
          className="relative size-10 shrink-0 text-sidebar-foreground/80 hover:text-sidebar-foreground"
        >
          <Bell size={18} strokeWidth={2.2} />
          {unreadCount > 0 && (
            <span
              data-testid="mobile-bell-count"
              className="absolute top-1 right-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-sidebar-primary px-1 text-[9px] font-bold text-primary-foreground shadow-sm ring-2 ring-sidebar"
            >
              {unreadCount}
            </span>
          )}
        </Button>
      </header>

      {/* Mobile Drawer */}
      <Drawer open={isMobileOpen} onOpenChange={setIsMobileOpen}>
        <DrawerContent windowKind={null}
          side="left"
          finalFocus={menuButtonRef}
          className="md:hidden w-[260px] bg-sidebar text-sm font-sans overflow-y-auto scrollbar-hide pt-[env(safe-area-inset-top)]"
        >
          <DrawerTitle className="sr-only">Navigation</DrawerTitle>
          {renderSidebarBody(false, false, true)}
        </DrawerContent>
      </Drawer>

      {/* Desktop sidebar: sticky, collapsible to an icon rail. */}
      <aside
        className={`
          hidden md:flex sticky top-0 left-0 h-screen z-nav flex-col
          bg-sidebar   text-sm font-sans
          ${isCollapsed ? "w-[68px]" : "w-[240px] laptop:w-[216px]"} shrink-0 overflow-y-auto scrollbar-hide
        `}
      >
        {renderSidebarBody(isCollapsed, true)}
      </aside>

      {/* Drawers */}
      <NotificationDrawer
        isOpen={isNotifOpen}
        onClose={() => setIsNotifOpen(false)}
      />
      <ChatWindow
        isOpen={isChatsOpen}
        onClose={() => setIsChatsOpen(false)}
      />
      <GlobalDetailManager />
      <RecordTrail />
      <BroadcastModal
        isOpen={isBroadcastOpen}
        onClose={() => setIsBroadcastOpen(false)}
      />
      <LogTaskModal
        isOpen={isLogTaskOpen}
        onClose={() => setIsLogTaskOpen(false)}
      />
      <CreateGroupTaskModal
        isOpen={isCreateGroupOpen}
        onClose={() => setIsCreateGroupOpen(false)}
        user={user}
        employees={employees}
        onSubmit={(payload) => createGroupMutation.mutateAsync(payload)}
        isSubmitting={createGroupMutation.isPending}
      />
      <ApplyLeaveModal
        isOpen={isApplyOffsetOpen}
        onClose={() => setIsApplyOffsetOpen(false)}
        onSuccess={() => {
          // You could optionally refetch globally here, or let the local pages handle their own refetch on mount/focus.
        }}
      />
      <MeetingRequestDialog open={isMeetingRequestOpen} onClose={() => setIsMeetingRequestOpen(false)} />
      <OpportunityFormModal
        isOpen={isOpportunityOpen && canRegisterSor(getPermissionContext(user))}
        onClose={() => setIsOpportunityOpen(false)}
        onSubmit={(payload) => createOpportunityMutation.mutate(payload)}
        isPending={createOpportunityMutation.isPending}
      />
      <NewPurchaseRequestDialog
        open={isPurchaseRequestOpen}
        onOpenChange={setIsPurchaseRequestOpen}
        onOpened={(id) => navigate(`/purchasing?request=${id}`)}
      />
    </>
  );
}
