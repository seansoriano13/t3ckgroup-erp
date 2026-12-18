import { describe, it, expect } from "vitest"
import {
  isCountedOrder,
  monthKey,
  rangeBounds,
  ordersInRange,
  summarize,
  marketplaceBreakdown,
  incomeStatus,
  monthOverMonth,
  monthlySeries,
  monthMarketplaceGroups,
  chaseList,
  isBackwardsRange,
} from "./retailReport"
// The filter step (#454).
import { DEFAULT_RETAIL_FILTERS, applyFilters, filterOptions, hasActiveFilters, isSearching } from "./retailReport"

// Local-time dates, so the assertions hold in any timezone the suite runs in.
const at = (y, m, d) => new Date(y, m - 1, d, 12).toISOString()

const order = (overrides = {}) => ({
  marketplace: "Shopee",
  amount: 100,
  order_income: 100,
  marketplace_fee: null,
  ordered_at: at(2026, 9, 10),
  odoo_state: "sale",
  is_excluded: false,
  ...overrides,
})

const NOW = new Date(2026, 8, 29, 12) // 29 Sep 2026

describe("isCountedOrder", () => {
  it("counts a confirmed or done order, and one whose Odoo state is not known yet", () => {
    expect(isCountedOrder(order({ odoo_state: "sale" }))).toBe(true)
    expect(isCountedOrder(order({ odoo_state: "done" }))).toBe(true)
    expect(isCountedOrder(order({ odoo_state: null }))).toBe(true)
  })

  it("leaves out a quotation, a cancelled order and one dismissed in the old queue", () => {
    expect(isCountedOrder(order({ odoo_state: "draft" }))).toBe(false)
    expect(isCountedOrder(order({ odoo_state: "sent" }))).toBe(false)
    expect(isCountedOrder(order({ odoo_state: "cancel" }))).toBe(false)
    expect(isCountedOrder(order({ is_excluded: true }))).toBe(false)
  })
})

describe("rangeBounds + ordersInRange", () => {
  const orders = [
    order({ id: "old", ordered_at: at(2025, 12, 20) }),
    order({ id: "aug", ordered_at: at(2026, 8, 5) }),
    order({ id: "sep", ordered_at: at(2026, 9, 25) }),
    order({ id: "nodate", ordered_at: null }),
    order({ id: "cancelled", ordered_at: at(2026, 9, 25), odoo_state: "cancel" }),
  ]
  const ids = (list) => list.map((o) => o.id).sort()

  it("all time keeps every counted order, dated or not", () => {
    expect(ids(ordersInRange(orders, rangeBounds("all", NOW)))).toEqual(["aug", "nodate", "old", "sep"])
  })

  it("30 days reaches back 30 days from today", () => {
    expect(ids(ordersInRange(orders, rangeBounds("30d", NOW)))).toEqual(["sep"])
  })

  it("3 months is this calendar month and the two before it", () => {
    expect(ids(ordersInRange(orders, rangeBounds("3m", NOW)))).toEqual(["aug", "sep"])
  })

  it("this year starts on 1 January", () => {
    expect(ids(ordersInRange(orders, rangeBounds("year", NOW)))).toEqual(["aug", "sep"])
  })

  it("a custom range includes its whole last day", () => {
    const bounds = rangeBounds("custom", NOW, { from: "2026-08-05", to: "2026-08-05" })
    expect(ids(ordersInRange(orders, bounds))).toEqual(["aug"])
  })

  it("a half-typed custom range stays open on the missing side instead of throwing", () => {
    expect(rangeBounds("custom", NOW, { from: "2026-08-01", to: "" }).to).toBeNull()
    expect(rangeBounds("custom", NOW, { from: "not a date" }).from).toBeNull()
  })
})

