/**
 * A team chat (#1957) inside the shared Conversations window: listed with its
 * unread count, muted, off (read-only) and closed once the list no longer has it.
 */
import { screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, it, expect, vi } from "vitest";
import { renderWithProviders, setupUser } from "@/test/support";
import { stubRpc } from "@/test/msw/server";
import ComprehensiveChatModal from "./ComprehensiveChatModal";

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "user-1", name: "Alice" } }),
}));

const GROUP = "11111111-1111-4111-8111-111111111111";
const row = (over = {}) => ({
  entity_id: GROUP,
  entity_type: "TEAM",
  title: "Van team",
  subtitle: "Team chat",
  status: "on",
  latest_message: "Who has the van?",
  latest_author: "Sample Person",
  latest_created_at: new Date().toISOString(),
  is_unread: true,
  is_deleted: false,
  is_archived: false,
  unread_count: 3,
  is_muted: false,
  ...over,
});

function open(rows, { address = "/" } = {}) {
  stubRpc("get_user_active_chats", []);
  stubRpc("get_my_team_chats", rows);
  stubRpc("team_chat_people", [{ id: "22222222-2222-4222-8222-222222222222", name: "Sample Person" }]);
  renderWithProviders(
    <MemoryRouter initialEntries={[address]}>
      <ComprehensiveChatModal isOpen onClose={vi.fn()} />
    </MemoryRouter>,
  );
}

describe("a team chat in the Conversations window", () => {
  it("is listed with its unread count and opens with mute and search", async () => {
    const user = setupUser();
    let muted;
    stubRpc("set_team_chat_mute", (args) => (muted = args));
    open([row()]);

    expect(await screen.findByLabelText("3 unread")).toBeInTheDocument();
    await user.click(screen.getByText("Van team"));
    await user.click(await screen.findByRole("button", { name: "Mute" }));
    await waitFor(() => expect(muted).toEqual({ p_group_id: GROUP, p_muted: true }));
    expect(screen.getByRole("button", { name: "Search this chat" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Details/ })).not.toBeInTheDocument();
  });

  it("says a muted chat is muted and still counts it", async () => {
    open([row({ is_muted: true, unread_count: 2 })]);
    expect(await screen.findByLabelText("2 unread")).toBeInTheDocument();
    expect(screen.getByLabelText("Muted")).toBeInTheDocument();
  });

  it("has no message box once turned off", async () => {
    open([row({ status: "off" })], { address: `/?chat=team:${GROUP}` });
    expect(await screen.findByText("This team chat is off. You can still read it.")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Write a message/)).not.toBeInTheDocument();
  });

  it("asks whether to move here, takes the answer and can take it back (#1960)", async () => {
    const user = setupUser();
    const sent = [];
    let mine = false;
    stubRpc("get_team_chat_asks", () => [
      { group_id: GROUP, needed: 3, deadline: "2027-01-05T15:59:00Z", answered: mine ? 2 : 1, members: 4, mine, can_answer: true },
    ]);
    stubRpc("answer_team_chat_ask", (args) => {
      sent.push(args.p_in);
      mine = args.p_in;
      return "asking";
    });
    open([row({ status: "asking", latest_message: null, unread_count: 0, is_unread: false })], { address: `/?chat=team:${GROUP}` });

    const card = await screen.findByRole("region", { name: "Move the chat here?" });
    expect(card).toHaveTextContent("1 of 3 needed have said I'm in. Answer by Jan 5, 2027.");
    expect(screen.queryByPlaceholderText(/Write a message/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "I'm in" }));
    await user.click(await screen.findByRole("button", { name: "Take it back" }));
    await waitFor(() => expect(sent).toEqual([true, false]));
  });

  it("says a chat the person is not in was not found", async () => {
    open([], { address: `/?chat=team:${GROUP}` });
    expect(await screen.findByText("This chat was not found.")).toBeInTheDocument();
  });
});
