import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { createTestQueryClient } from "@/test/support.jsx";
import { stubRpc } from "@/test/msw/server";
import * as AuthContext from "@/context/AuthContext";
import ActivityBanner from "./ActivityBanner";

const MIN = 60_000;
const day = (id, startMin, lenMin, extra = {}) => ({
  request_id: id,
  day_id: id,
  activity_type: "MEETING",
  purpose: `Purpose ${id}`,
  meeting_type: "ONLINE",
  meeting_link: null,
  starts_at: new Date(Date.now() + startMin * MIN).toISOString(),
  ends_at: new Date(Date.now() + (startMin + lenMin) * MIN).toISOString(),
  ...extra,
});

function renderBanner() {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <MemoryRouter>
        <ActivityBanner />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const widths = [
  ["desktop", 1280],
  ["phone", 375],
];

describe("ActivityBanner", () => {
  beforeEach(() => {
    vi.spyOn(AuthContext, "useAuth").mockReturnValue({ user: { id: "u1" }, isAuthLoading: false });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows nothing when there is no Activity today", async () => {
    stubRpc("my_activities_today", []);
    renderBanner();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("region", { name: "Activity today" })).toBeNull();
  });

  it.each(widths)("counts down to a start, with Join and View (%s)", async (_name, width) => {
    window.innerWidth = width;
    stubRpc("my_activities_today", [day("a", 10, 30, { meeting_link: "https://meet.example.com/x" })]);
    renderBanner();
    const bar = await screen.findByRole("region", { name: "Activity today" });
    expect(bar).toHaveTextContent(/Starts in (9|10) min/);
    expect(bar).toHaveTextContent("Purpose a");
    expect(screen.getByRole("link", { name: "Join" })).toHaveAttribute("href", "https://meet.example.com/x");
    expect(screen.getByRole("link", { name: "Join" })).toHaveAttribute("target", "_blank");
    expect(screen.getByRole("link", { name: "View" })).toHaveAttribute("href", "/calendar?entry=meeting:a");
    // One line: a single row with the purpose set to truncate, never wrapping.
    expect(bar.className).toMatch(/\bflex\b/);
    expect(bar.className).not.toMatch(/flex-wrap/);
    expect(bar.querySelector("p")).toHaveClass("truncate");
  });

  it("has no Join without a meeting link", async () => {
    stubRpc("my_activities_today", [day("a", -5, 30)]);
    renderBanner();
    expect(await screen.findByText("Happening now")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Join" })).toBeNull();
  });

  it("shows the soonest with +N more that opens the Calendar", async () => {
    stubRpc("my_activities_today", [day("b", -2, 30), day("a", -5, 30)]);
    renderBanner();
    expect(await screen.findByText("Purpose a")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "+1 more" })).toHaveAttribute("href", "/calendar");
  });

  it("dismisses one Activity only, and remembers it on the device", async () => {
    stubRpc("my_activities_today", [day("a", -5, 30), day("b", 3, 30)]);
    const first = renderBanner();
    expect(await screen.findByText("Purpose a")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(screen.getByText("Purpose b")).toBeInTheDocument());
    expect(screen.queryByText("Purpose a")).toBeNull();
    first.unmount();
    renderBanner();
    expect(await screen.findByText("Purpose b")).toBeInTheDocument();
    expect(screen.queryByText("Purpose a")).toBeNull();
  });
});
