/**
 * What the access engine (ADR 0064) says about OTHER people: rows of
 * `employees` a screen or service has read. For the signed-in person ask
 * `getPermissionContext` (utils/permissions.js) instead.
 *
 * A row answers only when it was read with ACCESS_COLUMN: the rights the
 * person holds in full, as `{ hr: "full" }`. `select("*")` does not bring it.
 */

/** Select list: what a person holds in full, on their row or embedded. */
export const ACCESS_COLUMN = "accessRights:full_access";
/** Select list: what a name's Head, HR and Super Admin badges are drawn from. */
export const STAFF_BADGE_COLUMNS = `is_head, ${ACCESS_COLUMN}`;

const holdsRight = (right) => (person) => person?.accessRights?.[right] === "full";

export const isSuperAdminRow = holdsRight("super_admin");
export const isHrRow = holdsRight("hr");
export const canManageLeavesRow = holdsRight("leave_management");
export const isPurchaserRow = holdsRight("purchasing");

/** Reads every IPAS by their access (`ipas_can_read`), whatever sign-off lists they are on. */
export const readsIpasByAccess = (person) =>
  ["purchasing", "finance", "logistics", "super_admin"].some((right) => holdsRight(right)(person));
/** A department head or a Super Admin. */
export const isHeadOrSuperAdminRow = (person) => !!person?.is_head || isSuperAdminRow(person);
