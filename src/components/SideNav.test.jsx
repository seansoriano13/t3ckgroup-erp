import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, fireEvent, within, act } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import SideNav from "./SideNav";
import { renderWithProviders } from "../test/support";
import * as AuthContext from "../context/AuthContext";
import * as useNavBadgesModule from "../hooks/useNavBadges";

// Mock child modals and drawers that aren't part of navigation DOM
vi.mock("./NotificationDrawer", () => ({ default: () => null }));
const chatMock = vi.hoisted(() => ({ requests: [] }));
vi.mock("./ComprehensiveChatModal", async () => {
  const { useEffect } = await import("react");
  return {
    // Records the open requests it hears once its code is here, like the real window.
    default: function ChatModalStub() {
      useEffect(() => {
        const onRequest = (event) => chatMock.requests.push(event.detail);
        window.addEventListener("OPEN_CHAT_MODAL", onRequest);
        return () => window.removeEventListener("OPEN_CHAT_MODAL", onRequest);
      }, []);
      return <div data-testid="chat-window" />;
    },
  };
});
vi.mock("./GlobalDetailManager", () => ({ default: () => null }));
vi.mock("./BroadcastModal", () => ({ default: () => null }));
vi.mock("./LogTaskModal", () => ({ default: ({ isOpen }) => (isOpen ? <div data-testid="log-task-window" /> : null) }));
vi.mock("../pages/group-tasks/_components/CreateGroupTaskModal", () => ({ default: () => null }));
vi.mock("./offsets/ApplyLeaveModal", () => ({ default: () => null }));
vi.mock("./sor/OpportunityFormModal", () => ({ default: () => null }));
vi.mock("./RoleSwitcher", () => ({ default: () => <div data-testid="role-switcher" /> }));

