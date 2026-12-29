import { TRANSMITTAL_STAFF_LIST } from "../constants/transmittals";

/**
 * Who reads the Repair list (#2011): Purchasing and Finance access, Logistics, Super Admins and the
 * Transmittal Warehouse and Technical lists. The database (`repair_can_read`) is the gate.
 */
export function canReadRepairs(ctx) {
  return !!(ctx?.canViewFinance || ctx?.canViewPurchasing) || canWriteRepairs(ctx);
}

/** Who changes it: the readers without Finance and View only (`repair_can_write`). */
export function canWriteRepairs(ctx) {
  return !!(ctx?.isSuperAdmin || ctx?.hasPurchasingFlow || ctx?.hasLogisticsFlow || ctx?.isTransmittalWarehouse || ctx?.isTransmittalTechnical);
}

/** The Transmittal staff list keys the person is on, for `standingLabel` (#588). */
export function transmittalListsOf(ctx) {
  return [
    ctx.isTransmittalWarehouse && TRANSMITTAL_STAFF_LIST.WAREHOUSE,
    ctx.isTransmittalTechnical && TRANSMITTAL_STAFF_LIST.TECHNICAL,
    ctx.isTransmittalCheckBy && TRANSMITTAL_STAFF_LIST.CHECK_BY,
  ].filter(Boolean);
}

/** On the Request approver list (#1495): either spelling of the flag, the one place it is read. */
export const userIsRequestApprover = (user) => !!(user?.is_request_approver ?? user?.isRequestApprover);

/**
 * Whether `user` holds `right` at `level` ("view" is also met by Full access).
 *
 * `user.accessRights` is the access engine's answer (ADR 0064): `my_access()`
 * for the signed-in person, `full_access` on anybody else's row, so View only
 * is known for the signed-in person alone. Without it nothing is held.
 */
function holds(user, right, level = "full") {
  const held = user?.accessRights?.[right];
  return held === "full" || (level === "view" && held === "view");
}

/**
 * The one place that answers what the current person may do.
 *
 * The plain answers (hasPurchasingFlow, isHr, ...) mean Full access; the
 * canView* ones are also true for View only.
 *
 * Access comes from `user.accessRights` alone. The other facts about a person
 * (`isHead`, the sign-off lists) may be spelled as the service layer or as the
 * database spells them (`is_head`); this reconciles the two once.
 */
