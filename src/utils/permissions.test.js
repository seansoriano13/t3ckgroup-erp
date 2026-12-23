import { describe, it, expect } from "vitest";
import { canManageGroupTasks, canReadIpas, getPermissionContext, isNavEntryVisible, isViewOnlyIpas } from "./permissions";
import { NAV_MODULES } from "../constants/navigation";

describe("getPermissionContext", () => {
  it("returns every flag false for a user with no capabilities", () => {
    const ctx = getPermissionContext({ id: "u1" });
    expect(ctx.isSuperAdmin).toBe(false);
    expect(ctx.isHead).toBe(false);
    expect(ctx.isHr).toBe(false);
    expect(ctx.canManageLeaves).toBe(false);
    expect(ctx.hasSalesFlow).toBe(false);
    expect(ctx.hasTaskFlow).toBe(false);
    expect(ctx.hasPurchasingFlow).toBe(false);
    expect(ctx.hasRetailAccess).toBe(false);
    expect(ctx.hasBugReportAccess).toBe(false);
    expect(ctx.isRoleSimulator).toBe(false);
    expect(ctx.canManage).toBe(false);
  });

  it("returns false for every flag on a null/undefined user", () => {
    expect(getPermissionContext(null).isSuperAdmin).toBe(false);
    expect(getPermissionContext(undefined).isHr).toBe(false);
  });

  it.each([
    ["is_super_admin", "isSuperAdmin", "isSuperAdmin"],
    ["is_head", "isHead", "isHead"],
    ["is_hr", "isHr", "isHr"],
    ["can_manage_leaves", "canManageLeaves", "canManageLeaves"],
    ["has_sales_flow", "hasSalesFlow", "hasSalesFlow"],
    ["has_task_flow", "hasTaskFlow", "hasTaskFlow"],
    ["has_purchasing_flow", "hasPurchasingFlow", "hasPurchasingFlow"],
    ["has_retail_access", "hasRetailAccess", "hasRetailAccess"],
    ["has_bug_report_access", "hasBugReportAccess", "hasBugReportAccess"],
    ["has_finance_flow", "hasFinanceFlow", "hasFinanceFlow"],
    ["is_ipas_signer", "isIpasSigner", "isIpasSigner"],
    ["is_ipas_approver", "isIpasApprover", "isIpasApprover"],
    ["is_ipas_payer", "isIpasPayer", "isIpasPayer"],
    ["is_role_simulator", "isRoleSimulator", "isRoleSimulator"],
  ])("reconciles the snake_case spelling of %s", (snakeKey, _camelKey, ctxKey) => {
    const ctx = getPermissionContext({ [snakeKey]: true });
    expect(ctx[ctxKey]).toBe(true);
  });

  it.each([
    ["is_super_admin", "isSuperAdmin", "isSuperAdmin"],
    ["is_head", "isHead", "isHead"],
    ["is_hr", "isHr", "isHr"],
    ["can_manage_leaves", "canManageLeaves", "canManageLeaves"],
    ["has_sales_flow", "hasSalesFlow", "hasSalesFlow"],
    ["has_task_flow", "hasTaskFlow", "hasTaskFlow"],
    ["has_purchasing_flow", "hasPurchasingFlow", "hasPurchasingFlow"],
    ["has_retail_access", "hasRetailAccess", "hasRetailAccess"],
    ["has_bug_report_access", "hasBugReportAccess", "hasBugReportAccess"],
    ["has_finance_flow", "hasFinanceFlow", "hasFinanceFlow"],
    ["is_ipas_signer", "isIpasSigner", "isIpasSigner"],
    ["is_ipas_approver", "isIpasApprover", "isIpasApprover"],
    ["is_ipas_payer", "isIpasPayer", "isIpasPayer"],
    ["is_role_simulator", "isRoleSimulator", "isRoleSimulator"],
  ])("reconciles the camelCase spelling of %s", (_snakeKey, camelKey, ctxKey) => {
    const ctx = getPermissionContext({ [camelKey]: true });
    expect(ctx[ctxKey]).toBe(true);
  });

  it("does not fail closed when only the snake_case spelling is present (the cached-profile bug)", () => {
    const cachedSuperAdmin = { id: "u2", is_super_admin: true };
    expect(getPermissionContext(cachedSuperAdmin).isSuperAdmin).toBe(true);
  });

  it("derives canManage from isHead or isSuperAdmin", () => {
    expect(getPermissionContext({ isHead: true }).canManage).toBe(true);
    expect(getPermissionContext({ isSuperAdmin: true }).canManage).toBe(true);
    expect(getPermissionContext({}).canManage).toBe(false);
  });

  it("prefers subDepartment over sub_department, falling back to null", () => {
    expect(getPermissionContext({ subDepartment: "Engineering" }).subDepartment).toBe("Engineering");
    expect(getPermissionContext({ sub_department: "Engineering" }).subDepartment).toBe("Engineering");
    expect(getPermissionContext({}).subDepartment).toBeNull();
  });

  it("defaults hiddenNavKeys to an empty array", () => {
    expect(getPermissionContext({}).hiddenNavKeys).toEqual([]);
  });

  it.each([
    ["hidden_nav_keys", "hiddenNavKeys"],
    ["hiddenNavKeys", "hiddenNavKeys"],
  ])("reconciles the %s spelling of the override list", (sourceKey, ctxKey) => {
    const ctx = getPermissionContext({ [sourceKey]: ["workspace.myTasks"] });
    expect(ctx[ctxKey]).toEqual(["workspace.myTasks"]);
  });
});

