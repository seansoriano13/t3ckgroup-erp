import {
  LayoutList,
  CalendarDays,
  ListCheck,
  ListTodo,
  Clock,
  UsersRound,
  LayoutTemplate,
  Target,
  ShieldCheck,
  Users,
  ClipboardList,
  SquarePen,
  Percent,
  Workflow,
  ShoppingCart,
  ShoppingBag,
  Sparkles,
  Bug,
  ReceiptText,
  PackageCheck,
  Gavel,
  Scale,
  LayoutDashboard,
  Calculator,
  ClipboardCheck,
  BadgeCheck,
  Banknote,
  Inbox,
  Megaphone,
  FolderOpen,
  SprayCan,
  PiggyBank,
  Wrench,
} from "lucide-react";
import { canManageGroupTasks, canReadRepairs, getPermissionContext, isNavEntryVisible } from "@/utils/permissions";
import { fileableActivityTypes, newActivityLabel } from "@/utils/activityFiling";

/** The Beta tag's hover on a screen that has nothing to do with purchasing (the same words as BetaTag's). */
const BETA_HOVER_PLAIN = "Still being built.";

export const NAV_MODULES = {
  workspace: {
    key: "workspace",
    label: "Workspace",
    defaultExpanded: true,
    links: [
      {
        key: "workspace.dashboard",
        label: "Dashboard",
        link: "/",
        icon: LayoutList,
        isPermitted: () => true,
        exactMatch: true,
      },
      {
        key: "workspace.myTasks",
        label: "My Tasks",
        link: "/tasks",
        icon: ListCheck,
        isPermitted: (ctx) => ctx.isSuperAdmin || ctx.hasTaskFlow,
      },
      {
        key: "workspace.myLeaves",
        label: "My Requests",
        link: "/offsets",
        icon: Clock,
        isPermitted: () => true,
      },
      // The company-wide Calendar, for everyone (ADR 0037). The server decides
      // what each viewer may see on it.
      {
        key: "workspace.calendar",
        label: "Calendar",
        link: "/calendar",
        icon: CalendarDays,
        isPermitted: () => true,
      },
      // Files people attached in modules, for everyone (spec #1399): the database lists only files from records
      // the person can open.
      {
        key: "workspace.files",
        label: "Files",
        link: "/files",
        icon: FolderOpen,
        isPermitted: () => true,
      },
      // Memos from HR, for everyone (spec #1580): the Memos meant for you, and the ones to sign.
      {
        key: "workspace.memos",
        label: "Memos",
        link: "/memos",
        icon: Megaphone,
        // Memos still to sign (#1585): stays until the person signs.
        badgeKey: "memos",
        isPermitted: () => true,
      },
      // What changed in the ERP, for everyone (ADR 0030). The What's new
      // popup points here once; this entry is how people find it again.
      {
        key: "workspace.releaseNotes",
        dot: "releaseNotes",
        label: "Release Notes",
        link: "/release-notes",
        icon: Sparkles,
        isPermitted: () => true,
      },
    ],
  },
  operations: {
    key: "operations",
    label: "Operations",
    defaultExpanded: true,
    links: [
      {
        key: "operations.groupTasks",
        label: "Group Tasks",
        link: "/group-tasks",
        icon: UsersRound,
        isPermitted: (ctx) => ctx.isSuperAdmin || ctx.hasTaskFlow,
        exactMatch: true,
      },
      {
        key: "operations.taskTemplates",
        label: "Task Templates",
        link: "/group-tasks/templates",
        icon: LayoutTemplate,
        isPermitted: (ctx) => ctx.isSuperAdmin || (ctx.canManage && ctx.hasTaskFlow),
      },
      // Facilities (spec #782): every employee sees which areas are clean; the Facilities right ticks them.
      {
        key: "operations.facilities",
        beta: true,
        betaHover: BETA_HOVER_PLAIN,
        label: "Facilities",
        link: "/facilities",
        icon: SprayCan,
        isPermitted: () => true,
      },
    ],
  },
  sales: {
    key: "sales",
    label: "Sales",
    defaultExpanded: true,
    links: [
      {
        key: "sales.sors",
        label: "SORS",
        link: "/sors",
        icon: Target,
        // Open to everyone. ADR 0021 lets a purchaser, an engineer or a
        // finance officer be called into an SOR without Sales access, and the
        // register's My work view is where they find it. `isPermitted` is
        // synchronous and cannot ask whether this person holds a window, so it
        // does not try: someone without register access sees only My work
        // (`canReadSorRegister`), with an empty state when they have none.
        // The badge counts the SORs where something waits on this person.
        badgeKey: "mySors",
        isPermitted: () => true,
        exactMatch: true,
      },
      // The Costing Matrix page (#606): every SOR's matrix with Planned and
      // Actual Revenue. The Closed Book only (Super Admins and the Final
      // Acquire list); the page sends anyone else home and the database
      // refuses the read.
      {
        key: "sales.costingMatrix",
        beta: true,
        label: "S0 Evaluation",
        link: "/costing-matrix",
        icon: Calculator,
        isPermitted: (ctx) => ctx.canOpenCostingPage,
        exactMatch: true,
      },
      // The Technical list (#706, #908): the S0 Evaluations the caller is the Technical in-charge of, to give the
      // verdict, and, for the Evaluation list, the ones waiting for approval. No money on it. For the in-charge, the
      // list and Super Admins; the database refuses anyone else.
      {
        key: "sales.technical",
        beta: true,
        label: "Technical",
        link: "/technical",
        icon: ClipboardCheck,
        isPermitted: (ctx) => ctx.canOpenTechnical,
      },
      {
        key: "sales.commissionDashboard",
        beta: true,
        betaHover: BETA_HOVER_PLAIN,
        label: "Commission",
        link: "/sors/commission",
        icon: Percent,
        // Open to every employee (#1905): the won projects, and their own commission from there.
        isPermitted: () => true,
        exactMatch: true,
      },
      // Issues #170-#174 put the Retail Queue and Retail totals in the
      // register's tab strip. They live on their own screen now — the strip
      // was the crowded thing, and retail is a sideline that nobody scans the
      // register for. Last in the group for the same reason.
      //
      // Gated by the Retail right (Access Groups). The same right backs the screen, the queue table's RLS
      // policy and the approve RPC, so the sidebar and the data agree.
      {
        key: "sales.retail",
        label: "Retail",
        link: "/retail",
        icon: ShoppingBag,
        isPermitted: (ctx) => ctx.isSuperAdmin || ctx.hasRetailAccess,
        exactMatch: true,
      },
    ],
  },
  purchasing: {
    key: "purchasing",
    label: "Purchasing",
    // #946: Purchasing ships as Beta.
    beta: true,
    defaultExpanded: true,
    links: [
      {
        // Every employee opens and follows their own Purchase Requests (#179);
        // Purchasing access is what lets someone take and buy them.
        key: "purchasing.queue",
        label: "Purchase Requests",
        link: "/purchasing",
        icon: ShoppingCart,
        isPermitted: () => true,
        exactMatch: true,
      },
      // The Purchasing Dashboard (#322): every SOR's buying grouped by what is
      // outstanding, with Order Monitoring (#263) folded into its tracker since
      // 2026-10-20. Purchasing access, Finance access and Super Admins; the
      // database limits the rows and the page sends anyone else home.
      {
        key: "purchasing.dashboard",
        label: "Purchasing Dashboard",
        link: "/purchasing/dashboard",
        icon: LayoutDashboard,
        isPermitted: (ctx) => ctx.isSuperAdmin || ctx.canViewPurchasing || ctx.canViewFinance,
        exactMatch: true,
      },
      // Canvasses (#566, ADR 0034): every Canvass, project ones included. For
      // everyone with Purchasing access; the page sends anyone else home.
      {
        key: "purchasing.canvasses",
        label: "Canvasses",
        link: "/purchasing/canvasses",
        icon: Scale,
        isPermitted: (ctx) => ctx.isSuperAdmin || ctx.canViewPurchasing,
        exactMatch: true,
      },
      // The IPAS (#241): one per purchase order that needs one. Read by
      // Purchasing access, Finance access, Super Admins and the sign-off
      // lists; the database refuses everyone else, so this only spares the
      // rest an empty screen. Not an exact match: an open IPAS is a child
      // route.
      {
        key: "purchasing.ipas",
        label: "IPAS",
        link: "/purchasing/ipas",
        // The number is the Payment Forecast's rows (#1190); clicking it opens the list filtered.
        badgeKey: "ipasForPayment",
        badgeLink: "/purchasing/ipas?view=payment_forecast",
        icon: ReceiptText,
        isPermitted: (ctx) =>
          ctx.isSuperAdmin || ctx.canViewPurchasing || ctx.canViewFinance || ctx.hasLogisticsFlow || ctx.isIpasSigner,
      },
      // Account checks (#2003): supplier bank accounts checked before paying.
      {
        key: "purchasing.accountChecks",
        label: "Account checks",
        link: "/purchasing/account-checks",
        icon: ShieldCheck,
        isPermitted: (ctx) => ctx.isSuperAdmin || ctx.hasPurchasingFlow || ctx.hasFinanceFlow,
      },
      // Supplier Accreditation (#1548): the invited suppliers and their papers. Purchasing,
      // Finance and Super Admins; the database returns nothing to anyone else.
      {
        key: "purchasing.accreditations",
        beta: true,
        betaHover: BETA_HOVER_PLAIN,
        label: "Accreditations",
        link: "/purchasing/accreditations",
        icon: BadgeCheck,
        isPermitted: (ctx) => ctx.isSuperAdmin || ctx.hasPurchasingFlow || ctx.hasFinanceFlow,
      },
      // Transmittals (#252): the TG03 slips. Read by the IPAS readers and the
      // four Transmittal staff lists; the database refuses everyone else.
      {
        key: "purchasing.transmittals",
        label: "Transmittals",
        link: "/purchasing/transmittals",
        icon: ReceiptText,
        isPermitted: (ctx) =>
          ctx.isSuperAdmin ||
          ctx.canViewPurchasing ||
          ctx.canViewFinance ||
          ctx.hasLogisticsFlow ||
          ctx.isIpasSigner ||
          ctx.isIpasApprover ||
          ctx.isTransmittalStaff,
      },
      // The Repair list (#2011): items rated NA until they are fixed. Its own readers; the database refuses the rest.
      {
        key: "purchasing.repairs",
        label: "Repairs",
        link: "/repairs",
        icon: Wrench,
        isPermitted: (ctx) => canReadRepairs(ctx),
      },
    ],
  },
  // Finance (#1244, spec #1241): the OPEX Reports, one per S0, read from Odoo. Finance
  // access (View only included) and Super Admins only; the database and the edge function refuse everyone else.
  finance: {
    key: "finance",
    label: "Finance",
    defaultExpanded: true,
    links: [
      {
        key: "finance.opex",
        beta: true,
        label: "OPEX",
        link: "/finance/opex",
        icon: Banknote,
        isPermitted: (ctx) => ctx.isSuperAdmin || ctx.canViewFinance,
      },
      // #1986: the retention money still to collect, nearest date first.
      {
        key: "finance.retention",
        label: "Retention money",
        link: "/finance/retention",
        icon: PiggyBank,
        isPermitted: (ctx) => ctx.isSuperAdmin || ctx.canViewFinance,
      },
    ],
  },
  approvals: {
    key: "approvals",
    label: "Approvals",
    defaultExpanded: true,
    links: [
      {
        // #1513: every Live Approval waiting for me, in one list. Shown once a type is Live
        // (`requiresBadge`); the badge hook shows it only to someone who can be asked at one or has a record waiting
        // (a Group Task Evaluator is asked without being on any list).
        key: "approvals.all",
        label: "All",
        link: "/approvals/all",
        icon: Inbox,
        badgeKey: "allApprovals",
        requiresBadge: "allApprovalsVisible",
        isPermitted: () => true,
        exactMatch: true,
      },
      {
        key: "approvals.tasks",
        label: "Task Approvals",
        link: "/approvals/tasks",
        icon: ShieldCheck,
        badgeKey: "taskApprovals",
        // Both steps of a task: the head's grade and HR verification.
        isPermitted: (ctx) => {
          if (ctx.isSuperAdmin || ctx.isHr) return true;
          if (ctx.isHead) {
            const isMasterHead = !ctx.subDepartment;
            return isMasterHead || ctx.hasTaskFlow;
          }
          return false;
        },
        exactMatch: true,
      },
      {
        label: "Time Off & Overtime",
        link: "/approvals/leaves",
        icon: Clock,
        badgeKey: "leaveApprovals",
        isPermitted: (ctx) => ctx.isSuperAdmin || ctx.isHead || ctx.isHr,
        exactMatch: true,
      },
      {
        // Activities (#624): the head step and HR's final say.
        key: "approvals.meetings",
        label: "Activities",
        link: "/approvals/meetings",
        icon: Clock,
        badgeKey: "meetingApprovals",
        isPermitted: (ctx) => ctx.isSuperAdmin || ctx.isHead || ctx.isHr,
        exactMatch: true,
      },
      {
        // IPAS sign-offs (#247, #248): sections 1 and 3, and section 7's
        // Received, Noted, Checked and Approved, for the people on those
        // lists. A Super Admin signs only when on a list, so no pass here.
        key: "approvals.ipas",
        beta: true,
        label: "IPAS Sign-offs",
        link: "/approvals/ipas",
        icon: ReceiptText,
        badgeKey: "ipasSignoffs",
        isPermitted: (ctx) => ctx.isIpasApprover,
        exactMatch: true,
      },
      {
        // Transmittal Check by (#254): slips awaiting the two Check by
        // signatures, for the Check by list only.
        key: "approvals.transmittals",
        beta: true,
        label: "Transmittal Check by",
        link: "/approvals/transmittals",
        icon: PackageCheck,
        isPermitted: (ctx) => ctx.isTransmittalCheckBy,
        exactMatch: true,
      },
      {
        // Request approval (#1495): Purchase Requests waiting for approval, for the Request approver list only.
        key: "approvals.purchaseRequests",
        beta: true,
        label: "Purchase Requests",
        link: "/approvals/purchase-requests",
        icon: ShoppingCart,
        badgeKey: "purchaseRequestApprovals",
        isPermitted: (ctx) => ctx.isRequestApprover,
        exactMatch: true,
      },
      {
        // Costing Matrix Bid Decisions (#320): matrices waiting for Go, No-go
        // or Revise, for Super Admins and the Final Acquire list.
        key: "approvals.bidDecisions",
        beta: true,
        label: "Bid Decisions",
        link: "/approvals/bid-decisions",
        icon: Gavel,
        isPermitted: (ctx) => ctx.canDecideBid,
        exactMatch: true,
      },
    ],
  },
  human_resources: {
    key: "human_resources",
    label: "Human Resources",
    defaultExpanded: false,
    links: [
      {
        key: "hr.employeeDirectory",
        label: "Employee Directory",
        link: "/hr/management",
        icon: Users,
        isPermitted: (ctx) => ctx.isSuperAdmin || ctx.isHr,
      },
      {
        key: "hr.leavesManager",
        label: "Time Off & Overtime",
        link: "/hr/offsets",
        icon: Clock,
        isPermitted: (ctx) => ctx.isSuperAdmin || ctx.isHr || ctx.canManageLeaves,
      },
      {
        // #105 — HR needs a route to the log without a Super Admin opening it
        // for them. The narrower leave-management capability stays excluded,
        // the same way it stays out of the Employee Directory: the activity
        // log spans every HR entity (employee edits, category changes,
        // settings), not just leave records, so it stays scoped to full HR.
        key: "hr.activityLog",
        label: "Activity Log",
        link: "/super-admin/activity-log",
        icon: ClipboardList,
        isPermitted: (ctx) => ctx.isSuperAdmin || ctx.isHr,
      },
    ],
  },
  administration: {
    key: "administration",
    label: "Administration",
    defaultExpanded: false,
    links: [
      // System Admin (announcements) and Lead Sources moved into Settings
      // (#177) — both now live there, gated the same way (Super Admin).

      // Activity Log moved to the Human Resources group (#105) — Super
      // Admin already qualifies for that entry's isPermitted check, so it
      // isn't duplicated here.

      // Issue #36/#83 — a long-lived feature, not a one-time build. One
      // editing surface since #186 removed the Sandbox mode. Editing and
      // publishing are for Super Admins and Flow editors (#884); nobody
      // else sees the entry.
      {
        key: "admin.flowCanvas",
        label: "Flow Canvas",
        link: "/super-admin/flow-canvas",
        icon: Workflow,
        isPermitted: (ctx) => ctx.isSuperAdmin || ctx.canEditSalesFlows,
      },
      // Bug Reports sent from the floating button on every page. Gated by the
      // Bug Reports right, the same one behind the table's RLS policy.
      {
        key: "admin.bugReports",
        label: "Bug Reports",
        link: "/bug-reports",
        icon: Bug,
        isPermitted: (ctx) => ctx.isSuperAdmin || ctx.hasBugReportAccess,
        exactMatch: true,
      },
    ],
  },
};

