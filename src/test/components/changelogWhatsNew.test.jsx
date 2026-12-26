import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ user: null }));
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: auth.user }) }));
vi.mock("@/lib/supabase", () => ({
  supabase: { from: () => ({ update: () => ({ eq: () => Promise.resolve({ error: null }) }) }) },
}));

// A fixed list, so a new release at the top of the real changelog cannot change what these cases mean.
vi.mock("@/data/changelog.json", () => ({
  default: [
    { date: "2026-11-13", title: "One Canvass", version: "1.10.6", modules: ["purchasing.canvasses"], changes: ["Canvass change."] },
    { date: "2026-11-12", title: "Older", version: "1.10.5", modules: ["sales"], changes: ["Older change."] },
    { date: "2026-11-01", title: "Everyone", version: "1.9.0", changes: ["Everyone change."] },
  ],
}));

import ChangelogModal from "@/components/ChangelogModal";
import { useReleaseNotesDot } from "@/hooks/useReleaseNotesDot";
import { entryTouchesUser, getUnreadVersion } from "@/utils/changelogAccess";
import changelog from "@/data/changelog.json";

const latest = changelog[0];
const salesExec = { id: "sales-1", role: "EMPLOYEE", department: "Sales", accessRights: { sales: "full" }, lastSeenChangelogVersion: "1.0.0" };
const purchaser = { id: "buyer-1", role: "EMPLOYEE", department: "Purchasing", accessRights: { purchasing: "full" }, lastSeenChangelogVersion: "1.0.0" };

function Dot() {
  return useReleaseNotesDot(auth.user) ? <span data-testid="dot" /> : null;
}

function renderApp() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <ChangelogModal />
      <Dot />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
});

describe("What's New by module (#1011)", () => {
  it("tags the latest release for Canvass only, and every entry is still listed", () => {
    expect(latest.version).toBe("1.10.6");
    expect(latest.modules).toEqual(["purchasing.canvasses"]);
    expect(changelog.length).toBe(3);
  });

  it("entries with no modules are for everyone", () => {
    expect(entryTouchesUser({ version: "9.9.9" }, salesExec)).toBe(true);
    expect(entryTouchesUser({ modules: [] }, salesExec)).toBe(true);
  });

  it("a Sales Executive who saw 1.10.5 gets no popup for 1.10.6, but a dot on Release Notes", async () => {
    auth.user = { ...salesExec, lastSeenChangelogVersion: "1.10.5" };
    renderApp();

    expect(screen.queryByText("What's New")).not.toBeInTheDocument();
    expect(await screen.findByTestId("dot")).toBeInTheDocument();
    expect(getUnreadVersion(salesExec.id)).toBe(latest.version);
    // Recorded as seen, so it does not ask again.
    expect(localStorage.getItem(`changelog_dismissed_${salesExec.id}`)).toBe(latest.version);
  });

  it("a purchaser is shown the popup and no dot", async () => {
    auth.user = purchaser;
    renderApp();

    expect(await screen.findByText("What's New")).toBeInTheDocument();
    expect(screen.queryByTestId("dot")).not.toBeInTheDocument();
  });
});

describe("What's New lists every unseen entry", () => {
  it("lists each entry since the last one seen that the person can open, each with its date", async () => {
    auth.user = salesExec; // last saw 1.0.0
    renderApp();

    expect(await screen.findByText("2 updates since your last visit")).toBeInTheDocument();
    expect(screen.getByText("Older")).toBeInTheDocument();
    expect(screen.getByText("Everyone")).toBeInTheDocument();
    expect(screen.queryByText("One Canvass")).not.toBeInTheDocument(); // not for Sales
    expect(screen.getByText("Nov 12, 2026")).toBeInTheDocument();
    expect(screen.getByText(/Version 1\.10\.5/)).toBeInTheDocument();
  });

  it("leaves out what the browser already saw", async () => {
    auth.user = salesExec;
    localStorage.setItem(`changelog_dismissed_${salesExec.id}`, "1.9.0");
    renderApp();

    // Only 1.10.5 is newer and for Sales, so it shows as a single entry.
    expect(await screen.findByText("Older")).toBeInTheDocument();
    expect(screen.getByText("Version 1.10.5")).toBeInTheDocument();
    expect(screen.queryByText("Everyone")).not.toBeInTheDocument();
  });

  it("dismissing records the newest version as seen", async () => {
    const user = userEvent.setup();
    auth.user = purchaser;
    renderApp();

    await user.click(await screen.findByRole("button", { name: "Continue to App" }));
    expect(localStorage.getItem(`changelog_dismissed_${purchaser.id}`)).toBe(latest.version);
  });
});

describe("What's New opens a release reel", () => {
  function Address() {
    const { pathname, search } = useLocation();
    return <span data-testid="address">{pathname + search}</span>;
  }

  it("offers to watch it, and goes straight to it", async () => {
    const reel = { date: "2026-12-27", title: "Reels", version: "1.111.4", changes: ["Short reels."], link: "/release-notes?reel=holidays-in-leave" };
    changelog.unshift(reel);
    try {
      auth.user = { ...purchaser, lastSeenChangelogVersion: "1.10.6" };
      // The modal reads the list once, when it is loaded.
      vi.resetModules();
      const { default: FreshModal } = await import("@/components/ChangelogModal");
      render(
        <MemoryRouter initialEntries={["/"]}>
          <FreshModal />
          <Address />
        </MemoryRouter>,
      );
      await userEvent.click(await screen.findByRole("button", { name: "Watch what's new" }));
      await waitFor(() => expect(screen.getByTestId("address")).toHaveTextContent(reel.link));
    } finally {
      changelog.shift();
    }
  });
});
