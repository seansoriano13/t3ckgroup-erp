import { supabase } from "../lib/supabase";
import { fetchAllRows } from "../lib/fetchAllRows";

const COMMENT_SELECT =
  "id, reel_id, parent_id, content, mentions, created_at, removed_at, author:employees!release_reel_comments_author_id_fkey(id, name, avatar_path)";

async function call(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw error;
  return data;
}

/**
 * What people do with the release reels (20270202090000_release_reel_people): comments, saves,
 * shares, and how each reel is watched. A reel is named by its id, never by a row: the reels
 * themselves are files in the app.
 */
export const releaseReelService = {
  /** Comment counts for everyone, and this person's saved, watched and put-off reels. */
  mine: () => call("my_release_reels"),

  /** Every comment on a reel, oldest first. */
  listComments: (reelId) =>
    fetchAllRows(() =>
      supabase.from("release_reel_comments").select(COMMENT_SELECT).eq("reel_id", reelId).order("created_at").order("id"),
    ),

  /** The newest comments on any reel, for the Reels tab. */
  async latestComments(limit = 8) {
    const { data, error } = await supabase
      .from("release_reel_comments")
      .select(COMMENT_SELECT)
      .is("removed_at", null)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) throw error;
    return data ?? [];
  },

  addComment: (reelId, content, { parentId = null, mentions = [] } = {}) =>
    call("add_release_reel_comment", { p_reel: reelId, p_content: content, p_parent: parentId, p_mentions: mentions.map((m) => m.id) }),
  removeComment: (id) => call("remove_release_reel_comment", { p_id: id }),
  setSaved: (reelId, saved) => call("set_release_reel_saved", { p_reel: reelId, p_saved: saved }),
  /** Sends each person a notice. Returns how many were told. */
  share: (reel, people, note) => call("share_release_reel", { p_reel: reel.id, p_title: reel.title, p_people: people, p_note: note || null }),

  recordView: (view) =>
    call("record_release_reel_view", {
      p_view: view.id,
      p_reel: view.reelId,
      p_source: view.source,
      p_seconds: Math.round(view.seconds),
      p_parts: view.parts,
      p_finished: view.finished,
      p_sound: view.sound,
      p_opened_page: view.openedPage,
    }),
  recordOffer: (reelId, place, answer) => call("record_release_reel_offer", { p_reel: reelId, p_place: place, p_answer: answer }),

  /** Super Admin only. `from` and `to` are Manila days, or null for all time. */
  report: ({ from = null, to = null } = {}, kind = "release") => call("release_reel_report", { p_from: from, p_to: to, p_kind: kind }),
};
