import { isStaging, isLocal } from "@/lib/appEnv";

const APP = "T3CKGROUP ERP";

// Longest prefix wins. Keep in step with src/pages.
const TITLES = [
  ["/accreditation", "Supplier Accreditation"],
  ["/approvals/bid-decisions", "Bid Decisions"],
  ["/approvals/ipas", "IPAS Sign-offs"],
  ["/approvals/leaves", "Time Off & Overtime"],
  ["/approvals/meetings", "Activities"],
  ["/approvals/all", "All Approvals"],
  ["/approvals/purchase-requests", "Purchase Requests"],
  ["/approvals/tasks", "Task Approvals"],
  ["/approvals/transmittals", "Transmittal Check by"],
  ["/approvals", "Approvals"],
  ["/bug-reports", "Bug Reports"],
  ["/calendar", "Calendar"],
  ["/check-papers", "Check your papers"],
  ["/clients", "Client"],
  ["/costing-matrix", "S0 Evaluation"],
  ["/technical", "Technical"],
  ["/files", "Files"],
  ["/finance/opex", "OPEX"],
  ["/finance/retention", "Retention money"],
  ["/flow-versions", "Flow Snapshot"],
  ["/help", "Help"],
  ["/memos", "Memos"],
  ["/group-tasks/templates", "Task Templates"],
  ["/group-tasks", "Group Tasks"],
  ["/deliveries", "Check before leaving"],
  ["/facilities", "Facilities"],
  ["/hr/management", "HR Management"],
  ["/hr/offsets", "Time Off & Overtime"],
  ["/hr", "HR"],
  ["/login", "Sign in"],
  ["/offsets", "My Requests"],
  ["/profile", "Profile"],
  ["/purchasing/accreditations", "Accreditations"],
  ["/purchasing/account-checks", "Account checks"],
  ["/purchasing/ipas", "IPAS"],
  ["/purchasing/packing-lists", "Packing Lists"],
  ["/purchasing/suppliers", "Supplier"],
  ["/purchasing/transmittals", "Transmittals"],
  ["/purchasing", "Purchasing"],
  ["/release-notes", "Release Notes"],
  ["/repairs", "Repairs"],
  ["/reset-password", "Reset Password"],
  ["/retail", "Retail"],
  ["/settings", "Settings"],
  ["/sors/commission/mine", "My commission"],
  ["/sors/commission", "Commission"],
  ["/sors", "SORs"],
  ["/super-admin/activity-log", "Activity Log"],
  ["/super-admin/commission", "Commission"],
  ["/super-admin/flow-canvas", "Flow Canvas"],
  ["/tasks", "My Tasks"],
  ["/verify", "Verify"],
];

/** The page's own title, e.g. "HR Management". The phone top bar shows this. */
export function routeLabel(pathname, { bugReportReader = true } = {}) {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/") return "Dashboard";
  // People who only see their own reports get "My Bug Reports", like the page title.
  if (!bugReportReader && (path === "/bug-reports" || path.startsWith("/bug-reports/"))) return "My Bug Reports";
  const hit = TITLES.find(([p]) => path === p || path.startsWith(`${p}/`));
  return hit ? hit[1] : "Page not found";
}

export function routeTitle(pathname) {
  const label = routeLabel(pathname);
  const base = label ? `${label} · ${APP}` : APP;
  if (isStaging) return `[STAGING] ${base}`;
  if (isLocal) return `[LOCAL] ${base}`;
  return base;
}