/**
 * Normalizes user object into a clean context object for permission checking.
 *
 * Wraps the shared permission helper (`getPermissionContext`) rather than
 * duplicating it — this function stays for callers that already import it
 * from here.
 */
export function buildUserPermissionContext(user) {
  return getPermissionContext(user);
}

/**
 * Returns the navigation groups filtered by the given user's permissions.
 * Groups with zero visible links are omitted.
 */
export function getFilteredNavigationGroups(user, badges = {}) {
  const ctx = buildUserPermissionContext(user);

  return Object.values(NAV_MODULES)
    .map((module) => {
      // A link tied to a flag (the All approvals page, #1513) shows only once the flag is on.
      const visibleLinks = module.links.filter(
        (link) => isNavEntryVisible(ctx, link) && (!link.requiresBadge || badges?.[link.requiresBadge]),
      );
      return {
        key: module.key,
        label: module.label,
        defaultExpanded: module.defaultExpanded,
        // #946: the group's Beta tag (Purchasing) rides along to the sidebar.
        beta: module.beta,
        links: visibleLinks,
      };
    })
    .filter((group) => group.links.length > 0);
}

/**
 * Categorized quick action templates for the '+' creation popover.
 */
export const QUICK_ACTIONS = [
  {
    category: "Personal",
    items: [
      {
        id: "task",
        key: "quick.task",
        label: "Log Task",
        icon: SquarePen,
        isPermitted: (ctx) => ctx.isSuperAdmin || ctx.hasTaskFlow,
      },
      {
        id: "offset",
        key: "quick.offset",
        label: "File Time Off / Overtime",
        icon: Clock,
        isPermitted: () => true,
      },
      {
        id: "meeting-request",
        key: "quick.meetingRequest",
        label: "New Activity",
        icon: UsersRound,
        isPermitted: () => true,
      },
    ],
  },
  {
    category: "Operations",
    items: [
      {
        id: "group-task",
        key: "quick.groupTask",
        label: "Create Group Task",
        icon: UsersRound,
        isPermitted: (ctx) => canManageGroupTasks(ctx),
      },
      {
        // Every employee may open a Purchase Request (#179), as in the nav.
        id: "purchase-request",
        key: "quick.purchaseRequest",
        beta: true,
        label: "New Purchase Request",
        icon: ShoppingCart,
        isPermitted: () => true,
      },
    ],
  },
  {
    category: "Sales",
    items: [
      {
        id: "sor",
        key: "quick.sor",
        label: "Register SOR",
        icon: Target,
        isPermitted: (ctx) => ctx.isSuperAdmin || ctx.isHr || ctx.hasSalesFlow,
      },
    ],
  },
];

