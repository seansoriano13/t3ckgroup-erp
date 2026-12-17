import { approvalService } from "./approvalService";

/**
 * Group Tasks in the approval engine (#1522, #1529, spec #1508): the bridge the Group Task service uses for the
 * Evaluator's rating and HR's verification or return. The engine is the only way to answer.
 *
 * The database writes the members' grades, the history lines and the notices, so the service skips its own.
 */
export const GROUP_TASK_TYPE = "group_task";

/**
 * Whether a rating is the Evaluator's answer, which goes through the engine (whoever may manage Group Tasks may
 * give it, as before). The one exception is changing the grades while HR waits: the answer stays a yes and only its
 * grades change, so the Group Task's own function saves them. A read that fails counts as an answer, so the engine
 * gives the refusal if there is one.
 */
export async function ratingIsAnAnswer(groupTaskId) {
  try {
    const approval = await approvalService.forRecord(GROUP_TASK_TYPE, groupTaskId);
    const current = approval?.steps?.[(approval.current_step ?? 1) - 1];
    return !(approval?.state === "waiting" && current?.key === "verify");
  } catch {
    return true;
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
