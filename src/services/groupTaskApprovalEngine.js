import { approvalService } from "./approvalService";

/**
 * Group Tasks in the approval engine (#1522, #1529): the bridge the Group Task service uses for the Evaluator's
 * rating and HR's verification or return. The database writes the members' grades, the history lines and the
 * notices.
 */
export const GROUP_TASK_TYPE = "group_task";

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
