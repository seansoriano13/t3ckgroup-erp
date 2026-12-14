import { createContext, useContext } from "react";

/**
 * Lets anything inside a ChatScroller jump to a Message by id.
 * `null` outside a ChatScroller, so a ReplyQuote rendered elsewhere stays
 * a plain, unclickable quote.
 */
export const ChatJumpContext = createContext(null);

export const useChatJump = () => useContext(ChatJumpContext);

/** The attribute every Chat marks a Message's row with, so a jump can find it. */
export const CHAT_MESSAGE_ATTR = "data-chat-message-id";

/** Most older pages a single jump will load while looking for its Message. */
export const MAX_JUMP_PAGES = 20;