describe("incomeStatus", () => {
  it("is OK when income equals the Order Amount", () => {
    expect(incomeStatus(order({ amount: 100, order_income: 100 }))).toBe("ok")
  })

  it("is Suspect when income exceeds the Order Amount", () => {
    expect(incomeStatus(order({ amount: 100, order_income: 101 }))).toBe("suspect")
  })

  it("is Suspect when the fee reaches the Order Amount", () => {
    expect(incomeStatus(order({ amount: 100, marketplace_fee: 100, order_income: 50 }))).toBe("suspect")
  })

  it("is OK for a zero-amount order with no fee and no income", () => {
    expect(incomeStatus(order({ amount: 0, marketplace_fee: 0, order_income: 0 }))).toBe("ok")
  })

  it("is still Suspect when a zero-amount order carries a fee", () => {
    expect(incomeStatus(order({ amount: 0, marketplace_fee: 5, order_income: 0 }))).toBe("suspect")
  })

  it("does not flag fee + income differing from the Order Amount alone", () => {
    expect(incomeStatus(order({ amount: 100, marketplace_fee: 10, order_income: 70 }))).toBe("ok")
  })

  it("is Missing without an Order Income", () => {
    expect(incomeStatus(order({ order_income: null }))).toBe("missing")
    expect(incomeStatus(order({ order_income: undefined }))).toBe("missing")
  })

  it("reads numeric strings, as Postgres numeric arrives", () => {
    expect(incomeStatus(order({ amount: "100.00", order_income: "99.50" }))).toBe("ok")
  })
})

describe("summarize", () => {
  it("totals Order Income over OK orders only, but counts every order", () => {
    const s = summarize([
      order({ amount: 100, order_income: 90 }),
      order({ amount: 300, order_income: 210 }),
      order({ amount: 500, order_income: null }),
      order({ amount: 400, order_income: 450 }),
    ])
    expect(s).toMatchObject({ total: 300, count: 4, average: 150 })
  })

  it("totals the Order Amount of Missing and Suspect orders", () => {
    const s = summarize([
      order({ amount: 500, order_income: null }),
      order({ amount: 250, order_income: null }),
      order({ amount: 400, order_income: 450 }),
      order({ amount: 100, marketplace_fee: 100, order_income: 10 }),
    ])
    expect(s).toMatchObject({ missingCount: 2, missingAmount: 750, suspectCount: 2, suspectAmount: 500 })
  })

  it("has no average for no orders", () => {
    expect(summarize([])).toEqual({
      total: 0,
      count: 0,
      average: 0,
      missingCount: 0,
      missingAmount: 0,
      suspectCount: 0,
      suspectAmount: 0,
    })
  })

  it("leaves a cancelled order out once ordersInRange has filtered it", () => {
    const counted = ordersInRange([order({ odoo_state: "cancel", order_income: null }), order()], {})
    expect(summarize(counted).count).toBe(1)
  })
})

