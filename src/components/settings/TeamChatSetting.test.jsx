/** A group's team chat in Settings (#1957, #1960): open it, or ask the team first. */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { setupUser } from "@/test/support";
import TeamChatSetting from "./TeamChatSetting";

const group = { id: "g1", name: "Van team", memberIds: ["a", "b", "c"] };
const show = (props) => render(<TeamChatSetting group={group} chatOn={false} onSetChat={vi.fn()} onAsk={vi.fn()} {...props} />);

describe("the team chat row", () => {
  it("asks the team with a number and a day, ending that day in Manila", async () => {
    const user = setupUser();
    const onAsk = vi.fn();
    show({ onAsk });

    await user.click(screen.getByRole("button", { name: "Ask the team first" }));
    expect(screen.getByRole("spinbutton")).toHaveValue(2);
    fireEvent.change(screen.getByLabelText(/Answer by/), { target: { value: "2099-01-05" } });
    await user.click(screen.getByRole("button", { name: "Ask the team" }));

    expect(onAsk).toHaveBeenCalledWith(2, "2099-01-05T23:59:00+08:00");
  });

  it("shows the total while asking and still lets the switch open it", async () => {
    const user = setupUser();
    const onSetChat = vi.fn();
    show({ onSetChat, ask: { answered: 1, needed: 2, deadline: "2027-01-05T15:59:00Z" } });

    expect(screen.getByText(/1 of 2 needed have said I'm in. Answer by Jan 5, 2027/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ask the team first" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "Team chat for Van team" }));
    expect(onSetChat.mock.calls[0][0]).toBe(true);
  });
});
