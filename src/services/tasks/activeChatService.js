import { supabase } from "../../lib/supabase";
import { teamChatService } from "../teamChatService";

export const activeChatService = {
  /**
   * Fetch all active chats where the user is involved.
   * Leverages the `get_user_active_chats` RPC for robust calculation.
   */
  async getActiveChats(userId, limit = 30) {
    if (!userId) return [];

    const [{ data, error }, teamChats] = await Promise.all([
      supabase.rpc("get_user_active_chats", { p_user_id: userId, p_limit: limit }),
      // A failure here must not take the other chats off the screen.
      teamChatService.listChats().catch((err) => {
        console.error("Failed to load team chats:", err);
        return [];
      }),
    ]);

    if (error) throw new Error(error.message);
    if (teamChats.length === 0) return data || [];

    // Newest first, team chats among the rest.
    return [...(data || []), ...teamChats].sort(
      (a, b) => new Date(b.latest_created_at) - new Date(a.latest_created_at),
    );
  },

  /**
   * Mark a chat thread as read for the current user
   */
  async markAsRead(userId, entityType, entityId) {
    if (!userId || !entityType || !entityId) return;

    // Upsert the read receipt. Convert entityId to string to match the DB schema (TEXT).
    // The database stamps last_read_at with its own clock (chat_reads_one_name), so a device
    // clock that runs behind or ahead can't leave a thread unread or hide a later message.
    const { error } = await supabase
      .from("chat_read_receipts")
      .upsert(
        {
          user_id: userId,
          entity_type: entityType,
          entity_id: String(entityId),
          last_read_at: new Date(Date.now() + 1000).toISOString(),
        },
        { onConflict: "user_id,entity_type,entity_id" } // Upsert condition
      );

    if (error) {
       console.error("Failed to mark chat as read:", error);
    }
  },

  /**
   * Bulk archive chats
   */
  async archiveChats(userId, chats) {
    if (!userId || !chats || chats.length === 0) return;
    
    const payload = chats.map(c => ({
      user_id: userId,
      entity_type: c.entityType || c.entity_type,
      entity_id: String(c.entityId || c.entity_id),
      archived_at: new Date().toISOString()
    }));

    const { error } = await supabase
      .from("chat_user_archives")
      .upsert(payload, { onConflict: "user_id,entity_type,entity_id" });

    if (error) throw new Error(error.message);
  },

  /**
   * Bulk unarchive chats
   */
  async unarchiveChats(userId, chats) {
    if (!userId || !chats || chats.length === 0) return;
    
    const promises = chats.map(c => 
      supabase.from("chat_user_archives")
        .delete()
        .eq("user_id", userId)
        .eq("entity_type", c.entityType || c.entity_type)
        .eq("entity_id", String(c.entityId || c.entity_id))
    );
    
    const results = await Promise.all(promises);
    for (const res of results) {
      if (res.error) throw new Error(res.error.message);
    }
  }
};