export function getPermissionContext(user) {
  const isSuperAdmin = holds(user, "super_admin");
  const isHead = !!(user?.is_head || user?.isHead);
  const isHr = holds(user, "hr");
  const canManageLeaves = holds(user, "leave_management");
  const hasSalesFlow = holds(user, "sales");
  const hasTaskFlow = holds(user, "task_flow");
  const hasPurchasingFlow = holds(user, "purchasing");
  const hasFinanceFlow = holds(user, "finance");
  const hasLogisticsFlow = holds(user, "logistics");
  const canViewSales = holds(user, "sales", "view");
  const canViewPurchasing = holds(user, "purchasing", "view");
  const canViewFinance = holds(user, "finance", "view");
  // Release Conditions (#1614): the Commission Management list and Operations Position Holders; derived by employeeService.
  const isCommissionManagement = !!(user?.is_commission_management ?? user?.isCommissionManagement);
  // A Commission Final Approver (#1901): the full view, as the database gives them; no other commission right.
  const isCommissionFinalApprover = !!(user?.is_commission_final_approver ?? user?.isCommissionFinalApprover);
  const isOperationsHolder = !!(user?.is_operations_holder ?? user?.isOperationsHolder);
  // Has the Commission Dashboard's Releases tab; the database decides what it lists.
  const canSeeCommissionReleases = isSuperAdmin || isHr || hasFinanceFlow || isCommissionManagement || isCommissionFinalApprover || isOperationsHolder;
  // Sees everyone's commission (the full view, ADR 0065): the Computation tab.
  const canComputeCommission = isSuperAdmin || hasFinanceFlow || isCommissionManagement || isCommissionFinalApprover;
  // On a sign-off list (ipas_signer_lists); derived by employeeService.
  const isIpasSigner = !!(user?.is_ipas_signer ?? user?.isIpasSigner);
  // On the Payers list (#1223): the For payment count; no other right.
  const isIpasPayer = !!(user?.is_ipas_payer ?? user?.isIpasPayer);
  // On the section 1 or 3 approval list (the Approval Center's IPAS queue).
  const isIpasApprover = !!(user?.is_ipas_approver ?? user?.isIpasApprover);
  // On a Transmittal staff list (#252): reads Transmittals and the nav entry.
  const isTransmittalStaff = !!(user?.is_transmittal_staff ?? user?.isTransmittalStaff);
  // On the Transmittal Warehouse list (#255): the Warehouse list.
  const isTransmittalWarehouse = !!(user?.is_transmittal_warehouse ?? user?.isTransmittalWarehouse);
  // On the Transmittal Check by list (#254): the Approval Center's Check by queue.
  const isTransmittalCheckBy = !!(user?.is_transmittal_check_by ?? user?.isTransmittalCheckBy);
  // On the Request approver list (#1495): the Approval Center's Purchase Requests tab.
  const isRequestApprover = userIsRequestApprover(user);
  // On the Transmittal Technical list (#588): owes the Technical checking stage.
  const isTransmittalTechnical = !!(user?.is_transmittal_technical ?? user?.isTransmittalTechnical);
  // On the Costing Matrix's Final Acquire list (#320); with Super Admin, decides Bid Decisions.
  const isFinalAcquire = !!(user?.is_final_acquire ?? user?.isFinalAcquire);
  // Sees the money side of at least one Costing Matrix (Purchasing, or on a Deal Team); derived by employeeService.
  const isCostingOpen = !!(user?.is_costing_open ?? user?.isCostingOpen);
  // Named the Technical in-charge of at least one S0 Evaluation (#908); derived by employeeService.
  const isTechnicalIncharge = !!(user?.is_technical_incharge ?? user?.isTechnicalIncharge);
  // Named the Compliance Officer of at least one S0 Evaluation (#1582); derived by employeeService.
  const isComplianceOfficer = !!(user?.is_compliance_officer ?? user?.isComplianceOfficer);
  // On the Evaluation list: approves an S0 Evaluation from the Technical page; derived by employeeService.
  const isOnEvaluationList = !!(user?.is_on_evaluation_list ?? user?.isOnEvaluationList);
  // The Technical page: the in-charge gives the verdict there, the Evaluation list approves it. Super Admins read it all.
  const canOpenTechnical = isSuperAdmin || isTechnicalIncharge || isComplianceOfficer || isOnEvaluationList;
  // Takes Go, Revise or No-go (spec #1031): only the decider list or a Super Admin. Reading the Closed Book is wider.
  const canDecideBid = isSuperAdmin || isFinalAcquire;
  const isBidDecider = canDecideBid || isCostingOpen;
  // Named on, or started, a standalone S0 Evaluation (#966); derived by employeeService. Reaches the S0 Evaluation page for those.
  const isStandaloneReader = !!(user?.is_standalone_reader ?? user?.isStandaloneReader);
  const canOpenCostingPage = isBidDecider || isStandaloneReader;
  // Ticks areas clean on the Facilities page (#1854): members of the Facilities Access Group only. A Super Admin is not one unless added.
  const isFacilities = holds(user, "facilities");
  const hasRetailAccess = holds(user, "retail");
  const hasBugReportAccess = holds(user, "bug_reports");
  const canEditSalesFlows = holds(user, "flow_editor");
  const isRoleSimulator = !!(user?.is_role_simulator || user?.isRoleSimulator);
  const subDepartment = user?.subDepartment || user?.sub_department || null;
  const canManage = isHead || isSuperAdmin;
  const hiddenNavKeys = user?.hidden_nav_keys || user?.hiddenNavKeys || [];

  return {
    user,
    isSuperAdmin,
    isHead,
    isHr,
    canManageLeaves,
    canEditSalesFlows,
    hasSalesFlow,
    hasTaskFlow,
    hasPurchasingFlow,
    hasFinanceFlow,
    hasLogisticsFlow,
    isCommissionManagement,
    isCommissionFinalApprover,
    isOperationsHolder,
    canSeeCommissionReleases,
    canComputeCommission,
    canViewSales,
    canViewPurchasing,
    canViewFinance,
    isIpasSigner,
    isIpasPayer,
    isIpasApprover,
    isTransmittalStaff,
    isTransmittalWarehouse,
    isTransmittalCheckBy,
    isTransmittalTechnical,
    isRequestApprover,
    isFinalAcquire,
    isCostingOpen,
    isBidDecider,
    canDecideBid,
    isStandaloneReader,
    canOpenCostingPage,
    isTechnicalIncharge,
    isComplianceOfficer,
    isOnEvaluationList,
    canOpenTechnical,
    isFacilities,
    hasRetailAccess,
    hasBugReportAccess,
    isRoleSimulator,
    subDepartment,
    canManage,
    hiddenNavKeys,
  };
}

