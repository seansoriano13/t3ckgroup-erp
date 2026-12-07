import { supabase } from "../lib/supabase";

/**
 * Settings > Approvers (#1512, spec #1508): the Approval types with their steps, and the two Super Admin
 * setters. Anyone signed in reads the types and steps; the database refuses every write that does not come
 * from a Super Admin, and refuses a locked step for everyone.
 */
export const approvalSettingsService = {
  /** `[{ key, module, label, mode, noBlocks, blocksEditable, steps: [{ key, position, word, whoKind, whoRef, answers, peopleNeeded, enabled, locked }] }]` */
  async getTypes() {
    const [types, steps] = await Promise.all([
      supabase.from("approval_types").select("key, module, label, mode, no_blocks, blocks_editable").order("label"),
      supabase.from("approval_steps").select("type_key, key, position, word, who_kind, who_ref, answers, people_needed, enabled, locked").order("position"),
    ]);
    if (types.error) throw types.error;
    if (steps.error) throw steps.error;
    return (types.data ?? []).map((t) => ({
      key: t.key,
      module: t.module,
      label: t.label,
      mode: t.mode,
      noBlocks: t.no_blocks,
      blocksEditable: t.blocks_editable,
      steps: (steps.data ?? [])
        .filter((s) => s.type_key === t.key)
        .map((s) => ({
          key: s.key,
          position: s.position,
          word: s.word,
          whoKind: s.who_kind,
          whoRef: s.who_ref,
          answers: s.answers,
          peopleNeeded: s.people_needed,
          enabled: s.enabled,
          locked: s.locked,
        })),
    }));
  },

  /** On or off, one person or two. New Approvals only. */
  async setStep(typeKey, stepKey, { enabled, peopleNeeded }) {
    const { error } = await supabase.rpc("approval_set_step", {
      p_type: typeKey,
      p_step: stepKey,
      p_enabled: enabled,
      p_people_needed: peopleNeeded,
    });
    if (error) throw error;
  },

  /** Block or warn, where the type allows it. */
  async setBlocks(typeKey, noBlocks) {
    const { error } = await supabase.rpc("approval_set_blocks", { p_type: typeKey, p_no_blocks: noBlocks });
    if (error) throw error;
  },
};
