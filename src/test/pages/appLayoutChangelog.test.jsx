import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { createTestQueryClient } from "../support.jsx";
import AppLayout from "../../pages/_app";
import * as AuthContext from "../../context/AuthContext";

vi.mock("../../components/RouteProgress", () => ({ default: () => null }));
vi.mock("../../components/SideNav", () => ({ default: () => null }));
const changelog = vi.hoisted(() => ({ mounts: 0 }));
vi.mock("../../components/ChangelogModal", () => ({
  default: function ChangelogStub() {
    changelog.mounts += 1;
    return <div data-testid="whats-new" />;
  },
}));

// What's New and changelog.json are not in the first download: they load only
// when this build's release is newer than the one the person last saw. Under
// Vitest the build's release is "test", which counts as no newer than any.
describe("AppLayout: What's New loads only when there is something new", () => {
  beforeEach(() => {
    changelog.mounts = 0;
    localStorage.clear();
  });

  function renderAs(user) {
    vi.spyOn(AuthContext, "useAuth").mockReturnValue({ user, isAuthLoading: false });
    return render(
      <QueryClientProvider client={createTestQueryClient()}>
        <MemoryRouter initialEntries={["/tasks"]}>
          <Routes>
            <Route element={<AppLayout />}>
              <Route path="*" element={<div>Page</div>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
  }

  it("loads it for an account that has seen no release yet", async () => {
    renderAs({ id: "u-new", name: "New Person", lastSeenChangelogVersion: null });
    expect(await screen.findByTestId("whats-new")).toBeInTheDocument();
  });

  it("does not load it when the person has already seen this release", async () => {
    renderAs({ id: "u-seen", name: "Seen Person", lastSeenChangelogVersion: "1.0.0" });
    await screen.findByText("Page");
    expect(screen.queryByTestId("whats-new")).not.toBeInTheDocument();
    expect(changelog.mounts).toBe(0);
  });

  it("reads this browser's record too", async () => {
    localStorage.setItem("changelog_dismissed_u-local", "1.0.0");
    renderAs({ id: "u-local", name: "Local Person", lastSeenChangelogVersion: null });
    await screen.findByText("Page");
    expect(screen.queryByTestId("whats-new")).not.toBeInTheDocument();
  });
});
