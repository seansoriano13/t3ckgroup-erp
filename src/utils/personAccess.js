/**
 * What the old access switches say about OTHER people: rows of `employees` a
 * screen or service has read. For the signed-in person ask
 * `getPermissionContext` (utils/permissions.js) instead.
 *
 * With the permission helper, this is the only place the app names a switch
 * column (lint rule local/no-access-switches). The database keeps them filled
 * from the Access Groups (ADR 0064) until #1853 retires them.
 */

export const isSuperAdminRow = (person) => !!(person?.is_super_admin || person?.isSuperAdmin);
export const isHrRow = (person) => !!(person?.is_hr || person?.isHr);
export const canManageLeavesRow = (person) => !!(person?.can_manage_leaves || person?.canManageLeaves);
export const isPurchaserRow = (person) => !!(person?.has_purchasing_flow || person?.hasPurchasingFlow);

/** Select list: whether the person is a Super Admin. */
export const SUPER_ADMIN_COLUMN = "is_super_admin";
/** Select list: what a name's Head, HR and Super Admin badges are drawn from. */
export const STAFF_BADGE_COLUMNS = "is_head, is_hr, is_super_admin";

/** `.or()` filter: everyone who may read IPAS records by their access. */
export const IPAS_ACCESS_FILTER =
  "has_purchasing_flow.eq.true,has_finance_flow.eq.true,has_logistics_flow.eq.true,is_super_admin.eq.true";
/** `.or()` filter: department heads and Super Admins. */
export const HEADS_AND_SUPER_ADMINS_FILTER = "is_head.eq.true,is_super_admin.eq.true";
/** `.or()` filter: everyone but the Super Admins, plus the person themselves. */
export const nonSuperAdminsAndSelfFilter = (selfId) =>
  `is_super_admin.eq.false,is_super_admin.is.null,id.eq.${selfId}`;
