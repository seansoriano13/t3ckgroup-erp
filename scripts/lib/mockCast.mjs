// The mock employee cast (scripts/seed-mock-employees.mjs): one person per role
// shape the app tells apart, with the rights whose starting Access Groups they are in.
// On its own so tests can read it.
export const MOCK = {
  "super-admin": { name: "Mock Super Admin", department: "EXECUTIVE", role: "SYSTEM ADMINISTRATOR", rights: ["super_admin"] },
  "sales-head": { name: "Mock Sales Head", department: "SALES", role: "SALES DIRECTOR", is_head: true, rights: ["sales", "retail"] },
  "sales-subhead": { name: "Mock Sales Sub Head", department: "SALES", sub_department: "NGO", role: "NGO TEAM LEAD", is_head: true, rights: ["sales", "retail"] },
  "sales-exec": { name: "Mock Sales Executive", department: "SALES", sub_department: "NGO", role: "SALES EXECUTIVE", rights: ["sales", "retail"] },
  "sales-exec-2": { name: "Mock Sales Executive Two", department: "SALES", sub_department: "GOV", role: "SALES EXECUTIVE", rights: ["sales", "retail"] },
  "hr": { name: "Mock HR Officer", department: "ADMIN", sub_department: "HR", role: "HR OFFICER", rights: ["hr"] },
  "leave-manager": { name: "Mock Leave Manager", department: "ADMIN", sub_department: "HR", role: "HR ASSISTANT", rights: ["leave_management"] },
  "admin-head": { name: "Mock Admin Head", department: "ADMIN", sub_department: "ADMIN", role: "ADMIN MANAGER", is_head: true, rights: ["task_flow"] },
  "finance": { name: "Mock Finance Staff", department: "ADMIN", sub_department: "FINANCE", role: "ACCOUNTING STAFF", rights: ["task_flow", "finance"] },
  "ops-head": { name: "Mock Operations Head", department: "OPERATIONS", role: "OPERATIONS MANAGER", is_head: true, rights: ["task_flow"] },
  "purchaser": { name: "Mock Purchaser", department: "OPERATIONS", sub_department: "PURCHASING", role: "PURCHASER", rights: ["purchasing", "task_flow"] },
  "logistics": { name: "Mock Logistics Staff", department: "OPERATIONS", sub_department: "LOGISTICS", role: "LOGISTICS ASSISTANT", rights: ["task_flow"] },
  "technical": { name: "Mock Technical Staff", department: "OPERATIONS", sub_department: "TECHNICAL", role: "TECHNICIAN", rights: ["task_flow"] },
  "flow-editor": { name: "Mock Flow Editor", department: "OPERATIONS", sub_department: "IT", role: "IT STAFF", rights: ["flow_editor"] },
  "plain": { name: "Mock Plain Employee", department: "OPERATIONS", sub_department: "WAREHOUSE", role: "WAREHOUSE STAFF" },
  // Purchasing stories (docs/stories/purchasing): a second purchaser who is not on
  // the request, and an approver for the lists nobody else sits on.
  "purchaser-2": { name: "Mock Purchaser Two", department: "OPERATIONS", sub_department: "PURCHASING", role: "PURCHASER", rights: ["purchasing", "task_flow"] },
  "approver": { name: "Mock Approver", department: "ADMIN", sub_department: "ADMIN", role: "GENERAL MANAGER", is_head: true, rights: ["task_flow"] },
}
