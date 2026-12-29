import { describe, it, expect } from "vitest";
import {
  NAV_MODULES,
  QUICK_ACTIONS,
  getFilteredNavigationGroups,
  getFilteredQuickActions,
  buildUserPermissionContext,
} from "./navigation";
import { getActivitySettings, setActivitySettings } from "@/utils/activitySettings";

describe("navigation registry", () => {
  it("defines the 8 canonical ERP modules adhering to CONTEXT.md", () => {
    const moduleKeys = Object.keys(NAV_MODULES);
    expect(moduleKeys).toEqual([
      "workspace",
      "operations",
      "sales",
      "purchasing",
      "finance",
      "approvals",
      "human_resources",
      "administration",
    ]);
  });

  describe("getFilteredNavigationGroups", () => {
    // #946: the sidebar reads the group's Beta flag from what this returns.
    it("keeps the Purchasing group's Beta tag and leaves other groups without one", () => {
      const groups = getFilteredNavigationGroups({ id: "u", accessRights: { super_admin: "full" } });
      expect(groups.find((g) => g.key === "purchasing")?.beta).toBe(true);
      expect(groups.find((g) => g.key === "sales")?.beta).toBeFalsy();
    });

    it("returns only Workspace links for a standard employee without extra flows", () => {
      const standardUser = {
        id: "user-1",
        name: "Standard User",
        isHead: false,
      };

      const groups = getFilteredNavigationGroups(standardUser);
      // Two entries are deliberately visible to everyone, so a standard
      // employee sees four groups rather than one. Flow Canvas (issue #36)
      // is not among them: editing and publishing are for Super Admins and
      // Flow editors (#884).
      //
      // - My SORs (ADR 0021) — anyone can be called into a deal, and the
      //   people ADR 0021 names (a purchaser, an engineer, a finance officer)
      //   are exactly the ones who may hold no sales flow. Gating it on
      //   `hasSalesFlow` would hide the only screen that lists the deals they
      //   already have enforced access to. The page shows an empty state.
      // - Commission Dashboard (#1618) — everyone has a commission page.
      // - Purchase Requests (#179) — anyone asks Purchasing to buy something
      //   and follows their own requests; the database limits what they read.
      // - Facilities (#1854) — everyone sees which areas are clean.
      expect(groups).toHaveLength(4);
      expect(groups[0].key).toBe("workspace");
      expect(groups[0].label).toBe("Workspace");
      expect(groups[0].links.map((l) => l.label)).toEqual([
        "Dashboard",
        "My Requests",
        "Calendar",
        "Files",
        // Open to everyone (ADR 0030).
        "Memos",
        "Release Notes",
      ]);
      expect(groups[1].key).toBe("operations");
      expect(groups[1].links.map((l) => l.label)).toEqual(["Facilities"]);
      expect(groups[2].key).toBe("sales");
      expect(groups[2].links.map((l) => l.label)).toEqual(["SORS", "Commission"]);
      expect(groups[3].key).toBe("purchasing");
      expect(groups[3].links.map((l) => l.label)).toEqual(["Purchase Requests"]);
      expect(groups.find((g) => g.key === "administration")).toBeUndefined();
    });

    it("offers Technical to a Technical in-charge, the Evaluation list and Super Admins only (#706, #908)", () => {
      const technical = (user) =>
        getFilteredNavigationGroups(user)
          .flatMap((g) => g.links)
          .some((l) => l.label === "Technical");

      expect(technical({ id: "sa", accessRights: { super_admin: "full" } })).toBe(true);
      expect(technical({ id: "incharge", is_technical_incharge: true })).toBe(true);
      // The Evaluation list approves from the Technical page, so it is their door to the sheet.
      expect(technical({ id: "signer", is_on_evaluation_list: true })).toBe(true);

      // The retired RRD and IOE team flag opens nothing.
      expect(technical({ id: "team", is_evaluation_team: true })).toBe(false);

      // Not Purchasing, the Deal Team (sales flow), the Closed Book's list, a Head, or a standard employee.
      expect(technical({ id: "pu", accessRights: { purchasing: "full" } })).toBe(false);
      expect(technical({ id: "sa-flow", accessRights: { sales: "full" } })).toBe(false);
      expect(technical({ id: "fa", is_final_acquire: true })).toBe(false);
      expect(technical({ id: "hd", isHead: true })).toBe(false);
      expect(technical({ id: "emp" })).toBe(false);
    });

    it("offers the S0 Evaluation page to the Closed Book only (#606)", () => {
      const costingMatrix = (user) =>
        getFilteredNavigationGroups(user)
          .flatMap((g) => g.links)
          .some((l) => l.label === "S0 Evaluation");

      expect(costingMatrix({ id: "sa", accessRights: { super_admin: "full" } })).toBe(true);
      expect(costingMatrix({ id: "fa", is_final_acquire: true })).toBe(true);

      // Not Purchasing, Finance, the Deal Team (sales flow), a Head, HR, or a standard employee.
      expect(costingMatrix({ id: "pu", accessRights: { purchasing: "full" } })).toBe(false);
      expect(costingMatrix({ id: "fi", accessRights: { finance: "full" } })).toBe(false);
      expect(costingMatrix({ id: "sa-flow", accessRights: { sales: "full" } })).toBe(false);
      expect(costingMatrix({ id: "hd", isHead: true, accessRights: { hr: "full" } })).toBe(false);
      expect(costingMatrix({ id: "st" })).toBe(false);
    });

    it("includes My Tasks in Workspace when user has task flow", () => {
      const taskUser = {
        id: "user-2",
        accessRights: { task_flow: "full" },
      };

      const groups = getFilteredNavigationGroups(taskUser);
      const workspaceGroup = groups.find((g) => g.key === "workspace");
      expect(workspaceGroup.links.map((l) => l.label)).toEqual([
        "Dashboard",
        "My Tasks",
        "My Requests",
        "Calendar",
        "Files",
        "Memos",
        "Release Notes",
      ]);
    });

    it("returns Workspace, Operations, and Approvals for a Department Head with task flow", () => {
      const headUser = {
        id: "head-1",
        isHead: true,
        accessRights: { task_flow: "full" },
        subDepartment: "Engineering",
      };

      const groups = getFilteredNavigationGroups(headUser);
      const groupKeys = groups.map((g) => g.key);
      expect(groupKeys).toContain("workspace");
      expect(groupKeys).toContain("operations");
      expect(groupKeys).toContain("approvals");

      const operationsGroup = groups.find((g) => g.key === "operations");
      expect(operationsGroup.links.map((l) => l.label)).toEqual([
        "Group Tasks",
        "Task Templates",
        "Facilities",
      ]);

      const approvalsGroup = groups.find((g) => g.key === "approvals");
      expect(approvalsGroup.links.map((l) => l.label)).toEqual([
        "Task Approvals",
        "Time Off & Overtime",
        "Activities",
      ]);
    });

    it("returns Workspace, Approvals (Task Approvals), and Human Resources for HR users", () => {
      const hrUser = {
        id: "hr-1",
        accessRights: { hr: "full" },
      };

      const groups = getFilteredNavigationGroups(hrUser);
      const groupKeys = groups.map((g) => g.key);
      expect(groupKeys).toContain("workspace");
      expect(groupKeys).toContain("approvals");
      expect(groupKeys).toContain("human_resources");

      const hrGroup = groups.find((g) => g.key === "human_resources");
      expect(hrGroup.links.map((l) => l.label)).toEqual([
        "Employee Directory",
        "Time Off & Overtime",
        "Activity Log",
      ]);

      const approvalsGroup = groups.find((g) => g.key === "approvals");
      expect(approvalsGroup.links.map((l) => l.label)).toEqual([
        "Task Approvals",
        "Time Off & Overtime",
        "Activities",
      ]);

      // The Administration copy of this link is Super Admin-only (#105) — HR
      // reaches the log through its own module, not a second sidebar entry
      // pointing at the same route.
      const adminGroup = groups.find((g) => g.key === "administration");
      expect(adminGroup?.links.map((l) => l.label) ?? []).not.toContain("Activity Log");
    });

    it("opens Time Off & Overtime for a leave-management capability holder without full HR access", () => {
      const leaveManager = {
        id: "lm-1",
        accessRights: { leave_management: "full" },
      };

      const groups = getFilteredNavigationGroups(leaveManager);
      const hrGroup = groups.find((g) => g.key === "human_resources");
      expect(hrGroup).toBeDefined();
      // Employee Directory and Activity Log stay hidden — the capability is
      // scoped to leave management, not the broader HR flag's access to the
      // directory or the org-wide activity trail (#105).
      expect(hrGroup.links.map((l) => l.label)).toEqual(["Time Off & Overtime"]);
    });

    it("hides Time Off & Overtime from an employee without the capability", () => {
      const standardUser = { id: "std-1" };

      const groups = getFilteredNavigationGroups(standardUser);
      expect(groups.find((g) => g.key === "human_resources")).toBeUndefined();
    });

    it("returns Sales with SOR Register when user has sales flow", () => {
      const salesUser = {
        id: "sales-1",
        accessRights: { sales: "full", retail: "full" },
      };

      const groups = getFilteredNavigationGroups(salesUser);
      const salesGroup = groups.find((g) => g.key === "sales");
      expect(salesGroup).toBeDefined();
      expect(salesGroup.links.map((l) => l.label)).toEqual([
        "SORS",
        "Commission",
        // Retail moved out of the register's tab strip onto its own screen,
        // gated by the Retail access right (on by default for SALES).
        "Retail",
      ]);
    });

    it("keeps Retail out of the sidebar for an employee without the Retail access right", () => {
      const taskUser = { id: "task-1", accessRights: { task_flow: "full" } };

      const groups = getFilteredNavigationGroups(taskUser);
      // The Sales group survives for this user with only what everyone has —
      // Retail must still be absent from it.
      const salesGroup = groups.find((g) => g.key === "sales");
      expect(salesGroup.links.map((l) => l.label)).toEqual(["SORS", "Commission"]);

      // Asserted against the entry itself as well: checking only the group's
      // contents would not catch Retail's own gate being loosened.
      const retail = NAV_MODULES.sales.links.find((l) => l.key === "sales.retail");
      expect(retail).toBeDefined();
      expect(retail.link).toBe("/retail");
      expect(retail.isPermitted(buildUserPermissionContext(taskUser))).toBe(false);
      // Sales flow alone no longer opens Retail — the access right does.
      expect(
        retail.isPermitted(buildUserPermissionContext({ id: "s", accessRights: { sales: "full" } })),
      ).toBe(false);
      expect(
        retail.isPermitted(buildUserPermissionContext({ id: "s", accessRights: { retail: "full" } })),
      ).toBe(true);
      expect(
        retail.isPermitted(buildUserPermissionContext({ id: "a", accessRights: { super_admin: "full" } })),
      ).toBe(true);
    });

    it("shows Bug Reports only to a Super Admin or a holder of the Bug Reports access right", () => {
      const entry = NAV_MODULES.administration.links.find((l) => l.key === "admin.bugReports");
      expect(entry).toBeDefined();
      expect(entry.link).toBe("/bug-reports");
      const permitted = (user) => entry.isPermitted(buildUserPermissionContext(user));
      expect(permitted({ id: "e" })).toBe(false);
      expect(permitted({ id: "h", accessRights: { hr: "full" }, is_head: true })).toBe(false);
      expect(permitted({ id: "it", accessRights: { bug_reports: "full" } })).toBe(true);
      expect(permitted({ id: "a", accessRights: { super_admin: "full" } })).toBe(true);
    });

    it("shows Flow Canvas only to a Super Admin or a Flow editor (#884)", () => {
      const entry = NAV_MODULES.administration.links.find((l) => l.key === "admin.flowCanvas");
      expect(entry).toBeDefined();
      const permitted = (user) => entry.isPermitted(buildUserPermissionContext(user));
      expect(permitted({ id: "e", accessRights: { sales: "full", hr: "full" } })).toBe(false);
      expect(permitted({ id: "h", is_head: true })).toBe(false);
      expect(permitted({ id: "f", accessRights: { flow_editor: "full" } })).toBe(true);
      expect(permitted({ id: "a", accessRights: { super_admin: "full" } })).toBe(true);
    });
    it("returns all 8 modules for Super Admin", () => {
      const superAdminUser = {
        id: "admin-1",
        accessRights: { super_admin: "full" },
      };

      const groups = getFilteredNavigationGroups(superAdminUser);
      const groupKeys = groups.map((g) => g.key);
      expect(groupKeys).toEqual([
        "workspace",
        "operations",
        "sales",
        "purchasing",
        "finance",
        "approvals",
        "human_resources",
        "administration",
      ]);

      const adminGroup = groups.find((g) => g.key === "administration");
      expect(adminGroup.links.map((l) => l.label)).toEqual([
        // Activity Log lives in Human Resources now (#105) — Super Admin uses that entry.
        // Flow Plans / the Sandbox mode were removed by #186.
        // System Admin and Lead Sources moved into Settings (#177).
        // Commission Pool moved onto the Commission Dashboard's Formula tab (#441).
        // Flow Access moved inside the Flow Canvas, per Sale Type.
        "Flow Canvas",
        // Release Notes moved to Workspace, open to everyone (ADR 0030).
        "Bug Reports",
      ]);

      const hrGroup = groups.find((g) => g.key === "human_resources");
      expect(hrGroup.links.map((l) => l.label)).toContain("Activity Log");
    });

    // Issue #39. The Module is gated on an explicit flag rather than on the
    // free-text `department` column: the org files purchasing as a
    // sub-department under OPERATIONS, so a string match would work on the day
    // it was written and then hide a purchaser's whole queue, with no error
    // anywhere, the first time somebody typed it differently.
    it("returns Purchasing for a user with purchasing flow", () => {
      const purchaser = {
        id: "buyer-1",
        accessRights: { purchasing: "full" },
      };

      const groups = getFilteredNavigationGroups(purchaser);
      const purchasingGroup = groups.find((g) => g.key === "purchasing");
      expect(purchasingGroup).toBeDefined();
      expect(purchasingGroup.links.map((l) => l.label)).toEqual([
        "Purchase Requests",
        "Purchasing Dashboard",
        "Canvasses",
        "IPAS",
        "Account checks",
        "Accreditations",
        "Transmittals",
        "Repairs",
      ]);
    });

    // IPAS (#242): reached by Purchasing access, Finance access, Super Admins
    // and the sign-off lists. Nobody else sees the entry (the database refuses
    // them anyway); the group still shows Purchase Requests to everyone.
    // The Purchasing Dashboard (Order Monitoring's home since 2026-10-20) is for
    // Purchasing access, Finance access and Super Admins only, so a sign-off
    // list reaches IPAS without it.
    it.each([
      ["Finance access", { accessRights: { finance: "full" } }, ["Purchase Requests", "Purchasing Dashboard", "IPAS", "Account checks", "Accreditations", "Transmittals", "Repairs"]],
      ["a sign-off list", { isIpasSigner: true }, ["Purchase Requests", "IPAS", "Transmittals"]],
      ["a Super Admin", { accessRights: { super_admin: "full" } }, ["Purchase Requests", "Purchasing Dashboard", "Canvasses", "IPAS", "Account checks", "Accreditations", "Transmittals", "Repairs"]],
    ])("offers IPAS to someone with %s", (_, flags, labels) => {
      const groups = getFilteredNavigationGroups({ id: "reader", ...flags });
      const purchasing = groups.find((g) => g.key === "purchasing");
      expect(purchasing.links.map((l) => l.label)).toEqual(labels);
    });

    // Transmittals (#252): the four Transmittal staff lists reach the slips, not the IPAS.
    it("offers Transmittals, and not IPAS, to someone on a Transmittal staff list", () => {
      const groups = getFilteredNavigationGroups({ id: "warehouse", isTransmittalStaff: true });
      const purchasing = groups.find((g) => g.key === "purchasing");
      expect(purchasing.links.map((l) => l.label)).toEqual(["Purchase Requests", "Transmittals"]);
    });

    // Repairs (#2011): the Warehouse and Technical lists and Logistics reach it, a Check by member doesn't.
    it.each([
      [{ isTransmittalWarehouse: true }, true],
      [{ isTransmittalTechnical: true }, true],
      [{ accessRights: { logistics: "full" } }, true],
      [{ accessRights: { purchasing: "view" } }, true],
      [{ isTransmittalCheckBy: true }, false],
      [{ isIpasSigner: true }, false],
    ])("shows Repairs to %j: %s", (flags, shown) => {
      const labels = getFilteredNavigationGroups({ id: "u", ...flags }).flatMap((g) => g.links.map((l) => l.label));
      expect(labels.includes("Repairs")).toBe(shown);
    });

    // IPAS sign-offs (#247): the Approval Center link is for the people on a
    // section 1 or 3 approval list, and a Super Admin gets no pass.
    // All (#1513) is shown by its flag, which the badge hook sets for anyone asked at a Live type.
    it("shows All only when its flag is on", () => {
      const labels = (badges) =>
        getFilteredNavigationGroups({ id: "u" }, badges)
          .find((g) => g.key === "approvals")
          ?.links.map((l) => l.label) ?? [];
      expect(labels({})).toEqual([]);
      expect(labels({ allApprovalsVisible: true })).toEqual(["All"]);
    });

    it("offers IPAS Sign-offs to someone on an approval list, and to no one else", () => {
      const links = (flags) =>
        getFilteredNavigationGroups({ id: "u", ...flags })
          .find((g) => g.key === "approvals")
          ?.links.map((l) => l.label) ?? [];

      expect(links({ isIpasApprover: true })).toEqual(["IPAS Sign-offs"]);
      expect(links({ isRequestApprover: true })).toEqual(["Purchase Requests"]);
      expect(links({ isIpasApprover: true })).not.toContain("Purchase Requests");
      expect(links({ isIpasApprover: true, accessRights: { hr: "full" } })).toEqual(["Task Approvals", "Time Off & Overtime", "Activities", "IPAS Sign-offs"]);
      expect(links({ isIpasApprover: true, isHead: true })).toContain("IPAS Sign-offs");
      expect(links({ accessRights: { super_admin: "full" } })).not.toContain("IPAS Sign-offs");
      expect(links({ isIpasSigner: true })).not.toContain("IPAS Sign-offs");
      expect(links({})).toEqual([]);
    });

    it("keeps IPAS off the navigation of an employee who can't read one", () => {
      const groups = getFilteredNavigationGroups({
        id: "plain",
        accessRights: { task_flow: "full", hr: "full", sales: "full" },
        is_head: true,
      });
      const purchasing = groups.find((g) => g.key === "purchasing");
      expect(purchasing.links.map((l) => l.label)).toEqual(["Purchase Requests"]);
    });

    // Purchase Requests is open to everyone (#179), so the Purchasing group
    // shows without the flag. What the flag grants (Take, Buyer pills) is the
    // page's and the database's business, and stays off the department field.
    it("shows Purchase Requests to an employee in a purchasing department without the flag", () => {
      const buyerWithoutAccess = {
        id: "buyer-2",
        department: "OPERATIONS",
        sub_department: "PURCHASING",
        accessRights: { task_flow: "full" },
      };

      const groups = getFilteredNavigationGroups(buyerWithoutAccess);
      expect(groups.find((g) => g.key === "purchasing")?.links.map((l) => l.label)).toEqual(["Purchase Requests"]);
    });

    it("shows Purchase Requests to sales and task flow too", () => {
      const salesUser = {
        id: "sales-2",
        accessRights: { sales: "full", task_flow: "full" },
      };

      const groups = getFilteredNavigationGroups(salesUser);
      expect(groups.map((g) => g.key)).toContain("purchasing");
    });

    // #1618: everyone has a commission page, reached from the Commission Dashboard entry.
    it.each([
      [{ accessRights: { finance: "full" } }, true],
      [{ isCommissionManagement: true }, true],
      [{ isOperationsHolder: true }, true],
      [{ accessRights: { hr: "full" } }, true],
      [{}, true],
    ])("shows the Commission Dashboard to %j: %s", (flags, shown) => {
      const links = getFilteredNavigationGroups({ id: "u", ...flags }).flatMap((g) => g.links.map((l) => l.label));
      expect(links.includes("Commission")).toBe(shown);
    });

    // Issue #133/#134 — the hidden_nav_keys override.
    describe("hidden_nav_keys override", () => {
      it("hides an entry the flags permit when its key is in the override", () => {
        const salesUser = { id: "sales-3", accessRights: { sales: "full", retail: "full" } };
        const withOverride = { ...salesUser, hidden_nav_keys: ["sales.commissionDashboard"] };

        const groups = getFilteredNavigationGroups(withOverride);
        const salesGroup = groups.find((g) => g.key === "sales");
        expect(salesGroup.links.map((l) => l.label)).toEqual([
          "SORS",
          "Retail",
        ]);
      });

      it("leaves an entry visible when the override does not name it", () => {
        const salesUser = { id: "sales-4", accessRights: { sales: "full", retail: "full" }, hidden_nav_keys: ["purchasing.queue"] };

        const groups = getFilteredNavigationGroups(salesUser);
        const salesGroup = groups.find((g) => g.key === "sales");
        expect(salesGroup.links.map((l) => l.label)).toEqual([
          "SORS",
          "Commission",
          "Retail",
        ]);
      });

      it("is subtractive only: naming a flag-denied entry in the override changes nothing", () => {
        // A sales employee without the Retail access right: naming the
        // flag-gated "Retail" entry in the override doesn't reveal it.
        const salesUser = { id: "std-2", accessRights: { sales: "full" }, hidden_nav_keys: ["sales.retail"] };

        const groups = getFilteredNavigationGroups(salesUser);
        const salesGroup = groups.find((g) => g.key === "sales");
        expect(salesGroup.links.map((l) => l.label)).not.toContain("Retail");
      });

      it("ignores an unknown key without error", () => {
        const salesUser = { id: "sales-5", accessRights: { sales: "full", retail: "full" }, hidden_nav_keys: ["not.a.real.key"] };

        expect(() => getFilteredNavigationGroups(salesUser)).not.toThrow();
        const groups = getFilteredNavigationGroups(salesUser);
        const salesGroup = groups.find((g) => g.key === "sales");
        expect(salesGroup.links.map((l) => l.label)).toEqual([
          "SORS",
          "Commission",
          "Retail",
        ]);
      });

      it.each([
        { accessRights: { super_admin: "full" } },
        { isHead: true, subDepartment: "Engineering" },
        { isHead: true },
        { accessRights: { hr: "full" } },
        { accessRights: { leave_management: "full" } },
        { accessRights: { sales: "full" } },
        { accessRights: { task_flow: "full" } },
        { accessRights: { purchasing: "full" } },
        { accessRights: { hr: "full", sales: "full", task_flow: "full" } },
        {},
      ])(
        "no override resolves to exactly the un-overridden result across the flag matrix: %j",
        (flags) => {
          const user = { id: "matrix-user", ...flags };
          expect(getFilteredNavigationGroups(user)).toEqual(
            getFilteredNavigationGroups({ ...user, hidden_nav_keys: [] }),
          );
          expect(getFilteredQuickActions(user)).toEqual(
            getFilteredQuickActions({ ...user, hidden_nav_keys: [] }),
          );
        },
      );

      it("also hides a quick action named in the override", () => {
        const salesUser = { id: "sales-7", accessRights: { sales: "full" }, hidden_nav_keys: ["quick.sor"] };
        const actions = getFilteredQuickActions(salesUser);
        expect(actions.find((a) => a.category === "Sales")).toBeUndefined();
      });
    });
  });

  describe("getFilteredQuickActions", () => {
    it("returns categorized quick actions filtered by user role", () => {
      const standardUser = {
        id: "u1",
      };

      const actions = getFilteredQuickActions(standardUser);
      // New Purchase Request is open to everyone (#179), under Operations.
      expect(actions).toHaveLength(2);
      expect(actions[0].category).toBe("Personal");
      expect(actions[0].items.map((i) => i.label)).toEqual([
        "File Time Off / Overtime",
        "New Meeting",
      ]);
      expect(actions[1].category).toBe("Operations");
      expect(actions[1].items.map((i) => i.label)).toEqual(["New Purchase Request"]);
    });

    it("shows no Activity button when the viewer can file no type (#1062)", () => {
      const before = getActivitySettings();
      const types = Object.fromEntries(
        Object.entries(before.types).map(([k, v]) => [k, { ...v, active: false }]),
      );
      setActivitySettings({ ...before, types });
      try {
        const labels = getFilteredQuickActions({ id: "u1" }).flatMap((g) => g.items.map((i) => i.label));
        expect(labels).not.toContain("New Activity");
        expect(labels).not.toContain("New Meeting");
        expect(labels).toContain("File Time Off / Overtime");
      } finally {
        setActivitySettings(before);
      }
    });

    it("returns Personal, Operations, and Sales categories for Super Admin", () => {
      const superAdmin = {
        id: "admin-1",
        accessRights: { super_admin: "full" },
      };

      const actions = getFilteredQuickActions(superAdmin);
      const categories = actions.map((a) => a.category);
      expect(categories).toEqual(["Personal", "Operations", "Sales"]);
    });
  });

  // The safety net for issue #124: every combination of the eight
  // capability flags, crossed with department present/absent and
  // sub-department present/absent, run through every navigation predicate.
  // A single differing cell fails the build — that is what makes the
  // permission-helper extraction in #126 provably a refactor rather than a
  // rewrite.
  describe("permission matrix (characterisation)", () => {
    const FLAGS = [
      "isSuperAdmin",
      "isHead",
      "isHr",
      "canManageLeaves",
      "hasSalesFlow",
      "hasTaskFlow",
      "hasPurchasingFlow",
      "hasRetailAccess",
      "hasBugReportAccess",
    ];

    /** Each flag but Head, which is a fact on the employee, and the right it is answered from. */
    const RIGHT_OF = {
      isSuperAdmin: "super_admin",
      isHr: "hr",
      canManageLeaves: "leave_management",
      hasSalesFlow: "sales",
      hasTaskFlow: "task_flow",
      hasPurchasingFlow: "purchasing",
      hasRetailAccess: "retail",
      hasBugReportAccess: "bug_reports",
    };

    function* flagCombinations() {
      const total = 2 ** FLAGS.length;
      for (let mask = 0; mask < total; mask++) {
        const combo = {};
        FLAGS.forEach((flag, i) => {
          combo[flag] = Boolean(mask & (1 << i));
        });
        yield combo;
      }
    }

    function* userMatrix() {
      for (const flags of flagCombinations()) {
        for (const department of [undefined, "Engineering"]) {
          for (const subDepartment of [undefined, "Backend"]) {
            yield { ...flags, department, subDepartment };
          }
        }
      }
    }

    function allLinks() {
      return Object.values(NAV_MODULES).flatMap((module) =>
        module.links.map((link) => ({
          module: module.key,
          label: link.label,
          isPermitted: link.isPermitted,
          requiresBadge: link.requiresBadge,
        })),
      );
    }

    function allQuickActionItems() {
      return QUICK_ACTIONS.flatMap((group) =>
        group.items.map((item) => ({
          category: group.category,
          id: item.id,
          isPermitted: item.isPermitted,
        })),
      );
    }

    it("produces a stable permission matrix across every flag/department combination", () => {
      const links = allLinks();
      const quickActionItems = allQuickActionItems();
      const rows = [];

      for (const user of userMatrix()) {
        const { isHead, department, subDepartment } = user;
        const accessRights = Object.fromEntries(Object.entries(RIGHT_OF).filter(([flag]) => user[flag]).map(([, right]) => [right, "full"]));
        const ctx = buildUserPermissionContext({ isHead, department, subDepartment, accessRights });
        // A flag-gated link (All, #1513) is decided by the badge hook at run time, not by the rule here.
        const permittedLinks = links
          .filter((link) => !link.requiresBadge && link.isPermitted(ctx))
          .map((link) => `${link.module}:${link.label}`);
        const permittedActions = quickActionItems
          .filter((item) => item.isPermitted(ctx))
          .map((item) => `${item.category}:${item.id}`);

        rows.push({
          flags: FLAGS.map((f) => (user[f] ? "1" : "0")).join(""),
          department: user.department ?? "none",
          subDepartment: user.subDepartment ?? "none",
          permittedLinks,
          permittedActions,
        });
      }

      expect(rows).toMatchSnapshot();
    });
  });
});
