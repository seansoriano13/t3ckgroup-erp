/** React Query keys for Transmittals (#252). */
export const transmittalKeys = {
  all: ["transmittals"],
  list: ["transmittals", "list"],
  detail: (id) => ["transmittals", "detail", id],
  options: ["transmittals", "options"],
};

/** A Transmittal's chat thread (#1565). */
export const transmittalMessagesKey = (id) => ["transmittals", "messages", id];
/** Everyone who can be mentioned in a Transmittal chat. */
export const transmittalChatPeopleKey = ["transmittals", "chat-people"];
