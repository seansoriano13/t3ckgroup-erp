import { headCovers, headsEverySubDepartment } from "./departmentReach";
import { isSuperAdminRow } from "./personAccess";

export { ORG_WIDE_SUB_DEPARTMENT } from "./departmentReach";

/**
 * Resolves which of `heads` an `employee` reports to.
 *
 * A head is checked as a sub-department head first — if the head has a real
 * (non-org-wide) sub-department, only an employee whose own sub-department
 * matches counts. Otherwise the head is checked as a department head.
 * Returns every match, in `heads` order;
 * callers decide what to do with more than one.
 */
export function resolveDepartmentHeads(employee, heads) {
  if (!employee || !Array.isArray(heads)) return [];

  return heads.filter((head) => headCovers(head, employee));
}

/**
 * Resolves the heads who cover every department — a fallback for an
 * employee that no specific head matched: the Super Admins, and heads of
 * every sub-department. A department's name decides nothing (#1851).
 */
export function resolveOrgWideHeads(heads) {
  if (!Array.isArray(heads)) return [];

  return heads.filter((head) => isSuperAdminRow(head) || headsEverySubDepartment(head));
}
