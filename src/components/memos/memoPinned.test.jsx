import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { renderWithProviders } from "@/test/support";
import * as AuthContext from "../../context/AuthContext";
import { memoService } from "../../services/memoService";
import MemoBanner from "./MemoBanner";

/**
 * Spec #1580 / #1585: the pinned banner and the reminder, by state.
 */
const HOUR = 3600 * 1000;
const memo = (id, number, subject, over = {}) => ({
  id,
  number,
  version: { subject },
  posted_at: new Date(Date.now() - (10 - id) * HOUR).toISOString(),
  pinned_until: new Date(Date.now() + 5 * HOUR).toISOString(),
  toSign: true,
  signedAt: null,
  ...over,
});

function renderBanner() {
  return renderWithProviders(
    <MemoryRouter>
      <MemoBanner />
    </MemoryRouter>,
  );
}

describe("Memo banner and reminder", () => {
  beforeEach(() => {
    vi.spyOn(AuthContext, "useAuth").mockReturnValue({ user: { id: "u1" } });
  });
  afterEach(() => vi.restoreAllMocks());

  it("pinned and not signed: banner shows the newest Memo, +N more and no close button", async () => {
    vi.spyOn(memoService, "list").mockResolvedValue([
      memo(2, "HR-2026-002", "Newer rule"),
      memo(1, "HR-2026-001", "Older rule"),
    ]);
    renderBanner();
    const banner = await screen.findByRole("region", { name: /memo to sign/i, hidden: true });
    expect(banner).toHaveTextContent("HR-2026-002");
    expect(banner).toHaveTextContent("Newer rule");
    expect(banner).toHaveTextContent("+1 more");
    expect(screen.getByRole("link", { name: /read and sign/i, hidden: true })).toHaveAttribute("href", "/memos?record=2");
    expect(banner.querySelector("button")).toBeNull();
  });

  it("signed: nothing shows, and signing removes it at once", async () => {
    const list = vi.spyOn(memoService, "list").mockResolvedValue([memo(1, "HR-2026-001", "Rule")]);
    const { client } = renderBanner();
    await screen.findByRole("region", { name: /memo to sign/i, hidden: true });
    list.mockResolvedValue([memo(1, "HR-2026-001", "Rule", { toSign: false, signedAt: new Date().toISOString() })]);
    await client.invalidateQueries({ queryKey: ["memos"] });
    await waitFor(() => expect(screen.queryByRole("region", { name: /memo to sign/i, hidden: true })).not.toBeInTheDocument());
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("pin ended and not signed: no banner, a reminder with the count", async () => {
    vi.spyOn(memoService, "list").mockResolvedValue([
      memo(1, "HR-2026-001", "A", { pinned_until: new Date(Date.now() - HOUR).toISOString() }),
      memo(2, "HR-2026-002", "B", { pinned_until: new Date(Date.now() - HOUR).toISOString() }),
    ]);
    renderBanner();
    const reminder = await screen.findByRole("status");
    expect(reminder).toHaveTextContent("You have 2 Memos to sign");
    expect(screen.getByRole("link", { name: /open memos/i })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /memo to sign/i, hidden: true })).not.toBeInTheDocument();
  });

  it("nothing to sign: none of them show", async () => {
    const list = vi.spyOn(memoService, "list").mockResolvedValue([
      memo(1, "HR-2026-001", "Rule", { toSign: false }),
    ]);
    renderBanner();
    await waitFor(() => expect(list).toHaveBeenCalled());
    expect(screen.queryByRole("region", { name: /memo to sign/i, hidden: true })).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