describe("isNavEntryVisible", () => {
  const permittedEntry = { key: "sales.sors", isPermitted: () => true };
  const deniedEntry = { key: "admin.systemAdmin", isPermitted: () => false };

  it("hides an entry the flags permit when the override names it", () => {
    const ctx = getPermissionContext({ hiddenNavKeys: ["sales.sors"] });
    expect(isNavEntryVisible(ctx, permittedEntry)).toBe(false);
  });

  it("shows an entry the flags permit when the override leaves it alone", () => {
    const ctx = getPermissionContext({ hiddenNavKeys: ["some.other.key"] });
    expect(isNavEntryVisible(ctx, permittedEntry)).toBe(true);
  });

  it("subtractive only: an entry the flags deny stays denied even if the override names it", () => {
    // There is no "allow" list to name an entry into — hiddenNavKeys is a
    // hide-list — but the override still must not be able to flip a denial
    // into a grant by any path through isNavEntryVisible.
    const ctx = getPermissionContext({ hiddenNavKeys: [] });
    expect(isNavEntryVisible(ctx, deniedEntry)).toBe(false);

    const ctxWithUnrelatedOverride = getPermissionContext({ hiddenNavKeys: ["admin.systemAdmin"] });
    expect(isNavEntryVisible(ctxWithUnrelatedOverride, deniedEntry)).toBe(false);
  });

  it("ignores an unknown key in the override without error", () => {
    const ctx = getPermissionContext({ hiddenNavKeys: ["no.such.entry"] });
    expect(isNavEntryVisible(ctx, permittedEntry)).toBe(true);
  });

  it("treats an entry with no key as never hidden by the override", () => {
    const ctx = getPermissionContext({ hiddenNavKeys: ["anything"] });
    expect(isNavEntryVisible(ctx, { isPermitted: () => true })).toBe(true);
  });
});

describe("canReadIpas", () => {
  it.each([
    ["Purchasing access", { hasPurchasingFlow: true }],
    ["Finance access", { hasFinanceFlow: true }],
    ["a Super Admin", { isSuperAdmin: true }],
    ["a sign-off list member with no other access", { isIpasSigner: true }],
    ["a section 1 or 3 approver", { isIpasApprover: true }],
  ])("reads every IPAS with %s", (_, flags) => {
    expect(canReadIpas(getPermissionContext(flags))).toBe(true);
  });

  it("does not for a Deal Team member or anyone else without those", () => {
    expect(canReadIpas(getPermissionContext({ id: "u1", hasSalesFlow: true, isHead: true, isHr: true }))).toBe(false);
    expect(canReadIpas(getPermissionContext(null))).toBe(false);
    expect(canReadIpas(null)).toBe(false);
  });
});

describe("canManageGroupTasks", () => {
  it.each([
    ["a department head", { isHead: true }],
    ["an HR user", { is_hr: true }],
    ["a Super Admin", { isSuperAdmin: true }],
  ])("allows %s", (_, flags) => {
    expect(canManageGroupTasks(getPermissionContext(flags))).toBe(true);
  });

  it("refuses everyone else, even with Task Flow access", () => {
    expect(canManageGroupTasks(getPermissionContext({ id: "u1", hasTaskFlow: true }))).toBe(false);
    expect(canManageGroupTasks(getPermissionContext(null))).toBe(false);
    expect(canManageGroupTasks(null)).toBe(false);
  });
});

describe("View only on Purchasing and Finance (#1849)", () => {
  const viewing = (right) => getPermissionContext({ id: "u1", accessRights: { [right]: "view" } });
  const shown = (ctx) =>
    [...NAV_MODULES.purchasing.links, ...NAV_MODULES.finance.links].filter((entry) => entry.isPermitted(ctx)).map((entry) => entry.key);

  it("opens the Purchasing pages to View only on Purchasing", () => {
    expect(shown(viewing("purchasing"))).toEqual(
      expect.arrayContaining(["purchasing.dashboard", "purchasing.canvasses", "purchasing.ipas", "purchasing.transmittals"]),
    );
    expect(shown(viewing("purchasing"))).not.toContain("finance.opex");
  });

  it("opens IPAS and OPEX to View only on Finance", () => {
    expect(shown(viewing("finance"))).toEqual(expect.arrayContaining(["purchasing.ipas", "finance.opex"]));
    expect(shown(viewing("finance"))).not.toContain("purchasing.canvasses");
  });

  it("reads IPAS without being able to act on them", () => {
    for (const right of ["purchasing", "finance"]) {
      expect(canReadIpas(viewing(right))).toBe(true);
      expect(isViewOnlyIpas(viewing(right))).toBe(true);
    }
    expect(isViewOnlyIpas(getPermissionContext({ id: "u1", accessRights: { finance: "full" } }))).toBe(false);
    expect(isViewOnlyIpas(getPermissionContext({ id: "u1" }))).toBe(false);
  });
});
