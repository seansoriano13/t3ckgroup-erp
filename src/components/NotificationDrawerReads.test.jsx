import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act, waitFor } from "@testing-library/react";
import { setupUser } from "@/test/support";
import { notificationService } from "../services/notificationService";
import { showNotificationPopup } from "../utils/notificationPopup";
import toast from "react-hot-toast";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Reads that stay read: the panel's list must never paint a saved read back as unread.
const live = { cb: null };
const row = (id, title, is_read = false) => ({ id, type: "MEETING_REMINDER", title, is_read, created_at: "2026-12-05T21:45:00Z" });

vi.mock("../services/notificationService", () => ({
  notificationService: {
    getMyNotifications: vi.fn(),
    markChatAsRead: vi.fn(async () => {}),
    markManyAsRead: vi.fn(async () => {}),
    markAsRead: vi.fn(async () => ({})),
    subscribeToNotifications: vi.fn((_id, cb) => {
      live.cb = cb;
      return null;
    }),
  },
}));
vi.mock("react-hot-toast", () => {
  const t = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), custom: vi.fn(), dismiss: vi.fn() });
  return { default: t, toast: t };
});
vi.mock("../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "kai" } }) }));
vi.mock("react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../lib/supabase", () => ({ supabase: { removeChannel: vi.fn() } }));
vi.mock("../hooks/useEmployeeAvatarMap", () => ({ useEmployeeAvatarMap: () => new Map() }));
vi.mock("../utils/notificationPopup", () => ({ showNotificationPopup: vi.fn() }));
vi.mock("../utils/notificationRouter", () => ({ handleNotificationRoute: vi.fn() }));
vi.mock("../utils/permissions", () => ({ getPermissionContext: () => ({}) }));
vi.mock("./ui/drawer", () => ({
  Drawer: ({ open, children }) => (open ? <div>{children}</div> : null),
  DrawerContent: ({ children }) => <div>{children}</div>,
  DrawerTitle: ({ children }) => <h2>{children}</h2>,
}));

import NotificationDrawer from "./NotificationDrawer";

// React Query tells the list about new data on a later tick; let every pending update land.
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));
const isShownRead = (title) => screen.getByText(title).className.includes("text-muted-foreground");

function renderDrawer() {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 15 * 60 * 1000, retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <NotificationDrawer isOpen onClose={() => {}} />
    </QueryClientProvider>,
  );
  return client;
}

describe("NotificationDrawer reads", () => {
  beforeEach(() => {
    live.cb = null;
    vi.clearAllMocks();
  });

  it("keeps a read row read when a list fetch that started before the read lands after it", async () => {
    let finishSlowFetch;
    notificationService.getMyNotifications
      .mockResolvedValueOnce([row("a", "First notice"), row("b", "Second notice")])
      // Started before the read was saved, so the server answered with the old state.
      .mockImplementationOnce(() => new Promise((resolve) => (finishSlowFetch = resolve)))
      .mockResolvedValue([row("a", "First notice", true), row("b", "Second notice")]);

    const client = renderDrawer();
    await screen.findByText("First notice");

    // Something refreshes the list (focus after 15 minutes, a reconnect, an invalidate).
    act(() => {
      client.invalidateQueries({ queryKey: ["notifications", "kai"] });
    });
    await setupUser().click(screen.getByText("First notice"));
    await waitFor(() => expect(notificationService.markAsRead).toHaveBeenCalledWith("a"));

    await act(async () => finishSlowFetch([row("a", "First notice"), row("b", "Second notice")]));
    await settle();

    expect(isShownRead("First notice")).toBe(true);
    expect(client.getQueryData(["notifications", "kai"]).find((n) => n.id === "a").is_read).toBe(true);
    expect(isShownRead("Second notice")).toBe(false);
  });

  it("says so and reloads the list when a read fails, instead of looking read", async () => {
    notificationService.getMyNotifications.mockResolvedValue([row("a", "First notice")]);
    notificationService.markAsRead.mockRejectedValueOnce(new Error("network down"));

    renderDrawer();
    await setupUser().click(await screen.findByText("First notice"));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't mark it as read. Please try again."));
    await waitFor(() => expect(notificationService.getMyNotifications).toHaveBeenCalledTimes(2));
    await settle();
    expect(isShownRead("First notice")).toBe(false);
  });

  it("marks a live notice read when its popup is opened", async () => {
    notificationService.getMyNotifications.mockResolvedValue([row("a", "First notice")]);
    renderDrawer();
    await screen.findByText("First notice");

    act(() => live.cb(row("live-1", "Live notice"), "INSERT"));
    const onOpen = showNotificationPopup.mock.calls.at(-1)[4];
    act(() => onOpen());

    await waitFor(() => expect(notificationService.markAsRead).toHaveBeenCalledWith("live-1"));
    await settle();
    expect(isShownRead("Live notice")).toBe(true);
  });
});
