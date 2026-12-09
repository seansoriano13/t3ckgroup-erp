import { supabase } from "../lib/supabase";

const MESSAGE_SELECT = "*, author:employees!transmittal_messages_author_id_fkey(id, name, avatar_path)";
const PERSON_SELECT = "id, name, avatar_path";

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
      .order("created_at", { ascending: false })
      .limit(limit);
    if (before) query = query.lt("created_at", before);
    const { data, error } = await query;
    if (error) throw error;
    return (data || []).reverse();
  },

  /**
   * Who can be mentioned: everyone who can open Transmittals (Purchasing, Finance, a
   * Super Admin, or anyone on any sign-off or Transmittal staff list), by name.
   */
  async listPeople() {
    const [flags, lists] = await Promise.all([
      supabase
        .from("employees")
        .select(PERSON_SELECT)
        .or("has_purchasing_flow.eq.true,has_finance_flow.eq.true,is_super_admin.eq.true")
        .not("is_deleted", "is", true),
      supabase.from("ipas_signer_lists").select(`list_key, employee:employees(${PERSON_SELECT}, is_deleted)`),
    ]);
    if (flags.error) throw flags.error;
    if (lists.error) throw lists.error;
    const byId = new Map((flags.data || []).map((p) => [p.id, p]));
    for (const row of lists.data || []) {
      const e = row.employee;
      if (!e || e.is_deleted) continue;
      if (!byId.has(e.id)) byId.set(e.id, { id: e.id, name: e.name, avatar_path: e.avatar_path });
    }
    return [...byId.values()].sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  },

  async postMessage(transmittalId, authorId, content, { attachments = [], mentions = [] } = {}) {
    const text = (content || "").trim();
    const files = (attachments || []).filter((a) => a?.url);
    if (!text && files.length === 0) throw new Error("Write a message or attach a file.");

    const live = (mentions || []).filter((m) => m?.id && m?.name && text.includes(`@${m.name}`));
    const metadata = {};
    if (files.length > 0) metadata.attachments = files;
    if (live.length > 0) metadata.mentions = live.map(({ id, name }) => ({ id, name }));

    const { data, error } = await supabase
      .from("transmittal_messages")
      .insert({ transmittal_id: transmittalId, author_id: authorId, content: text, metadata })
      .select(MESSAGE_SELECT)
      .single();
    if (error) throw error;
    return data;
  },
};
