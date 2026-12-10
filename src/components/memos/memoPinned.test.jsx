import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { renderWithProviders, setupUser } from "@/test/support";
import * as AuthContext from "../../context/AuthContext";
import { memoService } from "../../services/memoService";
import MemoBanner from "./MemoBanner";
import MemoPopup from "./MemoPopup";
import { resetMemoPopupClosed } from "./memoPopupState";

/**
 * Spec #1580 / #1585: the pinned banner, the open-the-app popup and the slim reminder, by state.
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

function renderBoth() {
  return renderWithProviders(
    <MemoryRouter>
      <MemoBanner />
      <MemoPopup />
    </MemoryRouter>,
  );
}

describe("Memo banner, popup and reminder", () => {
  beforeEach(() => {
    resetMemoPopupClosed();
    vi.spyOn(AuthContext, "useAuth").mockReturnValue({ user: { id: "u1" } });
  });
  afterEach(() => vi.restoreAllMocks());

  it("pinned and not signed: banner shows the newest Memo, +N more and no close button", async () => {
    vi.spyOn(memoService, "list").mockResolvedValue([
      memo(2, "HR-2026-002", "Newer rule"),
      memo(1, "HR-2026-001", "Older rule"),
    ]);
    renderBoth();
    const banner = await screen.findByRole("region", { name: /memo to sign/i, hidden: true });
    expect(banner).toHaveTextContent("HR-2026-002");
    expect(banner).toHaveTextContent("Newer rule");
    expect(banner).toHaveTextContent("+1 more");
    expect(screen.getByRole("link", { name: /read and sign/i, hidden: true })).toHaveAttribute("href", "/memos?record=2");
    expect(banner.querySelector("button")).toBeNull();
  });

  it("pinned and not signed: the popup lists the Memos, newest first", async () => {
    vi.spyOn(memoService, "list").mockResolvedValue([
      memo(1, "HR-2026-001", "Older rule"),
      memo(2, "HR-2026-002", "Newer rule"),
    ]);
    renderBoth();
    const dialog = await screen.findByRole("dialog");
    const items = Array.from(dialog.querySelectorAll("li")).map((li) => li.textContent);
    expect(items[0]).toContain("HR-2026-002");
    expect(items[1]).toContain("HR-2026-001");
  });

  it("popup closed this session: stays closed while the banner stays", async () => {
    const user = setupUser();
    vi.spyOn(memoService, "list").mockResolvedValue([memo(1, "HR-2026-001", "Rule")]);
    const first = renderBoth();
    await screen.findByRole("dialog");
    await user.click(screen.getByRole("button", { name: /^close$/i }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("region", { name: /memo to sign/i, hidden: true })).toBeInTheDocument();

    // Moving around the app (a remount) does not bring it back; opening the app again does.
    first.unmount();
    renderBoth();
    await screen.findByRole("region", { name: /memo to sign/i, hidden: true });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    resetMemoPopupClosed();
  });

  it("signed: nothing shows, and signing removes it at once", async () => {
    const list = vi.spyOn(memoService, "list").mockResolvedValue([memo(1, "HR-2026-001", "Rule")]);
    const { client } = renderBoth();
    await screen.findByRole("region", { name: /memo to sign/i, hidden: true });
    list.mockResolvedValue([memo(1, "HR-2026-001", "Rule", { toSign: false, signedAt: new Date().toISOString() })]);
    await client.invalidateQueries({ queryKey: ["memos"] });
    await waitFor(() => expect(screen.queryByRole("region", { name: /memo to sign/i, hidden: true })).not.toBeInTheDocument());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("pin ended and not signed: no banner or popup, a slim reminder with the count", async () => {
    vi.spyOn(memoService, "list").mockResolvedValue([
      memo(1, "HR-2026-001", "A", { pinned_until: new Date(Date.now() - HOUR).toISOString() }),
      memo(2, "HR-2026-002", "B", { pinned_until: new Date(Date.now() - HOUR).toISOString() }),
    ]);
    renderBoth();
    const reminder = await screen.findByRole("status");
    expect(reminder).toHaveTextContent("You have 2 Memos to sign");
    expect(screen.getByRole("link", { name: /open memos/i })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /memo to sign/i, hidden: true })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("nothing to sign: none of them show", async () => {
    const list = vi.spyOn(memoService, "list").mockResolvedValue([
      memo(1, "HR-2026-001", "Rule", { toSign: false }),
    ]);
    renderBoth();
    await waitFor(() => expect(list).toHaveBeenCalled());
    expect(screen.queryByRole("region", { name: /memo to sign/i, hidden: true })).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
