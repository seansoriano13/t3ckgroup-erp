/**
 * Each right and the old switch on `employees` it fills (ADR 0064), until #1853: the column, and
 * the camelCase field the app's services read it into. Plain data with no imports, because the
 * lint rule local/no-access-switches loads it from eslint.config.js.
 */
export const ACCESS_SWITCHES = {
  sales: { column: 'has_sales_flow', field: 'hasSalesFlow' },
  retail: { column: 'has_retail_access', field: 'hasRetailAccess' },
  bug_reports: { column: 'has_bug_report_access', field: 'hasBugReportAccess' },
  purchasing: { column: 'has_purchasing_flow', field: 'hasPurchasingFlow' },
  finance: { column: 'has_finance_flow', field: 'hasFinanceFlow' },
  logistics: { column: 'has_logistics_flow', field: 'hasLogisticsFlow' },
  task_flow: { column: 'has_task_flow', field: 'hasTaskFlow' },
  leave_management: { column: 'can_manage_leaves', field: 'canManageLeaves' },
  flow_editor: { column: 'can_edit_sales_flows', field: 'canEditSalesFlows' },
  hr: { column: 'is_hr', field: 'isHr' },
  super_admin: { column: 'is_super_admin', field: 'isSuperAdmin' },
}