/**
 * Every navigation link and quick action that carries a stable `key`,
 * flattened with the group it belongs to — for an override editor to list,
 * not for filtering (that stays `isPermitted`/`isNavEntryVisible`).
 */
export function getAllOverridableEntries() {
  const navEntries = Object.values(NAV_MODULES).flatMap((module) =>
    module.links
      .filter((link) => link.key)
      .map((link) => ({ key: link.key, label: link.label, group: module.label, isPermitted: link.isPermitted })),
  );
  const quickActionEntries = QUICK_ACTIONS.flatMap((group) =>
    group.items
      .filter((item) => item.key)
      .map((item) => ({ key: item.key, label: item.label, group: `Quick Action: ${group.category}`, isPermitted: item.isPermitted })),
  );
  return [...navEntries, ...quickActionEntries];
}

/** The key a Beta tag is saved under. A link with no `key` uses its address. */
const betaKey = (entry) => entry.key ?? entry.link;

/** Whether an entry carries the Beta tag: what a Super Admin saved, else its `beta` above. */
export function isBeta(entry, saved) {
  const choice = saved?.[betaKey(entry)];
  return typeof choice === "boolean" ? choice : !!entry.beta;
}

/**
 * Puts the saved Beta tags on menu groups (`listKey` "links") or quick actions ("items").
 * An entry gets its own `betaHover`; one the code does not mark gets the plain hover, not the purchasing one.
 */
