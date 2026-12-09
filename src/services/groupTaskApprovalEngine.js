import { approvalService } from "./approvalService";

/**
 * Group Tasks in the approval engine (#1522, spec #1508): the bridge the Group Task service uses for the
 * Evaluator's rating and HR's verification or return once the type is Live. While it is Off or Silent none of
 * this runs and the old functions answer as before.
 *
 * The database writes the members' grades, the history lines and the notices, so the service skips its own.
 */
export const GROUP_TASK_TYPE = "group_task";

/** True once Group Tasks are Live. A read that fails counts as Off, so the old path stays. */
export const isGroupTaskEngineLive = async () => (await approvalService.mode(GROUP_TASK_TYPE)) === "live";

/**
 * Whether this person's answer at `step` goes through the engine: the type is Live, the Approval waits at
 * that step, and they may answer it. Anything else (a task with no Approval yet, a manager rating for the
 * Evaluator, rating again while HR waits) keeps the old function, which the engine follows.
 */
export async function engineTakes(groupTaskId, step) {
  try {
    if (!(await isGroupTaskEngineLive())) return false;
    const approval = await approvalService.forRecord(GROUP_TASK_TYPE, groupTaskId);
    const current = approval?.steps?.[(approval.current_step ?? 1) - 1];
    return approval?.state === "waiting" && !!approval.can_answer && current?.key === step;
  } catch {
    return false;
  }
}

const answer = (groupTaskId, step, a, reason, detail = {}) =>
  approvalService.answer({ type: GROUP_TASK_TYPE, recordId: groupTaskId, step, answer: a, reason, detail });

export const groupTaskApprovalEngine = {
  /** The Evaluator's one answer: every member's grade. `ratings` are `{ memberId, grade, gradeRemarks }`. */
  rate: (groupTaskId, ratings) =>
    answer(groupTaskId, "rate", "approved", null, {
      ratings: ratings.map((r) => ({ member_id: r.memberId, grade: r.grade, grade_remarks: r.gradeRemarks ?? null })),
    }),
  verify: (groupTaskId, remarks) => answer(groupTaskId, "verify", "approved", remarks || null),
  returnIt: (groupTaskId, remarks) => answer(groupTaskId, "verify", "returned", remarks),
};
