// The mock employee cast (scripts/seed-mock-employees.mjs): one person per role
// shape the app tells apart. On its own so tests can read it.
export const MOCK = {
  "super-admin": { name: "Mock Super Admin", department: "EXECUTIVE", role: "SYSTEM ADMINISTRATOR", is_super_admin: true },
  "sales-head": { name: "Mock Sales Head", department: "SALES", role: "SALES DIRECTOR", is_head: true, has_sales_flow: true, has_retail_access: true },
  "sales-subhead": { name: "Mock Sales Sub Head", department: "SALES", sub_department: "NGO", role: "NGO TEAM LEAD", is_head: true, has_sales_flow: true, has_retail_access: true },
  "sales-exec": { name: "Mock Sales Executive", department: "SALES", sub_department: "NGO", role: "SALES EXECUTIVE", has_sales_flow: true, has_retail_access: true },
  "sales-exec-2": { name: "Mock Sales Executive Two", department: "SALES", sub_department: "GOV", role: "SALES EXECUTIVE", has_sales_flow: true, has_retail_access: true },
  "hr": { name: "Mock HR Officer", department: "ADMIN", sub_department: "HR", role: "HR OFFICER", is_hr: true },
  "leave-manager": { name: "Mock Leave Manager", department: "ADMIN", sub_department: "HR", role: "HR ASSISTANT", can_manage_leaves: true },
  "admin-head": { name: "Mock Admin Head", department: "ADMIN", sub_department: "ADMIN", role: "ADMIN MANAGER", is_head: true, has_task_flow: true },
  "finance": { name: "Mock Finance Staff", department: "ADMIN", sub_department: "FINANCE", role: "ACCOUNTING STAFF", has_task_flow: true, has_finance_flow: true },
  "ops-head": { name: "Mock Operations Head", department: "OPERATIONS", role: "OPERATIONS MANAGER", is_head: true, has_task_flow: true },
  "purchaser": { name: "Mock Purchaser", department: "OPERATIONS", sub_department: "PURCHASING", role: "PURCHASER", has_purchasing_flow: true, has_task_flow: true },
  "logistics": { name: "Mock Logistics Staff", department: "OPERATIONS", sub_department: "LOGISTICS", role: "LOGISTICS ASSISTANT", has_task_flow: true },
  "technical": { name: "Mock Technical Staff", department: "OPERATIONS", sub_department: "TECHNICAL", role: "TECHNICIAN", has_task_flow: true },
  "flow-editor": { name: "Mock Flow Editor", department: "OPERATIONS", sub_department: "IT", role: "IT STAFF", can_edit_sales_flows: true },
  "plain": { name: "Mock Plain Employee", department: "OPERATIONS", sub_department: "WAREHOUSE", role: "WAREHOUSE STAFF" },
  // Purchasing stories (docs/stories/purchasing): a second purchaser who is not on
  // the request, and an approver for the lists nobody else sits on.
  "purchaser-2": { name: "Mock Purchaser Two", department: "OPERATIONS", sub_department: "PURCHASING", role: "PURCHASER", has_purchasing_flow: true, has_task_flow: true },
  "approver": { name: "Mock Approver", department: "ADMIN", sub_department: "ADMIN", role: "GENERAL MANAGER", is_head: true, has_task_flow: true },
}