describe("marketplaceBreakdown", () => {
  const row = (rows, marketplace) => rows.find((r) => r.marketplace === marketplace)

  it("gives one row per Marketplace, A-Z, with income, count, average, fees, fee rate and Missing", () => {
    const rows = marketplaceBreakdown([
      order({ marketplace: "Shopee", amount: 1000, marketplace_fee: 100, order_income: 900 }),
      order({ marketplace: "Shopee", amount: 1000, marketplace_fee: 50, order_income: 950 }),
      order({ marketplace: "Shopee", amount: 800, marketplace_fee: null, order_income: null }),
      order({ marketplace: "Lazada", amount: 500, marketplace_fee: 25, order_income: 475 }),
    ])
    expect(rows.map((r) => r.marketplace)).toEqual(["Lazada", "Shopee"])
    expect(row(rows, "Shopee")).toEqual({
      marketplace: "Shopee",
      orderIncome: 1850,
      orderCount: 3,
      averageIncome: 925,
      totalFees: 150,
      feeRate: 150 / 2000,
      missingCount: 1,
    })
    expect(row(rows, "Lazada")).toMatchObject({ orderIncome: 475, orderCount: 1, totalFees: 25, feeRate: 25 / 500, missingCount: 0 })
  })

  it("rolls two Shopee Storefronts into one Shopee row", () => {
    const rows = marketplaceBreakdown([
      order({ marketplace: "Shopee", partner_name: "Shopee T3ck Outdoor", amount: 1000, order_income: 900, marketplace_fee: 100 }),
      order({ marketplace: "Shopee", partner_name: "Shopee Koveaprestige", amount: 2000, order_income: 1700, marketplace_fee: 300 }),
      order({ marketplace: "Lazada", partner_name: "Lazada T3ck Outdoor", amount: 400, order_income: 380, marketplace_fee: 20 }),
    ])
    expect(rows).toHaveLength(2)
    expect(row(rows, "Shopee")).toMatchObject({ orderIncome: 2600, orderCount: 2, totalFees: 400, feeRate: 400 / 3000 })
  })

  it("rates fees over only the OK orders that have both a fee and an income", () => {
    const [shopee] = marketplaceBreakdown([
      order({ amount: 1000, marketplace_fee: 100, order_income: 900 }),
      // OK, but no fee: its income counts toward Order Income, not toward the rate.
      order({ amount: 5000, marketplace_fee: null, order_income: 4000 }),
      // A fee with no income is Missing, so its fee counts nowhere.
      order({ amount: 700, marketplace_fee: 70, order_income: null }),
    ])
    expect(shopee.orderIncome).toBe(4900)
    expect(shopee.totalFees).toBe(100)
    expect(shopee.feeRate).toBe(100 / 1000)
  })

  it("has no fee rate when no order has both a fee and an income", () => {
    const rows = marketplaceBreakdown([
      order({ marketplace: "Lazada", amount: 500, marketplace_fee: null, order_income: 450 }),
      order({ marketplace: "Shopee", amount: 500, marketplace_fee: 50, order_income: null }),
    ])
    expect(row(rows, "Lazada")).toMatchObject({ orderIncome: 450, totalFees: null, feeRate: null })
    expect(row(rows, "Shopee")).toMatchObject({ orderIncome: 0, totalFees: null, feeRate: null })
  })

  it("has no Marketplace Fees total, not zero, when no OK order has a fee", () => {
    const [lazada] = marketplaceBreakdown([
      order({ marketplace: "Lazada", amount: 500, marketplace_fee: null, order_income: 450 }),
    ])
    expect(lazada.totalFees).toBeNull()
    // A fee of zero is still a fee.
    const [free] = marketplaceBreakdown([order({ marketplace_fee: 0, order_income: 90 })])
    expect(free.totalFees).toBe(0)
  })

  it("has no fee rate when fee and income are both zero, rather than NaN", () => {
    const [shopee] = marketplaceBreakdown([order({ amount: 100, marketplace_fee: 0, order_income: 0 })])
    expect(shopee.feeRate).toBeNull()
  })

  it("counts income, average and fees over OK orders only, not Missing or Suspect ones", () => {
    const [shopee] = marketplaceBreakdown([
      order({ amount: 1000, marketplace_fee: 100, order_income: 900 }),
      order({ amount: 300, marketplace_fee: 30, order_income: 270 }),
      // Suspect: income above the Order Amount.
      order({ amount: 400, marketplace_fee: 40, order_income: 450 }),
      // Suspect: the fee eats the whole Order Amount.
      order({ amount: 100, marketplace_fee: 100, order_income: 10 }),
      // Missing.
      order({ amount: 500, marketplace_fee: null, order_income: null }),
    ])
    expect(shopee).toMatchObject({
      orderIncome: 1170,
      orderCount: 5,
      averageIncome: 585,
      totalFees: 130,
      feeRate: 130 / 1300,
      missingCount: 1,
    })
  })

  it("counts Missing orders per Marketplace", () => {
    const rows = marketplaceBreakdown([
      order({ marketplace: "Shopee", order_income: null }),
      order({ marketplace: "Shopee", order_income: null }),
      order({ marketplace: "Shopee" }),
      order({ marketplace: "Lazada", order_income: null }),
      order({ marketplace: "Lazada" }),
    ])
    expect(row(rows, "Shopee").missingCount).toBe(2)
    expect(row(rows, "Lazada").missingCount).toBe(1)
  })

  it("keeps a Marketplace whose orders are all Missing, with no average to show", () => {
    const [lazada] = marketplaceBreakdown([order({ marketplace: "Lazada", amount: 500, order_income: null })])
    expect(lazada).toMatchObject({ orderIncome: 0, orderCount: 1, averageIncome: null, missingCount: 1 })
  })

  it("files an order with no Marketplace under Other", () => {
    const rows = marketplaceBreakdown([order({ marketplace: null })])
    expect(rows.map((r) => r.marketplace)).toEqual(["Other"])
  })

  it("reads numeric strings, as Postgres numeric arrives", () => {
    const [shopee] = marketplaceBreakdown([
      order({ amount: "1000.00", marketplace_fee: "100.00", order_income: "900.00" }),
    ])
    expect(shopee).toMatchObject({ orderIncome: 900, totalFees: 100, feeRate: 0.1 })
  })

  it("is empty for no orders", () => {
    expect(marketplaceBreakdown([])).toEqual([])
  })

  it("follows the orders it is handed, so the date range and filters compose ahead of it", () => {
    const orders = [
      order({ id: "aug", ordered_at: at(2026, 8, 5), order_income: 100 }),
      order({ id: "sep", ordered_at: at(2026, 9, 25), order_income: 40 }),
    ]
    const inSep = ordersInRange(orders, rangeBounds("30d", NOW))
    expect(marketplaceBreakdown(inSep)[0]).toMatchObject({ orderIncome: 40, orderCount: 1 })
  })
})

