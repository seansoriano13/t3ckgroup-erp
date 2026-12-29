import { supabase } from "../lib/supabase";
import { newestFirst, olderThan } from "../lib/chatCursor";
import { ACCESS_COLUMN, readsIpasByAccess } from "../utils/personAccess";

const MESSAGE_SELECT = "*, author:employees!ipas_messages_author_id_fkey(id, name, avatar_path)";
const PERSON_SELECT = "id, name, avatar_path";

/**
 * The IPAS's own Chat (20261217100000_ipas_chat). Anyone who can read IPAS reads
 * and posts; who is notified is the database's call (a trigger on every message).
 */
/** Sign-off lists whose members can't open an IPAS by being on them (see `ipas_can_read`). */
const LISTS_THAT_DONT_OPEN_AN_IPAS = new Set(["payers", "request_approvers", "commission_management", "commission_final_approvers", "accreditation_approvers"]);

export const ipasChatService = {
  /** One page of the thread, oldest first: the `limit` newest before `before`. */
  async listMessagesPage(ipasId, { before = null, limit = 30 } = {}) {
    if (!ipasId) return [];
    let query = supabase
      .from("ipas_messages")
      .select(MESSAGE_SELECT)
      .eq("ipas_id", ipasId)
      .limit(limit);
    query = olderThan(newestFirst(query), before);
    const { data, error } = await query;
    if (error) throw error;
    return (data || []).reverse();
  },

  /**
   * Who can be mentioned: everyone who can open an IPAS (Purchasing, Finance, Logistics, a
   * Super Admin, or anyone on an IPAS sign-off list), by name. The same people the database
   * notifies of a mention (`_ipas_employee_can_read`): the Payers and Request approvers lists
   * and the Transmittal lists don't open an IPAS, so a mention of them would reach nobody.
   */
  async listPeople() {
    const [everyone, lists] = await Promise.all([
      supabase
        .from("employees")
        .select(`${PERSON_SELECT}, ${ACCESS_COLUMN}`)
        .not("is_deleted", "is", true),
      supabase.from("ipas_signer_lists").select(`list_key, employee:employees(${PERSON_SELECT}, is_deleted)`),
    ]);
    if (everyone.error) throw everyone.error;
    if (lists.error) throw lists.error;
    const byId = new Map(
      (everyone.data || []).filter(readsIpasByAccess).map(({ id, name, avatar_path }) => [id, { id, name, avatar_path }]),
    );
    for (const row of lists.data || []) {
      const e = row.employee;
      const key = String(row.list_key || "");
      if (!e || e.is_deleted || key.startsWith("transmittal_") || LISTS_THAT_DONT_OPEN_AN_IPAS.has(key)) continue;
      if (!byId.has(e.id)) byId.set(e.id, { id: e.id, name: e.name, avatar_path: e.avatar_path });
    }
    return [...byId.values()].sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  },

  /**
   * Every file posted in the Chat, newest message first, in one read: only the messages that carry
   * attachments, never the whole thread. `[{ messageId, at, by, attachment }]`, one per file.
   */
  async listAttachments(ipasId) {
    if (!ipasId) return [];
    const { data, error } = await supabase
      .from("ipas_messages")
      .select("id, created_at, metadata, author:employees!ipas_messages_author_id_fkey(id, name)")
      .eq("ipas_id", ipasId)
      .not("metadata->attachments", "is", null)
      .order("created_at", { ascending: false });
    if (error) throw error;
    return (data || []).flatMap((message) =>
      (Array.isArray(message.metadata?.attachments) ? message.metadata.attachments : [])
        .filter((attachment) => attachment?.url || attachment?.path)
        .map((attachment) => ({ messageId: message.id, at: message.created_at, by: message.author?.name ?? null, attachment })),
    );
  },

  async postMessage(ipasId, authorId, content, { attachments = [], mentions = [], references = [] } = {}) {
    const text = (content || "").trim();
    const files = (attachments || []).filter((a) => a?.url);
    if (!text && files.length === 0 && references.length === 0) throw new Error("Write a message or attach a file.");

    const live = (mentions || []).filter((m) => m?.id && m?.name && text.includes(`@${m.name}`));
    const metadata = {};
    if (files.length > 0) metadata.attachments = files;
    if (live.length > 0) metadata.mentions = live.map(({ id, name }) => ({ id, name }));
    if (references.length > 0) metadata.recordRefs = references;

    const { data, error } = await supabase
      .from("ipas_messages")
      .insert({ ipas_id: ipasId, author_id: authorId, content: text, metadata })
      .select(MESSAGE_SELECT)
      .single();
    if (error) throw error;
    return data;
  },
};
