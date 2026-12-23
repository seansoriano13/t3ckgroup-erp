/** Where the people of the old "Super Admin" department are now (#1851). */
export const EXECUTIVE_DEPARTMENT = "EXECUTIVE";

/** The name a department goes by today: "Super Admin" is a level of access, not a department (#1851). */
export function currentDepartment(name) {
  return name?.trim().toUpperCase() === "SUPER ADMIN" ? EXECUTIVE_DEPARTMENT : name;
}

/** The departments a form offers: today's names, once each, always with Executive. */
export function assignableDepartments(names) {
  return [...new Set([...names.map(currentDepartment), EXECUTIVE_DEPARTMENT])]
    .filter((d) => typeof d === "string" && d.trim())
    .sort();
}

/**
 * The one place that decides whether two department (or sub-department)
 * strings refer to the same thing.
 *
 * Trims and case-folds — intentionally more permissive than a raw `===`,
 * since the same department typed with different casing or stray
 * whitespace should still match.
 */
export function sameDepartment(a, b) {
  if (!a || !b) return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}
