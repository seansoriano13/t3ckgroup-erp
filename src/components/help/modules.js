import {
  Bell,
  CalendarDays,
  ClipboardList,
  Clock,
  FolderOpen,
  Megaphone,
  MessageCircle,
  Play,
  SprayCan,
  Users,
  UserRound,
} from "lucide-react";

/**
 * The parts of the ERP that help covers, in the order they are listed. `paths` are the pages whose "?"
 * opens it. `bg` and `ink` colour its tutorials; the same in dark mode, like the reels.
 */
export const HELP_MODULES = [
  {
    id: "getting-started",
    name: "Getting started",
    icon: Bell,
    paths: ["/"],
    bg: "#ffd166",
    ink: "#17151a",
  },
  {
    id: "profile",
    name: "Profile and signature",
    icon: UserRound,
    paths: ["/profile"],
    bg: "#c4b5fd",
    ink: "#17151a",
  },
  {
    id: "tasks",
    name: "My Tasks",
    icon: ClipboardList,
    paths: ["/tasks"],
    bg: "#8fd3ff",
    ink: "#17151a",
  },
  {
    id: "group-tasks",
    name: "Group Tasks",
    icon: Users,
    paths: ["/group-tasks"],
    bg: "#a7e3b4",
    ink: "#17151a",
  },
  {
    id: "time-off",
    name: "Time off and overtime",
    icon: Clock,
    paths: ["/offsets"],
    bg: "#ffb38a",
    ink: "#17151a",
  },
  {
    id: "calendar",
    name: "Calendar",
    icon: CalendarDays,
    paths: ["/calendar"],
    bg: "#9ee7e0",
    ink: "#17151a",
  },
  {
    id: "memos",
    name: "Memos",
    icon: Megaphone,
    paths: ["/memos"],
    bg: "#f9a8d4",
    ink: "#17151a",
  },
  {
    id: "files",
    name: "Files and company forms",
    icon: FolderOpen,
    paths: ["/files"],
    bg: "#d9e36b",
    ink: "#17151a",
  },
  {
    id: "chat",
    name: "Chat and mentions",
    icon: MessageCircle,
    paths: [],
    bg: "#a5c8ff",
    ink: "#17151a",
  },
  {
    id: "facilities",
    name: "Facilities",
    icon: SprayCan,
    paths: ["/facilities"],
    bg: "#ffc53d",
    ink: "#17151a",
  },
  {
    id: "release-notes",
    name: "Release Notes and reels",
    icon: Play,
    paths: ["/release-notes"],
    bg: "#fda4af",
    ink: "#17151a",
  },
];

const under = (path, page) => path === page || path.startsWith(`${page}/`);
/** The part of Help a page belongs to, if it has one. */
export const moduleForPath = (pathname) =>
  HELP_MODULES.find((module) =>
    module.paths.some((page) =>
      page === "/" ? pathname === "/" : under(pathname, page),
    ),
  );