export function applyBeta(groups, saved, listKey) {
  const tag = (entry) => ({ ...entry, beta: isBeta(entry, saved), betaHover: entry.betaHover ?? (entry.beta ? undefined : BETA_HOVER_PLAIN) });
  return groups.map((group) => ({ ...tag(group), [listKey]: group[listKey].map(tag) }));
}

/** Every entry that can carry a Beta tag, by menu group, for Settings > Beta tags. */
export function getBetaSections() {
  const entry = (item) => ({ key: betaKey(item), label: item.label, beta: !!item.beta });
  return [
    ...Object.values(NAV_MODULES).map((module) => ({
      label: module.label,
      entries: [{ ...entry(module), label: "Whole group" }, ...module.links.map(entry)],
    })),
    { label: "New (+) menu", entries: QUICK_ACTIONS.flatMap((group) => group.items.map(entry)) },
  ];
}

/**
 * Returns categorized quick actions filtered by user role.
 * Categories with zero permitted items are excluded.
 */
export function getFilteredQuickActions(user) {
  const ctx = buildUserPermissionContext(user);

  return QUICK_ACTIONS.map((group) => {
    const visibleItems = group.items
      .filter((item) => isNavEntryVisible(ctx, item))
      // No button when the viewer can file no type (#1062).
      .filter((item) => item.id !== "meeting-request" || fileableActivityTypes(user).length > 0)
      // "New Meeting" when Meeting is the only type this person may file (#1063).
      .map((item) => (item.id === "meeting-request" ? { ...item, label: newActivityLabel(user) } : item));
    return {
      category: group.category,
      items: visibleItems,
    };
  }).filter((group) => group.items.length > 0);
}