describe("chaseList", () => {
  const missing = (overrides = {}) => order({ order_income: null, ...overrides })
  const suspect = (overrides = {}) => order({ amount: 100, order_income: 150, ...overrides })

  it("lists only Missing and Suspect orders, never an OK one", () => {
    const list = chaseList([
      order({ id: "ok", odoo_salesperson_name: "Rita" }),
      missing({ id: "missing", odoo_salesperson_name: "Rita" }),
      suspect({ id: "suspect", odoo_salesperson_name: "Rita" }),
    ])
    expect(list.groups).toHaveLength(1)
    expect(list.groups[0].orders.map((o) => o.id).sort()).toEqual(["missing", "suspect"])
  })

  it("groups by salesperson with a count and an Order Amount total per group", () => {
    const list = chaseList([
      missing({ odoo_salesperson_name: "Rita", amount: 1000 }),
      suspect({ odoo_salesperson_name: "Rita", amount: 200, order_income: 250 }),
      missing({ odoo_salesperson_name: "Ben", amount: 500 }),
    ])
    expect(list.groups.map(({ salesperson, count, orderAmount }) => ({ salesperson, count, orderAmount }))).toEqual([
      { salesperson: "Rita", count: 2, orderAmount: 1200 },
      { salesperson: "Ben", count: 1, orderAmount: 500 },
    ])
  })

  it("totals the whole list: every flagged order and every group's Order Amount", () => {
    const list = chaseList([
      missing({ odoo_salesperson_name: "Rita", amount: 1000 }),
      suspect({ odoo_salesperson_name: "Rita", amount: 200, order_income: 250 }),
      missing({ odoo_salesperson_name: "Ben", amount: 500 }),
      order({ odoo_salesperson_name: "Ben", amount: 9999, order_income: 9999 }),
    ])
    expect(list).toMatchObject({ count: 3, orderAmount: 1700 })
  })

  it("puts the biggest Order Amount first, ties A-Z", () => {
    const list = chaseList([
      missing({ odoo_salesperson_name: "Zed", amount: 300 }),
      missing({ odoo_salesperson_name: "Amy", amount: 300 }),
      missing({ odoo_salesperson_name: "Mia", amount: 900 }),
    ])
    expect(list.groups.map((g) => g.salesperson)).toEqual(["Mia", "Amy", "Zed"])
  })

  it("keeps orders with no salesperson in one group, always last", () => {
    const list = chaseList([
      missing({ odoo_salesperson_name: null, amount: 5000 }),
      missing({ odoo_salesperson_name: "", amount: 100 }),
      missing({ odoo_salesperson_name: "   ", amount: 100 }),
      missing({ odoo_salesperson_name: "Rita", amount: 50 }),
    ])
    expect(list.groups.map((g) => g.salesperson)).toEqual(["Rita", null])
    expect(list.groups[1]).toMatchObject({ count: 3, orderAmount: 5200 })
  })

  it("lists a group's orders newest first, undated last", () => {
    const list = chaseList([
      missing({ id: "undated", odoo_salesperson_name: "Rita", ordered_at: null }),
      missing({ id: "old", odoo_salesperson_name: "Rita", ordered_at: at(2026, 9, 1) }),
      missing({ id: "new", odoo_salesperson_name: "Rita", ordered_at: at(2026, 9, 20) }),
    ])
    expect(list.groups[0].orders.map((o) => o.id)).toEqual(["new", "old", "undated"])
  })

  it("reads numeric strings, as Postgres numeric arrives", () => {
    const list = chaseList([missing({ odoo_salesperson_name: "Rita", amount: "1200.50" })])
    expect(list.orderAmount).toBe(1200.5)
  })

  it("is empty when nothing needs chasing", () => {
    expect(chaseList([])).toMatchObject({ groups: [], count: 0, orderAmount: 0 })
    expect(chaseList([order()])).toMatchObject({ groups: [], count: 0, orderAmount: 0 })
  })

  it("follows the orders it is given, so a range or filter narrows it", () => {
    const orders = [
      missing({ id: "aug", odoo_salesperson_name: "Rita", ordered_at: at(2026, 8, 5) }),
      missing({ id: "sep", odoo_salesperson_name: "Rita", ordered_at: at(2026, 9, 25) }),
      missing({ id: "cancelled", odoo_salesperson_name: "Rita", ordered_at: at(2026, 9, 25), odoo_state: "cancel" }),
    ]
    const inRange = ordersInRange(orders, rangeBounds("30d", NOW))
    expect(chaseList(inRange).groups[0].orders.map((o) => o.id)).toEqual(["sep"])
    expect(chaseList(orders.filter((o) => o.marketplace === "Lazada"))).toMatchObject({ groups: [], count: 0, orderAmount: 0 })
  })
})

