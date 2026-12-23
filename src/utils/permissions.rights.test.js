import { describe, expect, it } from "vitest"
import { MOCK } from "../../scripts/lib/mockCast.mjs"
import { getFilteredNavigationGroups, getFilteredQuickActions } from "@/constants/navigation"
import { canReadSorRegister, canRegisterSor, getPermissionContext } from "./permissions"
import { tabsFor } from "./notificationMeta"

/** Old switch column -> the right that gives it, as the engine copies them (#1831). */
const RIGHT_OF = {
  has_sales_flow: "sales",
  has_retail_access: "retail",
  has_bug_report_access: "bug_reports",
  has_purchasing_flow: "purchasing",
  has_finance_flow: "finance",
  has_logistics_flow: "logistics",
  has_task_flow: "task_flow",
  can_manage_leaves: "leave_management",
  can_edit_sales_flows: "flow_editor",
  is_hr: "hr",
  is_super_admin: "super_admin",
}

const person = (spec) => ({
  id: "p1",
  department: spec.department,
  subDepartment: spec.sub_department ?? null,
  isHead: !!spec.is_head,
})
const bySwitches = (spec) => ({
  ...person(spec),
  ...Object.fromEntries(Object.keys(RIGHT_OF).map((column) => [column, !!spec[column]])),
})
// No switch at all, so every answer has to come from the rights.
const byRights = (spec) => ({
  ...person(spec),
  accessRights: Object.fromEntries(
    Object.entries(RIGHT_OF)
      .filter(([column]) => spec[column])
      .map(([, right]) => [right, "full"]),
  ),
})

const menus = (user) => ({
  navigation: getFilteredNavigationGroups(user).map((g) => [g.key, g.links.map((l) => l.link)]),
  quickActions: getFilteredQuickActions(user).map((g) => [g.category, g.items.map((i) => i.label)]),
})
const answers = (user) => {
  const { user: _user, ...context } = getPermissionContext(user)
  return context
}

describe("rights give what the old switches gave (#1839)", () => {
  it.each(Object.entries(MOCK))("%s: same menus, quick actions and permissions", (_key, spec) => {
    expect(menus(byRights(spec))).toEqual(menus(bySwitches(spec)))
    expect(answers(byRights(spec))).toEqual(answers(bySwitches(spec)))
  })

  it("the rights answer even where a switch says otherwise", () => {
    const ctx = getPermissionContext({ accessRights: {}, has_purchasing_flow: true, isSuperAdmin: true })
    expect(ctx.hasPurchasingFlow).toBe(false)
    expect(ctx.isSuperAdmin).toBe(false)
  })

  it.each([
    ["sales", "hasSalesFlow", "canViewSales"],
    ["purchasing", "hasPurchasingFlow", "canViewPurchasing"],
    ["finance", "hasFinanceFlow", "canViewFinance"],
  ])("%s: View only is seen but is not Full access", (right, full, view) => {
    const ctx = getPermissionContext({ accessRights: { [right]: "view" } })
    expect(ctx[full]).toBe(false)
    expect(ctx[view]).toBe(true)
    expect(getPermissionContext({ accessRights: { [right]: "full" } })[view]).toBe(true)
    expect(getPermissionContext({ accessRights: {} })[view]).toBe(false)
  })

  // my_access() failed, or the profile was cached by the previous version.
  it.each([undefined, null])("a profile with rights %s is answered from the switches", (accessRights) => {
    const ctx = getPermissionContext({ accessRights, hasSalesFlow: true, has_finance_flow: true, isHr: true })
    expect(ctx).toMatchObject({ hasSalesFlow: true, canViewFinance: true, isHr: true, isSuperAdmin: false })
  })
})

describe("View only on Sales (#1850)", () => {
  const viewer = { id: "p1", accessRights: { sales: "view" } }
  const full = { id: "p1", accessRights: { sales: "full" } }
  const quickActionIds = (user) => getFilteredQuickActions(user).flatMap((g) => g.items.map((i) => i.id))
  const links = (user) => getFilteredNavigationGroups(user).flatMap((g) => g.links.map((l) => l.link))

  it("opens the SOR register without registering", () => {
    expect(canReadSorRegister(getPermissionContext(viewer))).toBe(true)
    expect(canRegisterSor(getPermissionContext(viewer))).toBe(false)
    expect(canRegisterSor(getPermissionContext(full))).toBe(true)
  })

  it.each(["purchasing", "hr", "super_admin"])("Full %s still registers", (right) => {
    expect(canRegisterSor(getPermissionContext({ accessRights: { sales: "view", [right]: "full" } }))).toBe(true)
  })

  // Everyone has the entry (#1618). Without the releases view it opens their own page, so other
  // people's pay still needs Full access.
  it("opens only their own commission page, and has no Register SOR quick action", () => {
    expect(links(viewer)).toContain("/sors/commission")
    expect(getPermissionContext(viewer).canSeeCommissionReleases).toBe(false)
    expect(quickActionIds(viewer)).not.toContain("sor")
    expect(quickActionIds(full)).toContain("sor")
  })
})

describe("the bell for View only on Sales (#1850)", () => {
  it("shows the SORS and Purchasing tabs", () => {
    const tabs = tabsFor(getPermissionContext({ accessRights: { sales: "view" } })).map((t) => t.value)
    expect(tabs).toEqual(expect.arrayContaining(["SORS", "PURCHASING"]))
  })
})

// #1854: facilities came after the old switches, so it has none to fall back on.
describe("the Facilities right", () => {
  it("is what my_access() says, and nothing else", () => {
    expect(getPermissionContext({ accessRights: { facilities: "full" } }).isFacilities).toBe(true);
    expect(getPermissionContext({ accessRights: {}, isSuperAdmin: true }).isFacilities).toBe(false);
  });

  it("answers no, without throwing, for a profile with no rights loaded", () => {
    expect(getPermissionContext({ is_super_admin: true }).isFacilities).toBe(false);
    expect(getPermissionContext(null).isFacilities).toBe(false);
  });
});