/**
 * Whether one navigation entry (a nav link or a quick action) should be
 * shown to the person `ctx` describes.
 *
 * Subtractive only: `entry.isPermitted(ctx) AND NOT hidden`. The override
 * can never reveal an entry the capability flags deny — an entry a person's
 * flags don't permit stays invisible no matter what the override says,
 * because the override is a hide-list, not an allow-list, and there is no
 * code path that lets it add anything back. An entry with no `key` (or a
 * `hiddenNavKeys` entry that names no current key) is never hidden by this.
 */
export function isNavEntryVisible(ctx, entry) {
  if (!entry.isPermitted(ctx)) return false;
  if (!entry.key) return true;
  return !ctx.hiddenNavKeys?.includes(entry.key);
}

/**
 * Whether the person `ctx` describes may read every IPAS (the database's
 * `ipas_can_read`): Purchasing, Finance or Logistics access, a Super Admin, or
 * anyone on a sign-off list (`isIpasSigner` is the list members with no other
 * access, `isIpasApprover` any list member). The SOR's IPAS summary opens the
 * full IPAS only for these; everyone else it only informs. View only on
 * Purchasing or Finance reads too (#1849). A screen's convenience: the
 * database refuses a non-reader whatever this says.
 */
export function canReadIpas(ctx) {
  return canActOnIpas(ctx) || !!(ctx?.canViewPurchasing || ctx?.canViewFinance);
}

/**
 * Whether the person may also write on an IPAS or a Transmittal they read, as
 * in its chat (the database's `ipas_can_post`): the same reasons as reading,
 * with Purchasing and Finance at Full.
 */
export function canActOnIpas(ctx) {
  return !!(ctx?.isSuperAdmin || ctx?.hasPurchasingFlow || ctx?.hasFinanceFlow || ctx?.hasLogisticsFlow || ctx?.isIpasSigner || ctx?.isIpasApprover);
}

/** Reads IPAS and Transmittals through View only and nothing else (#1849): they follow the work, they do none of it. */
export function isViewOnlyIpas(ctx) {
  return canReadIpas(ctx) && !canActOnIpas(ctx);
}

/**
 * Whether the person `ctx` describes gets the SORS register's own views (List,
 * Board, Overview, Deleted): Super Admins, HR, Sales (View only is enough) and
 * Purchasing access. Everyone else still opens SORS, but sees only My work, the
 * SORs they were called into. A screen's convenience: `sor_read` decides which
 * rows anyone actually gets.
 */
export function canReadSorRegister(ctx) {
  return !!(ctx?.isSuperAdmin || ctx?.isHr || ctx?.canViewSales || ctx?.hasPurchasingFlow);
}

/**
 * Whether the SORS page offers Register SOR: Full access to Sales or
 * Purchasing, HR or a Super Admin. Mirrors `public.can_register_sor()`, which
 * is what actually enforces it (#1850).
 */
export function canRegisterSor(ctx) {
  return !!(ctx?.isSuperAdmin || ctx?.isHr || ctx?.hasSalesFlow || ctx?.hasPurchasingFlow);
}

/**
 * Who may create, edit and manage Group Tasks (#656): department heads, HR
 * and Super Admins. Everyone else only sees the tasks they belong to, chats,
 * ticks their checklist and works on their own part. Mirrors the SQL function
 * `public.can_manage_group_tasks()`, which is what actually enforces it.
 */
export function canManageGroupTasks(ctx) {
  return !!(ctx?.isSuperAdmin || ctx?.isHead || ctx?.isHr);
}