describe("monthOverMonth", () => {
  it("compares this month so far with the same days of the last, whatever else is on screen", () => {
    const orders = [
      order({ order_income: 600, amount: 700, ordered_at: at(2026, 9, 3) }),
      order({ order_income: 400, amount: 700, ordered_at: at(2026, 8, 2) }),
      order({ order_income: 999, amount: 999, ordered_at: at(2026, 8, 31) }),
      order({ order_income: 999, amount: 999, ordered_at: at(2026, 7, 2) }),
      order({ order_income: null, amount: 5000, ordered_at: at(2026, 9, 4) }),
      order({ order_income: 999, amount: 999, ordered_at: at(2026, 9, 3), odoo_state: "cancel" }),
    ]
    const { thisMonth, lastMonth, deltaPct } = monthOverMonth(orders, NOW)
    expect(thisMonth).toBe(600)
    expect(lastMonth).toBe(400)
    expect(deltaPct).toBe(50)
  })

  it("has no percentage when last month had no sales", () => {
    expect(monthOverMonth([order({ ordered_at: at(2026, 9, 3) })], NOW).deltaPct).toBeNull()
  })
})

describe("monthlySeries", () => {
  it("stacks marketplaces per month, oldest first, and fills a quiet month with zero", () => {
    const { rows, marketplaces } = monthlySeries([
      order({ marketplace: "Shopee", amount: 100, order_income: 100, ordered_at: at(2026, 7, 5) }),
      order({ marketplace: "Lazada", amount: 50, order_income: 50, ordered_at: at(2026, 7, 6) }),
      order({ marketplace: "Shopee", amount: 300, order_income: 300, ordered_at: at(2026, 9, 5) }),
    ])
    expect(marketplaces).toEqual(["Lazada", "Shopee"])
    expect(rows.map((r) => r.key)).toEqual(["2026-07", "2026-08", "2026-09"])
    expect(rows[0]).toMatchObject({ Shopee: 100, Lazada: 50, total: 150 })
    expect(rows[1].total).toBe(0)
    expect(rows[2]).toMatchObject({ Shopee: 300, total: 300 })
  })

  it("crosses a year boundary without skipping December", () => {
    const { rows } = monthlySeries([
      order({ ordered_at: at(2025, 12, 5) }),
      order({ ordered_at: at(2026, 2, 5) }),
    ])
    expect(rows.map((r) => r.key)).toEqual(["2025-12", "2026-01", "2026-02"])
  })

  it("is empty for no orders", () => {
    expect(monthlySeries([])).toEqual({ rows: [], marketplaces: [] })
  })
})

describe("monthMarketplaceGroups", () => {
  it("orders months newest first (not alphabetically) and marketplaces A–Z", () => {
    const groups = monthMarketplaceGroups([
      order({ marketplace: "Shopee", ordered_at: at(2026, 8, 5) }),
      order({ marketplace: "Shopee", ordered_at: at(2026, 12, 5) }),
      order({ marketplace: "Lazada", ordered_at: at(2026, 12, 6) }),
    ])
    expect(groups.map((g) => `${g.monthKey}/${g.marketplace}`)).toEqual([
      "2026-12/Lazada",
      "2026-12/Shopee",
      "2026-08/Shopee",
    ])
  })

  it("puts undated orders in a trailing Unknown group and sorts orders newest first", () => {
    const groups = monthMarketplaceGroups([
      order({ id: "a", ordered_at: null }),
      order({ id: "b", ordered_at: at(2026, 9, 1) }),
      order({ id: "c", ordered_at: at(2026, 9, 20) }),
    ])
    expect(groups[groups.length - 1].month).toBe("Unknown")
    expect(groups[0].orders.map((o) => o.id)).toEqual(["c", "b"])
    expect(groups[0].total).toBe(200)
  })
})

