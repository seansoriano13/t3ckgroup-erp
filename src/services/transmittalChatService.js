import { supabase } from "../lib/supabase";
import { newestFirst, olderThan } from "../lib/chatCursor";

const MESSAGE_SELECT = "*, author:employees!transmittal_messages_author_id_fkey(id, name, avatar_path)";

/**
 * A Transmittal's own Chat (20270102130000_1565_transmittal_chat). Anyone who can
 * open the slip reads and posts.
 */
export const transmittalChatService = {
  /** One page of the thread, oldest first: the `limit` newest before `before`. */
  async listMessagesPage(transmittalId, { before = null, limit = 30 } = {}) {
    if (!transmittalId) return [];
    let query = supabase
      .from("transmittal_messages")
      .select(MESSAGE_SELECT)
      .eq("transmittal_id", transmittalId)
      .limit(limit);
    query = olderThan(newestFirst(query), before);
    const { data, error } = await query;
    if (error) throw error;
    return (data || []).reverse();
  },

  /**
   * Who can be mentioned: the people the database would notify, from one rule
   * (`transmittal_chat_people`, which asks `_transmittal_employee_can_read`): IPAS
   * readers, plus the four Transmittal signer lists.
   */
  async listPeople() {
    const { data, error } = await supabase.rpc("transmittal_chat_people");
    if (error) throw error;
    return (data || []).map(({ id, name, avatar_path }) => ({ id, name, avatar_path }));
  },

  async postMessage(transmittalId, authorId, content, { attachments = [], mentions = [], references = [] } = {}) {
    const text = (content || "").trim();
    const files = (attachments || []).filter((a) => a?.url);
    if (!text && files.length === 0 && references.length === 0) throw new Error("Write a message or attach a file.");

    const live = (mentions || []).filter((m) => m?.id && m?.name && text.includes(`@${m.name}`));
    const metadata = {};
    if (files.length > 0) metadata.attachments = files;
    if (live.length > 0) metadata.mentions = live.map(({ id, name }) => ({ id, name }));
    if (references.length > 0) metadata.recordRefs = references;

    const { data, error } = await supabase
      .from("transmittal_messages")
      .insert({ transmittal_id: transmittalId, author_id: authorId, content: text, metadata })
      .select(MESSAGE_SELECT)
      .single();
    if (error) throw error;
    return data;
  },
};