describe("SideNav Component", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.innerWidth = 1440;
  });

  function renderSideNav(user) {
    vi.spyOn(AuthContext, "useAuth").mockReturnValue({
      user,
      isAuthLoading: false,
    });

    return renderWithProviders(
      <MemoryRouter>
        <SideNav />
      </MemoryRouter>
    );
  }

  it("renders Workspace module and personal links for standard user", () => {
    const user = {
      id: "u1",
      name: "Alice",
      isHead: false,
    };

    renderSideNav(user);

    expect(screen.getByText("Workspace")).toBeInTheDocument();
    expect(screen.getAllByText("Dashboard").length).toBeGreaterThan(0);
    expect(screen.getByText("My Requests")).toBeInTheDocument();
    expect(screen.queryByText("My Tasks")).not.toBeInTheDocument();
    expect(screen.queryByText("Human Resources")).not.toBeInTheDocument();
    // Flow Canvas (#884) is for Super Admins and Flow editors only, so a
    // standard employee sees no Administration group at all.
    expect(screen.queryByText("Administration")).not.toBeInTheDocument();
    expect(screen.queryByText("Flow Canvas")).not.toBeInTheDocument();
  });

  it("renders Operations and Approvals for Department Head with task flow", () => {
    const user = {
      id: "head-1",
      name: "Bob Head",
      isHead: true,
      accessRights: { task_flow: "full" },
    };

    renderSideNav(user);

    expect(screen.getByText("Workspace")).toBeInTheDocument();
    expect(screen.getByText("Operations")).toBeInTheDocument();
    expect(screen.getByText("Group Tasks")).toBeInTheDocument();
    expect(screen.getByText("Task Templates")).toBeInTheDocument();
    expect(screen.getByText("Approvals")).toBeInTheDocument();
    expect(screen.getByText("Task Approvals")).toBeInTheDocument();
  });

  it("renders Sales module with SOR Register for sales user", () => {
    const user = {
      id: "sales-1",
      name: "Charlie Sales",
      accessRights: { sales: "full" },
    };

    renderSideNav(user);

    expect(screen.getByText("Sales")).toBeInTheDocument();
    expect(screen.getByText("SORS")).toBeInTheDocument();
  });

  it("renders all ERP modules for Super Admin", () => {
    const user = {
      id: "admin-1",
      name: "Super Admin",
      accessRights: { super_admin: "full" },
    };

    renderSideNav(user);

    expect(screen.getByText("Workspace")).toBeInTheDocument();
    expect(screen.getByText("Operations")).toBeInTheDocument();
    expect(screen.getByText("Sales")).toBeInTheDocument();
    expect(screen.getByText("Approvals")).toBeInTheDocument();
    expect(screen.getByText("Human Resources")).toBeInTheDocument();
    expect(screen.getByText("Administration")).toBeInTheDocument();
    expect(screen.queryByText("Commission Pool")).not.toBeInTheDocument();
    expect(screen.getByText("Activity Log")).toBeInTheDocument();
  });

  it("renders categorized quick actions button for users", () => {
    const user = {
      id: "u1",
      name: "Alice",
      accessRights: { task_flow: "full", sales: "full" },
    };

    renderSideNav(user);

    const createBtn = screen.getByTitle("Create new...");
    expect(createBtn).toBeInTheDocument();
  });

  it("renders live link badges when badges are present", () => {
    const user = {
      id: "head-1",
      name: "Bob Head",
      isHead: true,
      accessRights: { task_flow: "full" },
    };

    vi.spyOn(useNavBadgesModule, "useNavBadges").mockReturnValue({
      allApprovals: 5,
      allApprovalsVisible: true,
    });

    renderSideNav(user);

    const linkBadge = screen.getByTestId("link-badge-All");
    expect(linkBadge).toBeInTheDocument();
    expect(linkBadge).toHaveTextContent("5");
  });

  it("opens the IPAS list on the Payment Forecast when the IPAS count is clicked", () => {
    vi.spyOn(AuthContext, "useAuth").mockReturnValue({
      user: { id: "gm", name: "GM", accessRights: { super_admin: "full" } },
      isAuthLoading: false,
    });
    vi.spyOn(useNavBadgesModule, "useNavBadges").mockReturnValue({ ipasForPayment: 3 });
    function Probe() {
      const location = useLocation();
      return <div data-testid="where">{location.pathname + location.search}</div>;
    }
    renderWithProviders(
      <MemoryRouter>
        <SideNav />
        <Probe />
      </MemoryRouter>
    );

    const badge = screen.getByTestId("link-badge-IPAS");
    expect(badge).toHaveTextContent("3");
    fireEvent.click(badge);
    expect(screen.getByTestId("where")).toHaveTextContent("/purchasing/ipas?view=payment_forecast");
  });

  it("persists accordion collapse toggle in localStorage", async () => {
    const user = {
      id: "persisted-user-1",
      name: "Persistence Test",
      accessRights: { super_admin: "full" },
    };

    const getItemSpy = vi.spyOn(window.localStorage, "getItem");
    const setItemSpy = vi.spyOn(window.localStorage, "setItem");

    renderSideNav(user);

    // Initial check
    expect(getItemSpy).toHaveBeenCalledWith("erp_sidebar_groups_persisted-user-1");

    // Click Workspace header to collapse
    const workspaceHeader = screen.getByText("Workspace");
    fireEvent.click(workspaceHeader);

    expect(setItemSpy).toHaveBeenCalledWith(
      "erp_sidebar_groups_persisted-user-1",
      expect.stringContaining('"workspace":false')
    );
  });

  // Issue #206 â€” the sidebar collapses to an icon rail app-wide, remembered
  // per person beside the group accordion state above.
  it("persists the collapse toggle in localStorage, per user", () => {
    const user = { id: "collapse-user-1", name: "Collapse Test", accessRights: { super_admin: "full" } };

    const setItemSpy = vi.spyOn(window.localStorage, "setItem");

    renderSideNav(user);

    const toggle = screen.getByTitle("Collapse sidebar");
    fireEvent.click(toggle);

    expect(setItemSpy).toHaveBeenCalledWith("erp_sidebar_collapsed_collapse-user-1", "1");
    expect(screen.getByTitle("Expand sidebar")).toBeInTheDocument();
  });

  it("starts as the icon rail below 1280px wide when nothing is saved", () => {
    window.innerWidth = 1100;
    renderSideNav({ id: "rail-user", name: "Rail Test", accessRights: { super_admin: "full" } });

    expect(screen.getByTitle("Expand sidebar")).toBeInTheDocument();
  });

  it("restores a collapsed sidebar from localStorage on load", () => {
    const user = { id: "collapse-user-2", name: "Collapse Test 2", accessRights: { super_admin: "full" } };
    localStorage.setItem("erp_sidebar_collapsed_collapse-user-2", "1");

    renderSideNav(user);

    expect(screen.getByTitle("Expand sidebar")).toBeInTheDocument();
  });

  it("signs out from the user menu at the top of the sidebar", () => {
    const logout = vi.fn();
    vi.spyOn(AuthContext, "useAuth").mockReturnValue({
      user: { id: "signout-user", name: "Sign Out Tester" },
      isAuthLoading: false,
      logout,
    });
    renderWithProviders(
      <MemoryRouter>
        <SideNav />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByText("Sign Out Tester"));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(logout).toHaveBeenCalledTimes(1);
  });

  it("phone top bar: shows the section name and opens a quick action window", async () => {
    window.matchMedia = vi.fn().mockImplementation((query) => ({
      matches: query.includes("max-width"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    vi.spyOn(AuthContext, "useAuth").mockReturnValue({
      user: { id: "u-bar", name: "Bar Tester", accessRights: { task_flow: "full" } },
      isAuthLoading: false,
    });
    renderWithProviders(
      <MemoryRouter initialEntries={["/tasks"]}>
        <SideNav />
      </MemoryRouter>
    );

    const bar = screen.getByTestId("mobile-top-bar");
    expect(bar).toHaveTextContent("Tasks");
    expect(bar).toContainElement(screen.getByRole("button", { name: "Open navigation" }));

    fireEvent.click(screen.getByRole("button", { name: "Create new" }));
    fireEvent.click(screen.getAllByRole("button", { name: /Log Task/ }).at(-1));

    // The window's code loads on first open; it then opens.
    expect(await screen.findByTestId("log-task-window")).toBeInTheDocument();
  });

  // The bug report used to sit only inside the closed menu drawer on phones,
  // so no employee ever saw it there.
  it("phone top bar: has the Report a bug button, always on screen", () => {
    stubMatchMedia();
    renderSideNav({ id: "u-bug", name: "Bug Tester" });

    const bar = screen.getByTestId("mobile-top-bar");
    expect(within(bar).getByRole("button", { name: "Report a bug" })).toBeInTheDocument();
  });

  // The bug report used to be the last thing in the side menu's scroll, so a
  // long menu (Super Admin, heads) pushed it below the bottom of the screen.
  // jsdom has no layout, so this only checks it is pinned; the real "is it on
  // screen" check is a browser one.
  it("side menu: the Report a bug footer is pinned to the bottom, not scrolled away", () => {
    stubMatchMedia();
    renderSideNav({ id: "u-admin", name: "Admin", accessRights: { super_admin: "full" } });

    const footer = screen.getByTestId("sidenav-footer");
    expect(footer).toHaveClass("sticky", "bottom-0");
    expect(within(footer).getByRole("button", { name: "Report a bug" })).toHaveTextContent("Report a bug");
  });

  function stubMatchMedia() {
    window.matchMedia = vi.fn().mockImplementation((query) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
  }

  it("keeps the group of the current page open even when it was saved closed", () => {
    stubMatchMedia();
    localStorage.setItem(
      "erp_sidebar_groups_grp-user",
      JSON.stringify({ human_resources: false, approvals: false })
    );
    vi.spyOn(AuthContext, "useAuth").mockReturnValue({
      user: { id: "grp-user", name: "Group Tester", accessRights: { super_admin: "full" } },
      isAuthLoading: false,
    });
    renderWithProviders(
      <MemoryRouter initialEntries={["/hr/management"]}>
        <SideNav />
      </MemoryRouter>
    );

    const hrLink = screen.getAllByRole("link", { name: /Employee Directory/ })[0];
    expect(hrLink.closest(".reveal")).toHaveAttribute("data-open", "true");
    expect(hrLink.closest("[inert]")).toBeNull();
    // Another group stays as saved.
    const otherLink = screen.getAllByRole("link", { name: /Task Approvals/, hidden: true })[0];
    expect(otherLink.closest(".reveal")).toHaveAttribute("data-open", "false");
    // Collapsed links are out of the tab order.
    expect(otherLink.closest("[inert]")).not.toBeNull();
    // The saved choice itself is untouched.
    expect(JSON.parse(localStorage.getItem("erp_sidebar_groups_grp-user")).human_resources).toBe(false);
    // Full label available as a tooltip.
    expect(hrLink).toHaveAttribute("title", "Employee Directory");
    localStorage.removeItem("erp_sidebar_groups_grp-user");
  });

  it("phone top bar: shows the page title on HR Management", () => {
    stubMatchMedia();
    vi.spyOn(AuthContext, "useAuth").mockReturnValue({
      user: { id: "u-hr", name: "HR", accessRights: { super_admin: "full" } },
      isAuthLoading: false,
    });
    renderWithProviders(
      <MemoryRouter initialEntries={["/hr/management"]}>
        <SideNav />
      </MemoryRouter>
    );
    expect(screen.getByTestId("mobile-top-bar")).toHaveTextContent("HR Management");
  });  // The windows' code is not in the first download: nothing mounts until asked for.
  describe("windows loaded on demand", () => {
    beforeEach(() => {
      window.matchMedia = (query) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} });
    });

    it("mounts no chat window until one is asked for", () => {
      renderSideNav({ id: "u-chat", name: "Chat Tester" });
      expect(screen.queryByTestId("chat-window")).not.toBeInTheDocument();
    });

    it("loads the chat window when the address names a chat", async () => {
      vi.spyOn(AuthContext, "useAuth").mockReturnValue({ user: { id: "u-chat", name: "Chat Tester" }, isAuthLoading: false });
      renderWithProviders(
        <MemoryRouter initialEntries={["/tasks?chat=task:42"]}>
          <SideNav />
        </MemoryRouter>
      );
      expect(await screen.findByTestId("chat-window")).toBeInTheDocument();
    });

    it("loads the chat window on an open request and passes that first request on", async () => {
      chatMock.requests.length = 0;
      renderSideNav({ id: "u-chat", name: "Chat Tester" });
      const detail = { entityId: "t-1", entityType: "TASK", entityTitle: "Fix the gate" };
      act(() => {
        window.dispatchEvent(new CustomEvent("OPEN_CHAT_MODAL", { detail }));
      });
      expect(await screen.findByTestId("chat-window")).toBeInTheDocument();
      await vi.waitFor(() => expect(chatMock.requests).toEqual([detail]));
    });

    it("shows the Role Switcher only to role simulators", async () => {
      const { unmount } = renderSideNav({ id: "u-plain", name: "Plain" });
      expect(screen.queryByTestId("role-switcher")).not.toBeInTheDocument();
      unmount();
      renderSideNav({ id: "u-sim", name: "Sim", isRoleSimulator: true });
      expect(await screen.findByTestId("role-switcher")).toBeInTheDocument();
    });
  });
});