describe("monthKey", () => {
  it("is null for a missing or bad date", () => {
    expect(monthKey(null)).toBeNull()
    expect(monthKey("nope")).toBeNull()
  })
})

describe("applyFilters", () => {
  const orders = [
    order({
      id: "shopee-ok",
      marketplace: "Shopee",
      partner_name: "Shopee T3ck Outdoor",
      odoo_salesperson_name: "Kyla Millan",
      marketplace_order_id: "2609020BTB5E8F",
      amount: 100,
      order_income: 90,
      ordered_at: at(2026, 9, 10),
    }),
    order({
      id: "shopee-missing",
      marketplace: "Shopee",
      partner_name: "Shopee Koveaprestige",
      odoo_salesperson_name: "Shara Cadiz",
      marketplace_order_id: "2609020ZZ1Q9XA",
      amount: 200,
      order_income: null,
      ordered_at: at(2026, 9, 12),
    }),
    order({
      id: "lazada-suspect",
      marketplace: "Lazada",
      partner_name: "Lazada T3ck Outdoor",
      odoo_salesperson_name: "Kyla Millan",
      marketplace_order_id: "7700123456",
      amount: 100,
      order_income: 150,
      ordered_at: at(2026, 8, 5),
    }),
    order({
      id: "lazada-old",
      marketplace: "Lazada",
      partner_name: "Lazada T3ck Outdoor",
      odoo_salesperson_name: null,
      marketplace_order_id: null,
      amount: 300,
      order_income: 280,
      ordered_at: at(2025, 3, 3),
    }),
    order({
      id: "cancelled",
      marketplace: "Shopee",
      partner_name: "Shopee T3ck Outdoor",
      odoo_salesperson_name: "Kyla Millan",
      marketplace_order_id: "2609020CCC0000",
      odoo_state: "cancel",
      ordered_at: at(2026, 9, 10),
    }),
  ]
  const ids = (list) => list.map((o) => o.id).sort()
  const everyCountedId = ["lazada-old", "lazada-suspect", "shopee-missing", "shopee-ok"]
  const withFilters = (filters, bounds, list = orders) =>
    applyFilters(list, { ...DEFAULT_RETAIL_FILTERS, ...filters }, bounds)

  it("with no filter set keeps every counted order, and still drops a cancelled one", () => {
    expect(ids(applyFilters(orders))).toEqual(everyCountedId)
    expect(ids(withFilters({}))).toEqual(everyCountedId)
  })

  it("filters on Marketplace alone", () => {
    expect(ids(withFilters({ marketplace: "Lazada" }))).toEqual(["lazada-old", "lazada-suspect"])
  })

  it("filters on Storefront alone, so two Shopee shops can be told apart", () => {
    expect(ids(withFilters({ storefront: "Shopee Koveaprestige" }))).toEqual(["shopee-missing"])
    expect(ids(withFilters({ storefront: "Shopee T3ck Outdoor" }))).toEqual(["shopee-ok"])
  })

  it("filters on salesperson alone", () => {
    expect(ids(withFilters({ salesperson: "Kyla Millan" }))).toEqual(["lazada-suspect", "shopee-ok"])
  })

  it("filters on an order with no salesperson, Marketplace or Storefront through the label the options give it", () => {
    const bare = [order({ id: "bare", marketplace: null, partner_name: null, odoo_salesperson_name: null })]
    const { marketplace, storefront, salesperson } = filterOptions(bare)
    expect(ids(withFilters({ marketplace: marketplace[0] }, {}, bare))).toEqual(["bare"])
    expect(ids(withFilters({ storefront: storefront[0] }, {}, bare))).toEqual(["bare"])
    expect(ids(withFilters({ salesperson: salesperson[0] }, {}, bare))).toEqual(["bare"])
  })

  it("filters on income status alone", () => {
    expect(ids(withFilters({ status: "ok" }))).toEqual(["lazada-old", "shopee-ok"])
    expect(ids(withFilters({ status: "missing" }))).toEqual(["shopee-missing"])
    expect(ids(withFilters({ status: "suspect" }))).toEqual(["lazada-suspect"])
  })

  it("finds an order by its Marketplace Order ID, whole or in part, in any case", () => {
    expect(ids(withFilters({ search: "2609020BTB5E8F" }))).toEqual(["shopee-ok"])
    expect(ids(withFilters({ search: "  2609020btb5e8f " }))).toEqual(["shopee-ok"])
    expect(ids(withFilters({ search: "770012" }))).toEqual(["lazada-suspect"])
    expect(ids(withFilters({ search: "2609020" }))).toEqual(["shopee-missing", "shopee-ok"])
    expect(withFilters({ search: "no such id" })).toEqual([])
  })

  it("does not find a cancelled order, or match an order that has no Marketplace Order ID", () => {
    expect(withFilters({ search: "2609020CCC0000" })).toEqual([])
    expect(withFilters({ search: "null" })).toEqual([])
  })

  it("combines every filter: an order must pass all of them", () => {
    expect(ids(withFilters({ marketplace: "Lazada", salesperson: "Kyla Millan" }))).toEqual(["lazada-suspect"])
    expect(ids(withFilters({ marketplace: "Lazada", salesperson: "Kyla Millan", status: "ok" }))).toEqual([])
    expect(ids(withFilters({ marketplace: "Shopee", status: "missing", search: "ZZ1Q9X" }))).toEqual([
      "shopee-missing",
    ])
    expect(withFilters({ marketplace: "Lazada", search: "2609020BTB5E8F" })).toEqual([])
  })

  it("applies the date range together with a filter", () => {
    expect(ids(withFilters({}, rangeBounds("30d", NOW)))).toEqual(["shopee-missing", "shopee-ok"])
    expect(ids(withFilters({ marketplace: "Lazada" }, rangeBounds("30d", NOW)))).toEqual([])
    expect(ids(withFilters({ marketplace: "Lazada" }, rangeBounds("year", NOW)))).toEqual(["lazada-suspect"])
    expect(ids(withFilters({ marketplace: "Lazada" }, rangeBounds("all", NOW)))).toEqual([
      "lazada-old",
      "lazada-suspect",
    ])
    expect(ids(withFilters({ salesperson: "Kyla Millan", status: "ok" }, rangeBounds("3m", NOW)))).toEqual([
      "shopee-ok",
    ])
    const sep12 = rangeBounds("custom", NOW, { from: "2026-09-12", to: "2026-09-12" })
    expect(ids(withFilters({ status: "missing" }, sep12))).toEqual(["shopee-missing"])
    expect(withFilters({ status: "ok" }, sep12)).toEqual([])
  })

  it("lets a search see past the date range, so an ID pasted from Shopee finds the order however old it is", () => {
    const thisMonth = rangeBounds("30d", NOW)
    const ancient = order({ id: "ancient", marketplace_order_id: "2301010OLDONE", ordered_at: at(2023, 1, 1) })
    expect(ids(withFilters({ search: "2301010OLDONE" }, thisMonth, [...orders, ancient]))).toEqual(["ancient"])
    // Every other filter still holds while searching.
    expect(withFilters({ search: "2609020BTB5E8F", status: "missing" }, thisMonth)).toEqual([])
    expect(withFilters({ search: "2609020BTB5E8F", marketplace: "Lazada" }, thisMonth)).toEqual([])
  })

  it("is the one step every figure reads from", () => {
    const lazada = withFilters({ marketplace: "Lazada" }, rangeBounds("all", NOW))
    expect(summarize(lazada)).toMatchObject({ total: 280, count: 2, suspectCount: 1, suspectAmount: 100 })
    expect(monthlySeries(lazada).marketplaces).toEqual(["Lazada"])
    expect(monthMarketplaceGroups(lazada).map((g) => g.marketplace)).toEqual(["Lazada", "Lazada"])
    expect(monthOverMonth(withFilters({ status: "ok" }), NOW).thisMonth).toBe(90)
  })
})

