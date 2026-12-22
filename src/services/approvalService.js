import { supabase } from "../lib/supabase";
import { fetchAllRows } from "../lib/fetchAllRows";

/**
 * The approval engine's reads and its one answer (#1513, spec #1508). Every Live Approval type goes
 * through these four calls; what is particular to a type lives in `approvalTypes.jsx`.
 */
export const approvalService = {
  /**
   * Every Live Approval waiting for the signed-in person, newest first. `type` narrows to one type.
   * Read page by page: the server returns at most 1,000 rows per call, so a long queue (an HR
   * reviewer can have thousands of tasks waiting) would otherwise stop at 1,000 with no error.
   */
  async waitingForMe(type = null) {
    return fetchAllRows(() =>
      supabase
        .rpc("approval_waiting_for_me", { p_type: type })
        .order("opened_at", { ascending: false })
        .order("approval_id"),
      // Every call works out the whole list, so read the pages after the first four at a time.
      { concurrency: 4 },
    );
  },

  /** One record's Approval: its steps, answers, and whether the caller may answer. Null when none. */
  async forRecord(type, recordId) {
    const { data, error } = await supabase.rpc("approval_for_record", { p_type: type, p_record: recordId });
    if (error) throw error;
    return data ?? null;
  },

  /**
   * Whether a no blocks the module or only warns (#1514). Anything but "set to warn" reads as blocking, so a
   * failed read leaves the blocking rule.
   */
  async warnsOnly(type) {
    const { data, error } = await supabase.from("approval_types").select("no_blocks").eq("key", type).maybeSingle();
    if (error || !data) return false;
    return data.no_blocks === false;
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

  /**
   * Several answers at once (#1521): one call, one task at a time on the database side, so a task the
   * engine refuses does not stop the others. `items` are `{ record, step, answer, reason, detail }`.
   * Returns `[{ record, ok, error }]`.
   */
  async answerMany(type, items) {
    const { data, error } = await supabase.rpc("approval_answer_many", { p_type: type, p_items: items });
    if (error) throw error;
    return data || [];
  },

  /** Several answers taken back at once, the same way. `items` are `{ record, step, reason }`. */
  async takeBackMany(type, items) {
    const { data, error } = await supabase.rpc("approval_take_back_many", { p_type: type, p_items: items });
    if (error) throw error;
    return data || [];
  },

  /**
   * What HR verifies on a Group Task (#1526): its brief and each member's work and rating. Answers whoever may
   * read the Group Task, or whom its Approval waits for now (plain HR cannot read Group Tasks themselves).
   */
  async groupTaskRatings(recordId) {
    const { data, error } = await supabase.rpc("approval_group_task_ratings", { p_record: recordId });
    if (error) throw error;
    return { description: data?.description ?? null, members: data?.members ?? [] };
  },

  /**
   * A time off request as its approver needs it (SIL, LWOP, Offset, Overtime, Undertime): the reason, each day's
   * date and times, the hours, the category, the files, and for SIL and Offset the balance before and after. Answers
   * whoever may read the request: the person who filed it, the routed head and the people who run Time off.
   */
  async timeOffDetail(typeKey, recordId) {
    const { data, error } = await supabase.rpc("approval_time_off_detail", { p_type: typeKey, p_record: recordId });
    if (error) throw error;
    return data;
  },
};
