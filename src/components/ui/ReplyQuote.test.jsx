import { describe, it, expect, vi, beforeAll } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import toast from "react-hot-toast";
import ChatScroller from "./ChatScroller";
import ReplyQuote from "./ReplyQuote";

vi.mock("react-hot-toast", () => ({ default: vi.fn() }));

beforeAll(() => {
  // jsdom has no IntersectionObserver; ChatScroller only needs it to auto-load at the top.
  globalThis.IntersectionObserver ??= class {
    observe() {}
    disconnect() {}
  };
});

const msg = (id, content, replyTo) => ({ id, content, replyTo });

function Chat({ messages, hasMore = false, isFetchingMore = false, onLoadMore }) {
  return (
    <ChatScroller
      firstKey={messages[0]?.id}
      lastKey={messages[messages.length - 1]?.id}
      hasMore={hasMore}
      isFetchingMore={isFetchingMore}
      onLoadMore={onLoadMore}
    >
      {messages.map((m) => (
        <div key={m.id} data-chat-message-id={m.id}>
          <ReplyQuote replyTo={m.replyTo} />
          <p>{m.content}</p>
        </div>
      ))}
    </ChatScroller>
  );
}

const row = (id) => document.querySelector(`[data-chat-message-id="${id}"]`);

describe("ReplyQuote", () => {
  it("is a plain quote outside a Chat", () => {
    render(<ReplyQuote replyTo={{ id: "a", authorName: "Ana", content: "Hello" }} />);
    expect(screen.getByText("Hello")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("jumps to and flashes the quoted Message when it is loaded", async () => {
    render(
      <Chat
        messages={[
          msg("a", "Original"),
          msg("b", "Something else"),
          msg("c", "My reply", { id: "a", authorName: "Ana", content: "Original" }),
        ]}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: /go to ana's original message/i }));
    expect(row("a")).toHaveAttribute("data-chat-highlight");
    expect(row("b")).not.toHaveAttribute("data-chat-highlight");
  });

  it("loads older Messages until the quoted one appears", async () => {
    const onLoadMore = vi.fn();
    const reply = msg("c", "My reply", { id: "a", authorName: "Ana", content: "Original" });
    const { rerender } = render(<Chat messages={[reply]} hasMore onLoadMore={onLoadMore} />);

    await userEvent.click(screen.getByRole("button", { name: /go to ana's original message/i }));
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    rerender(<Chat messages={[reply]} hasMore isFetchingMore onLoadMore={onLoadMore} />);
    rerender(<Chat messages={[msg("b", "Older"), reply]} hasMore onLoadMore={onLoadMore} />);
    expect(onLoadMore).toHaveBeenCalledTimes(2);

    rerender(<Chat messages={[msg("a", "Original"), msg("b", "Older"), reply]} onLoadMore={onLoadMore} />);
    expect(row("a")).toHaveAttribute("data-chat-highlight");
    expect(toast).not.toHaveBeenCalled();
  });

  it("says so when the quoted Message is not in the Chat any more", async () => {
    render(<Chat messages={[msg("c", "My reply", { id: "gone", authorName: "Ana", content: "Old" })]} />);
    await userEvent.click(screen.getByRole("button", { name: /go to ana's original message/i }));
    expect(toast).toHaveBeenCalledWith("The original message is no longer in this chat.");
  });
});
