import { TRANSMITTAL_STAFF_LIST } from "../constants/transmittals";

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
 * The one place that answers what the current person may do.
 *
 * The service layer camelCases every capability flag (`isSuperAdmin`), a
 * cached or hand-built profile may still carry the raw DB spelling
 * (`is_super_admin`). Every call site used to test both; this reconciles
 * them once so nothing downstream has to know two spellings exist.
 */
export function getPermissionContext(user) {
  const isSuperAdmin = !!(user?.is_super_admin || user?.isSuperAdmin);
  const isHead = !!(user?.is_head || user?.isHead);
  const isHr = !!(user?.is_hr || user?.isHr);
  const canManageLeaves = !!(user?.can_manage_leaves || user?.canManageLeaves);
  const hasSalesFlow = !!(user?.has_sales_flow ?? user?.hasSalesFlow);
  const hasTaskFlow = !!(user?.has_task_flow ?? user?.hasTaskFlow);
  const hasPurchasingFlow = !!(user?.has_purchasing_flow ?? user?.hasPurchasingFlow);
  const hasFinanceFlow = !!(user?.has_finance_flow ?? user?.hasFinanceFlow);
  const hasLogisticsFlow = !!(user?.has_logistics_flow ?? user?.hasLogisticsFlow);
  // Release Conditions (#1614): the Commission Management list and Operations Position Holders; derived by employeeService.
  const isCommissionManagement = !!(user?.is_commission_management ?? user?.isCommissionManagement);
  const isOperationsHolder = !!(user?.is_operations_holder ?? user?.isOperationsHolder);
  // Has the Commission Dashboard's Releases tab; the database decides what it lists.
  const canSeeCommissionReleases = isSuperAdmin || isHr || hasFinanceFlow || isCommissionManagement || isOperationsHolder;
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
  const hasRetailAccess = !!(user?.has_retail_access ?? user?.hasRetailAccess);
  const hasBugReportAccess = !!(user?.has_bug_report_access ?? user?.hasBugReportAccess);
  const canEditSalesFlows = !!(user?.can_edit_sales_flows || user?.canEditSalesFlows);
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
    isOperationsHolder,
    canSeeCommissionReleases,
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
 * full IPAS only for these; everyone else it only informs. A screen's
 * convenience: the database refuses a non-reader whatever this says.
 */
export function canReadIpas(ctx) {
  return !!(ctx?.isSuperAdmin || ctx?.hasPurchasingFlow || ctx?.hasFinanceFlow || ctx?.hasLogisticsFlow || ctx?.isIpasSigner || ctx?.isIpasApprover);
}

/**
 * Whether the person `ctx` describes gets the SORS register's own views (List,
 * Board, Overview, Deleted) and Register SOR: Super Admins, HR, Sales access
 * and Purchasing access. Everyone else still opens SORS, but sees only My
 * work, the SORs they were called into. A screen's convenience: `sor_read`
 * decides which rows anyone actually gets.
 */
export function canReadSorRegister(ctx) {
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
