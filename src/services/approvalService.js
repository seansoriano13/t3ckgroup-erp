import { supabase } from "../lib/supabase";

/**
 * The approval engine's reads and its one answer (#1513, spec #1508). Every Live Approval type goes
 * through these four calls; what is particular to a type lives in `approvalTypes.jsx`.
 */
export const approvalService = {
  /** Every Live Approval waiting for the signed-in person, newest first. `type` narrows to one type. */
  async waitingForMe(type = null) {
    const { data, error } = await supabase.rpc("approval_waiting_for_me", { p_type: type });
    if (error) throw error;
    return data || [];
  },

  /** One record's Approval: its steps, answers, and whether the caller may answer. Null when none. */
  async forRecord(type, recordId) {
    const { data, error } = await supabase.rpc("approval_for_record", { p_type: type, p_record: recordId });
    if (error) throw error;
    return data ?? null;
  },

  /** The type's mode: 'off', 'silent' or 'live'. A read that fails counts as off, so old screens stay. */
  async mode(type) {
    const { data, error } = await supabase.rpc("approval_mode", { p_type: type });
    if (error) return "off";
    return data || "off";
  },

  /**
   * Whether a no blocks the module or only warns, while the type is Live (#1514). Anything but "Live and
   * set to warn" reads as blocking, so a failed read leaves today's rule.
   */
  async warnsOnly(type) {
    const { data, error } = await supabase.from("approval_types").select("mode, no_blocks").eq("key", type).maybeSingle();
    if (error || !data) return false;
    return data.mode === "live" && data.no_blocks === false;
  },

  /** An answer at a step. A decline or return needs a reason; the database refuses without one. */
  async answer({ type, recordId, step, answer, reason = null, detail = {}, seenState = null }) {
    const { data, error } = await supabase.rpc("approval_answer", {
      p_type: type,
      p_record: recordId,
      p_step: step,
      p_answer: answer,
      p_reason: reason,
      p_detail: detail,
      p_seen_state: seenState,
    });
    if (error) throw error;
    return data;
  },

  /** Take an answer back, with a reason (an undo). Only where the type lets an answer change. */
  async takeBack({ type, recordId, step, reason }) {
    const { data, error } = await supabase.rpc("approval_take_back", {
      p_type: type,
      p_record: recordId,
      p_step: step,
      p_reason: reason,
    });
    if (error) throw error;
    return data;
  },
};
