import { describe, expect, it } from "vitest"
import { MOCK } from "../../scripts/lib/mockCast.mjs"
import { getFilteredNavigationGroups, getFilteredQuickActions } from "@/constants/navigation"
import { canReadSorRegister, canRegisterSor, getPermissionContext } from "./permissions"
import { tabsFor } from "./notificationMeta"

const person = (spec) => ({
  id: "p1",
  department: spec.department,
  subDepartment: spec.sub_department ?? null,
  isHead: !!spec.is_head,
  accessRights: Object.fromEntries((spec.rights ?? []).map((right) => [right, "full"])),
})
const menus = (user) => ({
  navigation: getFilteredNavigationGroups(user).map((g) => [g.key, g.links.map((l) => l.link)]),
  quickActions: getFilteredQuickActions(user).map((g) => [g.category, g.items.map((i) => i.label)]),
})

describe("the rights alone decide (#1839, #1853)", () => {
  // The switches left `employees`; a row or saved profile that still carries one gives nothing.
  it.each(Object.entries(MOCK))("%s: an old switch adds nothing to their menus", (_key, spec) => {
    const everySwitch = { is_super_admin: true, isSuperAdmin: true, is_hr: true, has_purchasing_flow: true, hasFinanceFlow: true }
    expect(menus({ ...everySwitch, ...person(spec) })).toEqual(menus(person(spec)))
  })

  it("gives the mock Super Admin, purchaser and plain employee different menus", () => {
    const [boss, purchaser, plain] = ["super-admin", "purchaser", "plain"].map((key) => JSON.stringify(menus(person(MOCK[key]))))
    expect(new Set([boss, purchaser, plain]).size).toBe(3)
  })

  it.each([undefined, null, {}])("a profile with rights %s holds nothing", (accessRights) => {
    const ctx = getPermissionContext({ accessRights, hasSalesFlow: true, has_finance_flow: true, isHr: true })
    expect(ctx).toMatchObject({ hasSalesFlow: false, canViewFinance: false, isHr: false, isSuperAdmin: false })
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
