import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act, waitFor } from "@testing-library/react";
import { setupUser } from "@/test/support";
import { notificationService } from "../services/notificationService";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const live = { cb: null };
const stored = [
  { id: "old-1", type: "MEETING_REMINDER", title: "Activity starts soon", is_read: false, created_at: "2026-12-05T21:45:00Z" },
  { id: "old-2", type: "GROUP_ASSIGNED", title: "Added to Active Group Task", is_read: false, created_at: "2026-12-04T22:19:16Z" },
];

vi.mock("../services/notificationService", () => ({
  notificationService: {
    getMyNotifications: vi.fn(async () => stored),
    markChatAsRead: vi.fn(async () => {}),
    markManyAsRead: vi.fn(async () => {}),
    markAsRead: vi.fn(async () => ({})),
    subscribeToNotifications: vi.fn((_id, cb) => {
      live.cb = cb;
      return null;
    }),
  },
}));
vi.mock("../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "kai" } }) }));
vi.mock("react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../lib/supabase", () => ({ supabase: { removeChannel: vi.fn() } }));
vi.mock("../hooks/useEmployeeAvatarMap", () => ({ useEmployeeAvatarMap: () => new Map() }));
vi.mock("../utils/notificationPopup", () => ({ showNotificationPopup: vi.fn() }));
vi.mock("../utils/permissions", () => ({ getPermissionContext: () => ({}) }));
vi.mock("./ui/drawer", () => ({
  Drawer: ({ open, children }) => (open ? <div>{children}</div> : null),
  DrawerContent: ({ children }) => <div>{children}</div>,
  DrawerTitle: ({ children }) => <h2>{children}</h2>,
}));

import NotificationDrawer from "./NotificationDrawer";

describe("NotificationDrawer", () => {
  beforeEach(() => {
    live.cb = null;
  });

  it("shows every stored notification after a live one arrived while the panel was closed", async () => {
    // Same cache rule as the app (src/main.jsx): data is fresh for 15 minutes.
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: 15 * 60 * 1000, retry: false } } });
    const ui = (isOpen) => (
      <QueryClientProvider client={client}>
        <NotificationDrawer isOpen={isOpen} onClose={() => {}} />
      </QueryClientProvider>
    );

    const { rerender } = render(ui(false));
    act(() => {
      live.cb(
        { id: "new-1", type: "GROUP_TASK_COMMENT", title: "New Comment on Group Task", reference_id: "g1", is_read: false, created_at: "2026-12-06T23:44:49Z" },
        "INSERT",
      );
    });

    rerender(ui(true));

    expect(await screen.findByText("Activity starts soon")).toBeInTheDocument();
    expect(screen.getByText("Added to Active Group Task")).toBeInTheDocument();
  });

  it("marks a whole chat read when its row is opened, not only the messages loaded", async () => {
    stored.push({ id: "chat-2", type: "GROUP_TASK_COMMENT", title: "Group chat news", reference_id: "g7", is_read: false, created_at: "2026-12-06T10:00:00Z" });
    stored.push({ id: "chat-1", type: "COMMITTEE_TASK_COMMENT", title: "Group chat news", reference_id: "g7", is_read: false, created_at: "2026-12-06T09:00:00Z" });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <NotificationDrawer isOpen onClose={() => {}} />
      </QueryClientProvider>,
    );

    await setupUser().click(await screen.findByText("Group chat news"));

    await waitFor(() =>
      expect(notificationService.markChatAsRead).toHaveBeenCalledWith(
        "kai",
        expect.arrayContaining(["GROUP_TASK_COMMENT", "COMMITTEE_TASK_COMMENT", "GROUP_TASK_MENTION", "GROUP_TASK_REACTION"]),
        "g7",
      ),
    );
  });
});