describe("hasActiveFilters", () => {
  it("knows when a search is on, so the report can set its date range aside", () => {
    expect(isSearching(DEFAULT_RETAIL_FILTERS)).toBe(false)
    expect(isSearching()).toBe(false)
    expect(isSearching({ search: "  " })).toBe(false)
    expect(isSearching({ search: " 2609 " })).toBe(true)
  })

  it("is false at rest, and true as soon as any filter or the search narrows the report", () => {
    expect(hasActiveFilters(DEFAULT_RETAIL_FILTERS)).toBe(false)
    expect(hasActiveFilters()).toBe(false)
    expect(hasActiveFilters({ ...DEFAULT_RETAIL_FILTERS, search: "   " })).toBe(false)
    for (const key of ["marketplace", "storefront", "salesperson", "status"]) {
      expect(hasActiveFilters({ ...DEFAULT_RETAIL_FILTERS, [key]: "x" })).toBe(true)
    }
    expect(hasActiveFilters({ ...DEFAULT_RETAIL_FILTERS, search: "2609" })).toBe(true)
  })
})

describe("filterOptions", () => {
  const orders = [
    order({ marketplace: "Shopee", partner_name: "Shopee T3ck Outdoor", odoo_salesperson_name: "Kyla Millan" }),
    order({ marketplace: "Shopee", partner_name: "Shopee Koveaprestige", odoo_salesperson_name: "Shara Cadiz" }),
    order({ marketplace: "Lazada", partner_name: "Lazada T3ck Outdoor", odoo_salesperson_name: "Kyla Millan" }),
    order({
      marketplace: "TikTok",
      partner_name: "TikTok Shop",
      odoo_salesperson_name: "Cancelled Only",
      odoo_state: "cancel",
    }),
  ]

  it("lists each Marketplace, Storefront and salesperson once, A-Z, from the orders that count", () => {
    expect(filterOptions(orders)).toEqual({
      marketplace: ["Lazada", "Shopee"],
      storefront: ["Lazada T3ck Outdoor", "Shopee Koveaprestige", "Shopee T3ck Outdoor"],
      salesperson: ["Kyla Millan", "Shara Cadiz"],
    })
  })

  it("offers only the Storefronts of the chosen Marketplace", () => {
    expect(filterOptions(orders, { marketplace: "Shopee" }).storefront).toEqual([
      "Shopee Koveaprestige",
      "Shopee T3ck Outdoor",
    ])
    expect(filterOptions(orders, { marketplace: "ALL" }).storefront).toHaveLength(3)
  })
})

