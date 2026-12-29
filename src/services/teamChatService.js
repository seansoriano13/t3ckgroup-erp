import { supabase } from "../lib/supabase";
import { newestFirst, olderThan } from "../lib/chatCursor";
import { resizePhoto } from "../utils/resizePhoto";

export const TEAM_CHAT_BUCKET = "team-chat-files";
const SIGNED_URL_SECONDS = 60 * 60;
const MESSAGE_SELECT = "*, author:employees!team_chat_messages_author_id_fkey(name)";
export const EVERYONE = { id: "everyone", name: "everyone", subDepartment: "Everyone in the group", pinned: true };

/** Files sit in a private bucket: a message is shown with links that only a member could ask for. */
async function withFileLinks(rows) {
  const paths = rows.flatMap((r) => r.metadata?.attachments || []).map((a) => a.path);
  if (paths.length === 0) return rows;
  const { data, error } = await supabase.storage.from(TEAM_CHAT_BUCKET).createSignedUrls(paths, SIGNED_URL_SECONDS);
  if (error) throw error;
  const links = new Map((data || []).map((d) => [d.path, d.signedUrl]));
  return rows.map((r) =>
    r.metadata?.attachments
      ? { ...r, metadata: { ...r.metadata, attachments: r.metadata.attachments.map((a) => ({ ...a, url: links.get(a.path) })) } }
      : r,
  );
}

/**
 * A reply keeps no copy of the text it quotes, so someone who joined later cannot read it. The quoted
 * messages are read here with the reader's own rights.
 */
async function withQuotes(groupId, rows) {
  const wanted = (r) => r.metadata?.replyTo?.id && !r.metadata.replyTo.removed;
  const ids = [...new Set(rows.filter(wanted).map((r) => r.metadata.replyTo.id))];
  if (ids.length === 0) return rows;
  const { data, error } = await supabase
    .from("team_chat_messages")
    .select("id, content, metadata")
    .eq("group_id", groupId)
    .in("id", ids);
  if (error) throw error;
  const quoted = new Map(
    (data || []).map((m) => [m.id, m.content || (m.metadata?.recordRefs ? "Reference" : "📷 Photo")]),
  );
  return rows.map((r) =>
    wanted(r)
      ? {
          ...r,
          metadata: {
            ...r.metadata,
            replyTo: { ...r.metadata.replyTo, content: quoted.get(r.metadata.replyTo.id) ?? "A message from before you joined" },
          },
        }
      : r,
  );
}

/** A row in the shape the shared Chat window draws. */
const toEntry = (row) => ({
  id: row.id,
  authorId: row.author_id,
  authorName: row.author?.name || null,
  type: "COMMENT",
  content: row.content,
  metadata: row.metadata,
  createdAt: row.created_at,
});

async function call(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw error;
  return data;
}

/**
 * A team chat: the Chat of an Employee Group (20270207100000_1957_team_chat).
 * Being in the group is the only right, and the database decides it; every write
 * goes through a database function.
 */
export const teamChatService = {
  /** The signed-in person's team chats, in the shape of the Conversations list. */
  async listChats() {
    return (await call("get_my_team_chats")) || [];
  },

  /** One page of the thread, oldest first: the `limit` newest before `before`. */
  async getMessagesPage(groupId, { before = null, limit = 30 } = {}) {
    const query = supabase.from("team_chat_messages").select(MESSAGE_SELECT).eq("group_id", groupId).limit(limit);
    const { data, error } = await olderThan(newestFirst(query), before);
    if (error) throw error;
    return (await withQuotes(groupId, await withFileLinks((data || []).reverse()))).map(toEntry);
  },

  /** Newest first. The database only searches what the reader may see. */
  async search(groupId, term) {
    const wanted = (term || "").trim().replace(/[\\%_]/g, "\\$&");
    if (!wanted) return [];
    const { data, error } = await newestFirst(
      supabase
        .from("team_chat_messages")
        .select(MESSAGE_SELECT)
        .eq("group_id", groupId)
        .is("metadata->removed", null)
        .ilike("content", `%${wanted}%`)
        .limit(30),
    );
    if (error) throw error;
    return (data || []).map(toEntry);
  },

  async listPeople(groupId) {
    const data = await call("team_chat_people", { p_group_id: groupId });
    return (data || []).map(({ id, name }) => ({ id, name }));
  },

  async post(groupId, content, { attachments = [], mentions = [], replyTo = null, references = [] } = {}) {
    const text = (content || "").trim();
    // A name picked and then deleted from the text mentions nobody.
    const live = mentions.filter((m) => text.includes(`@${m.name}`));
    return call("post_team_chat_message", {
      p_group_id: groupId,
      p_content: text,
      p_attachments: attachments,
      p_mention_ids: live.filter((m) => m.id !== EVERYONE.id).map((m) => m.id),
      p_mention_everyone: live.some((m) => m.id === EVERYONE.id),
      p_reply_to: replyTo?.id ?? null,
      p_references: references,
    });
  },

  async uploadFile(groupId, file) {
    const body = await resizePhoto(file);
    const safeName = file.name.replace(/[^A-Za-z0-9._-]+/g, "_");
    const path = `${groupId}/${crypto.randomUUID()}/${safeName}`;
    const { error } = await supabase.storage.from(TEAM_CHAT_BUCKET).upload(path, body, { contentType: file.type || undefined });
    if (error) throw error;
    return { path, name: file.name, type: file.type || "", bytes: file.size };
  },

  react: (messageId, emoji) => call("react_team_chat_message", { p_message_id: messageId, p_emoji: emoji }),
  unsend: (messageId) => call("unsend_team_chat_message", { p_message_id: messageId }),
  setMuted: (groupId, muted) => call("set_team_chat_mute", { p_group_id: groupId, p_muted: muted }),
  setOn: (groupId, on) => call("set_team_chat", { p_group_id: groupId, p_on: on }),

  /** "I'm in" (#1960): the running asks, each with its total and only the reader's own answer. */
  async listAsks() {
    return (await call("get_team_chat_asks")) || [];
  },
  ask: (groupId, needed, deadline) => call("ask_team_chat", { p_group_id: groupId, p_needed: needed, p_deadline: deadline }),
  /** Says I'm in, or takes it back. Resolves to the chat's state afterwards. */
  answer: (groupId, isIn) => call("answer_team_chat_ask", { p_group_id: groupId, p_in: isIn }),

  /** Which groups have a chat turned on. A Super Admin reads every row. */
  async listOnGroupIds() {
    const { data, error } = await supabase.from("team_chats").select("group_id").eq("state", "on");
    if (error) throw error;
    return (data || []).map((r) => r.group_id);
  },
};
