/**
 * The one place that compares departments to decide what someone may do: whose
 * work a department head sees and acts on, and who heads whom. Filters and
 * lists may still compare departments themselves.
 *
 * Each rule keeps the matching its caller always had; some are exact and some
 * ignore case and spaces.
 */
import { sameDepartment } from "./compareDepartment";

/** A head's sub_department set to this sentinel covers every sub-department. */
export const ORG_WIDE_SUB_DEPARTMENT = "ALL";

/** Work of the head's department: the department as a whole, exactly. */
export const inHeadsDepartment = (headDepartment, department) => department === headDepartment;

/** Work of the head's team: their sub-department when they have one, else their department. */
export function inHeadsTeam(head, work) {
  return head.subDepartment
    ? work.subDepartment === head.subDepartment
    : inHeadsDepartment(head.department, work.department);
}

/** Marketing work waiting for approval is not a head's to grade. */
export const isMarketingWork = ({ department, subDepartment }) =>
  subDepartment === "MARKETING" || department === "MARKETING";

/** A head with no sub-department covers the whole department. */
export const isDepartmentWideHead = (subDepartment) => !subDepartment || subDepartment.trim() === "";

/** Whether `head` (a row) is the sub-department or department head of `employee` (a row). */
export function headCovers(head, employee) {
  const empSubDept = employee.sub_department;
  const empDept = employee.department;
  if (empSubDept && head.sub_department && head.sub_department.toUpperCase() !== ORG_WIDE_SUB_DEPARTMENT) {
    return sameDepartment(head.sub_department, empSubDept);
  }
  if (empDept) return sameDepartment(head.department, empDept);
  return false;
}

/** Whether `head` (a row) heads every sub-department. */
export const headsEverySubDepartment = (head) =>
  head.sub_department?.trim().toUpperCase() === ORG_WIDE_SUB_DEPARTMENT;

export const subDepartmentHeadsOf = (heads, subDepartment) =>
  heads.filter((h) => sameDepartment(h.sub_department, subDepartment));
export const departmentOnlyHeadsOf = (heads, department) =>
  heads.filter((h) => sameDepartment(h.department, department) && !h.sub_department);

/**
 * Accounting and finance departments see all commission financials. Department
 * granting access is against spec #1830, but #1839 keeps it: nobody's access
 * changes.
 */
export function isAccountsDepartment(department) {
  const name = department?.toLowerCase() ?? "";
  return name.includes("accounting") || name.includes("finance");
}