describe("chaseList: shared Marketplace Order ID", () => {
  const shared = (id, number, overrides = {}) =>
    order({ id, odoo_so_number: number, marketplace_order_id: "2609180ABCDEFG", odoo_salesperson_name: "Rita", amount: 700, ...overrides })

  it("lists both OK orders of a pair, each naming the other, and counts them", () => {
    const list = chaseList([shared("a", "S00001"), shared("b", "S00002"), order({ id: "c", marketplace_order_id: "OTHER0001" })])
    expect(list.groups[0].orders.map((o) => o.id).sort()).toEqual(["a", "b"])
    expect(list.sharedWith.get("a")).toEqual(["S00002"])
    expect(list.sharedWith.get("b")).toEqual(["S00001"])
    expect(list).toMatchObject({ count: 2, orderAmount: 1400 })
  })

  it("matches the ID in any case and ignores blank IDs", () => {
    const list = chaseList([
      shared("a", "S00001"),
      shared("b", "S00002", { marketplace_order_id: "2609180abcdefg" }),
      order({ id: "x", marketplace_order_id: "" }),
      order({ id: "y", marketplace_order_id: null }),
    ])
    expect(list.count).toBe(2)
  })

  it("lists a Missing order once even when it shares an ID", () => {
    const list = chaseList([shared("a", "S00001", { order_income: null }), shared("b", "S00002")])
    expect(list.count).toBe(2)
    expect(list.groups[0].orders).toHaveLength(2)
  })

  it("does not pair an order with one that is not in the list given", () => {
    expect(chaseList([shared("a", "S00001")]).count).toBe(0)
  })

  it("finds a pair split by the range: the in-range order is listed and names its partner", () => {
    const inRange = [shared("a", "S00001")]
    const all = [shared("a", "S00001"), shared("b", "S00002", { ordered_at: "2026-08-31T10:00:00" })]
    const list = chaseList(inRange, all)
    expect(list.groups[0].orders.map((o) => o.id)).toEqual(["a"])
    expect(list.sharedWith.get("a")).toEqual(["S00002"])
    expect(list).toMatchObject({ count: 1, orderAmount: 700 })
  })

  it("does not pair with an order that is not counted", () => {
    const all = [shared("a", "S00001"), shared("b", "S00002", { is_excluded: true })]
    expect(chaseList([all[0]], all).count).toBe(0)
  })
})

describe("isBackwardsRange", () => {
  it("is true only when both dates are set and From is after To", () => {
    expect(isBackwardsRange({ from: "2026-09-10", to: "2026-09-01" })).toBe(true)
    expect(isBackwardsRange({ from: "2026-09-01", to: "2026-09-01" })).toBe(false)
    expect(isBackwardsRange({ from: "2026-09-10", to: "" })).toBe(false)
    expect(isBackwardsRange({})).toBe(false)
  })
})
