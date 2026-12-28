import { inWindow, scrollTo } from "../screen.mjs"
import { at, db, put, remove, seed } from "../seed.mjs"

const action = { label: "Open Retail", to: "/retail" }

/** Made-up marketplace orders, newest first: Odoo number, shop, ID, buyer, who sold it, days ago, Order Amount, fee, income. */
const ORDERS = [
  ["S91012", "Shopee", "2612SAMPLE12", "Sample Buyer Lito", "Ana Demo", 1, 1500, 180, 1290],
  ["S91011", "Lazada", "9000000000000011", "Sample Buyer Mia", "Hugo Demo", 2, 2400, 260, 2100],
  ["S91010", "Shopee", "2612SAMPLE10", "Sample Buyer Nena", "Ana Demo", 4, 900, 110, 770],
  ["S91009", "Shopee", "2612SAMPLE09", "Sample Buyer Oscar", "Hugo Demo", 9, 3200, 390, 2750],
  ["S91008", "Lazada", "9000000000000008", "Sample Buyer Pia", "Ana Demo", 33, 1800, 210, 1560],
  ["S91007", "Shopee", "2611SAMPLE07", "Sample Buyer Rico", "Ana Demo", 36, 2100, 250, 1800],
  ["S91006", "Shopee", "2611SAMPLE06", "Sample Buyer Sol", "Hugo Demo", 41, 1200, 140, 1030],
  ["S91005", "Lazada", "9000000000000005", "Sample Buyer Tess", "Hugo Demo", 47, 2600, 300, 2250],
  ["S91004", "Shopee", "2610SAMPLE04", "Sample Buyer Uly", "Ana Demo", 66, 1700, 200, 1450],
  ["S91003", "Shopee", "2609SAMPLE03", "Sample Buyer Vic", "Ana Demo", 120, 1900, 230, 1620],
]
const NAMES = { Shopee: "Shopee Sample Shop", Lazada: "Lazada Sample Shop" }
/** Puts one order in, as the ERP copies it from Odoo. */
export const add = ([number, shop, order, buyer, sold, days, amount, fee, income]) =>
  db((c) =>
    c.query(
      `insert into retail_orders (odoo_so_number, odoo_so_id, marketplace, partner_name, buyer_name, odoo_salesperson_name, amount, ordered_at, odoo_state, marketplace_order_id, marketplace_fee, order_income)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'sale', $9, $10, $11)`,
      [number, Number(number.slice(1)), shop, NAMES[shop], buyer, sold, amount, at(-days, 10, 20), order, fee, income],
    ),
  )
/** The sample orders again, with some of them changed: `{ S91010: { order_income: null } }`. */
export const orders = async (changes = {}) => {
  await remove("retail_orders where true")
  for (const order of ORDERS) await add(order)
  for (const [number, set] of Object.entries(changes))
    for (const [column, value] of Object.entries(set)) await put(`retail_orders set ${column} = $1 where odoo_so_number = $2`, [value, number])
}

/** Gives Ana the Retail access for the time of a recording, or takes it back. */
export const access = (on) =>
  db(async (c) => {
    const who = "(select id from employees where email = 'ana@demo.local')", group = "(select id from access_groups where key = 'retail')"
    await c.query(on ? `insert into access_group_members (group_id, employee_id) select ${group}, ${who} on conflict do nothing` : `delete from access_group_members where group_id = ${group} and employee_id = ${who}`)
  })

/** Dots in place of every amount while a screen is kept, then the page gets its own words back. */
const withoutAmounts = async (page, keep) => {
  await page.evaluate(() => {
    const amount = /[₱]\s?\d[\d,]*(?:\.\d+)?[KkM]?|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d+K\b/g
    const kept = (globalThis.keptWords = [])
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      const hidden = node.nodeValue.replace(amount, (found) => found.replace(/\d/g, "•"))
      if (hidden !== node.nodeValue) {
        kept.push([node, node.nodeValue])
        node.nodeValue = hidden
      }
    }
  })
  await keep()
  await page.evaluate(() => globalThis.keptWords.forEach(([node, words]) => (node.nodeValue = words)))
}
const finished = (tutorials) =>
  Object.fromEntries(
    Object.entries(tutorials).map(([id, { record, ...rest }]) => [
      id,
      {
        ...rest,
        async record({ shot, ...tools }) {
          await access(true)
          try {
            await record({ ...tools, shot: (page, name) => withoutAmounts(page, () => shot(page, name)) })
          } finally {
            await access(false)
          }
        },
      },
    ]),
  )

const mark = (target, name) => target.evaluate((el, c) => el.classList.add(c), name)
/** Something on the page, brought to `place` of the way down the phone, and given a name. */
const bring = async (page, target, place, name) => {
  if (name) await mark(target, name)
  await scrollTo(target, place)
  await page.waitForTimeout(400)
}
/** One order's card in an open list, `last` for the one at the bottom of the page. */
const card = (page, number, which = "last") => page.locator("tr", { hasText: number })[which]()
/** Opens the list of one salesperson under Missing / Suspect income. */
const chase = async (page, name = "Ana Demo") => {
  await page.getByRole("button", { name: new RegExp(name) }).last().click()
  await page.waitForTimeout(500)
}
const monthOf = (page, shop, n = 0) => page.getByRole("button", { name: new RegExp(`20\\d\\d.*${shop}`, "i") }).nth(n)
/** The Retail page of one person. */
const retail = async (open, who = "ana") => {
  const page = await open(who, "/retail", "Marketplace breakdown")
  await page.waitForTimeout(1200)
  return page
}

export default {
  async seed() {
    await seed()
    await orders()
  },
  tutorials: finished({
    "help-retail-report": {
      number: "17.1",
      title: "How do I read the Retail report?",
      level: "basic",
      action,
      steps: [
        "Retail shows the orders from Shopee and Lazada. They come from Odoo, so you can't change them here.",
        "Order Income is what Shopee or Lazada really paid out, after their fees.",
        "Orders is how many sales there were in the dates you picked.",
        "Marketplace breakdown compares Shopee with Lazada.",
        "Under Orders by month, press a month to see its orders.",
        "On a computer, you also see the Marketplace Fee, the salesperson and the date of each order.",
      ],
      lines: [
        { text: "Retail shows what we sold on Shopee and Lazada.", do: [{ show: "top" }] },
        { text: "Order Income is what they really paid out, after their fees.", do: [{ ring: "css:.income", on: "Order", pad: 8 }] },
        { text: "Orders is how many sales there were. Here, for three months.", do: [{ ring: "css:.count", on: "many", pad: 8 }, { ring: "css:.range", on: "three", pad: 5 }] },
        { text: "Farther down, you can compare Shopee with Lazada.", do: [{ show: "shops", on: "down", look: "css:.shops" }, { ring: "css:.shops", on: "compare", pad: 5 }] },
        { text: "To see the orders, tap a month. Each one shows its buyer and its income.", do: [{ show: "months", on: "orders", look: "css:.month" }, { tap: "css:.month", then: "open", on: "month", look: "css:.order" }, { ring: "css:.order", on: "buyer", pad: 4 }] },
        { text: "To see each order's fee too, open Retail on a computer.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await orders()
        const page = await retail(open)
        await mark(page.getByRole("combobox").first(), "range")
        await mark(page.getByText("Order Income", { exact: true }).first().locator("xpath=.."), "income")
        await mark(page.getByText("Orders", { exact: true }).first().locator("xpath=.."), "count")
        await shot(page, "top")
        await bring(page, page.getByRole("table").first(), 0.35, "shops")
        await shot(page, "shops")
        await bring(page, monthOf(page, "Shopee"), 0.35, "month")
        await shot(page, "months")
        await monthOf(page, "Shopee").click()
        await page.waitForTimeout(500)
        await mark(card(page, "S91012"), "order")
        await shot(page, "open")
      },
    },
    "help-retail-find-order": {
      number: "17.2",
      title: "How do I pick the dates, or find one order?",
      level: "basic",
      action,
      steps: [
        "Press 3 months at the top to pick another time: 30 days, This year, All time or Custom.",
        "With Custom, set the From date and the To date.",
        "To find one order, paste its Marketplace Order ID in the search box. That is its number in Shopee or Lazada.",
        "The search looks at every date, not only the dates you picked.",
        "Press Filters to see only one marketplace, one salesperson, one shop or one income status.",
      ],
      lines: [
        { text: "Retail starts with three months. For other dates, tap here.", do: [{ show: "top" }, { tap: "css:.range", then: "choices", on: "tap", look: "Custom" }] },
        { text: "Pick This year, for example. Or tap Custom, and set your own dates.", do: [{ ring: "This year", on: "year", pad: 3 }, { tap: "Custom", then: "custom", on: "Custom", look: "css:.dates" }, { ring: "css:.dates", on: "own", pad: 6 }] },
        { text: "Looking for one order? Copy its number from Shopee or Lazada, and paste it here.", do: [{ show: "searched", on: "paste", look: "css:.search" }, { ring: "css:.search", on: "here", pad: 5 }] },
        { text: "The search looks at every date, so it finds old orders too.", do: [{ show: "found", on: "every", look: "css:.found" }, { ring: "css:.found", on: "old", pad: 4 }] },
        { text: "With Filters, you see only one salesperson, or only one shop.", pause: 1, do: [{ show: "clear", on: "With", look: "css:.filters" }, { tap: "css:.filters", then: "filters", on: "Filters", look: ["css:.f0", "css:.f3"] }, { ring: ["css:.f0", "css:.f3"], on: "salesperson", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await orders()
        const page = await retail(open)
        const range = page.getByRole("combobox").first()
        const search = page.getByPlaceholder(/Search Marketplace/)
        await mark(range, "range")
        await mark(search.locator("xpath=.."), "search")
        await mark(page.getByRole("button", { name: "Filters" }), "filters")
        await shot(page, "top")
        await range.click()
        await page.waitForTimeout(400)
        await shot(page, "choices")
        await page.getByRole("option", { name: "Custom" }).click()
        await page.getByLabel("From date").fill(at(-150).slice(0, 10))
        await page.getByLabel("To date").fill(at(-100).slice(0, 10))
        await page.waitForTimeout(500)
        await mark(page.getByLabel("From date").locator("xpath=ancestor::div[contains(@class,'flex-wrap')][1]"), "dates")
        await shot(page, "custom")
        await range.click()
        await page.getByRole("option", { name: "3 months" }).click()
        await search.fill("2609SAMPLE03")
        await page.waitForTimeout(700)
        await shot(page, "searched")
        await bring(page, card(page, "S91003"), 0.4, "found")
        await shot(page, "found")
        await search.fill("")
        await page.evaluate(() => document.querySelectorAll("*").forEach((el) => (el.scrollTop = 0)))
        await page.waitForTimeout(500)
        await shot(page, "clear")
        await page.getByRole("button", { name: "Filters" }).click()
        await page.waitForTimeout(600)
        const boxes = page.locator("[data-radix-popper-content-wrapper], [role=dialog]").last().getByRole("combobox")
        const last = (await boxes.count()) - 1
        for (const n of [0, last]) await mark(boxes.nth(n), n ? "f3" : "f0")
        await shot(page, "filters")
      },
    },
    "help-retail-income-note": {
      number: "17.3",
      title: "How do I write the Income Note in Odoo?",
      level: "everyday",
      action,
      steps: [
        "Open the order in Odoo and add a To-Do. Its text is the Income Note.",
        "Write each of these on its own line: NAME, ORDER ID, FEE and ORDER INCOME, with a colon and then your answer.",
        "Copy the order ID, the fee and the income from the order in Shopee or Lazada. Never work them out yourself.",
        "Write only the number after FEE and ORDER INCOME.",
        "Save it. In about 5 minutes, the order in Retail says OK, and its income counts.",
      ],
      lines: [
        { text: "This order has no income yet. You tell the ERP with an Income Note.", do: [{ show: "missing" }, { ring: "css:.badge", on: "income", pad: 5 }] },
        { text: "You write it in Odoo. Open the order there, and add a To-Do.", do: [{ ring: "css:.odoo", on: "Open", pad: 6 }] },
        { text: "Write the buyer's name, the order ID, the fee, and the order income. Each one gets its own line.", do: [{ rows: [["NAME: Sample Buyer Nena"], ["ORDER ID: 2612SAMPLE10"], ["FEE: 110"], ["ORDER INCOME: 770"]], on: "Write", says: ["name", "ID", "fee", "income"] }] },
        { text: "Copy the numbers from Shopee or Lazada, and use the same words as in this sample.", do: [{ rows: [["NAME: Sample Buyer Nena"], ["ORDER ID: 2612SAMPLE10"], ["FEE: 110"], ["ORDER INCOME: 770"]], on: "Copy", says: ["Copy", "Copy", "Copy", "Copy"] }] },
        { text: "Save it. In about five minutes, the order says OK here, and its income counts.", pause: 1, do: [{ show: "ok", on: "five", look: "css:.order" }, { ring: "css:.badge", on: "OK", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await orders({ S91010: { order_income: null, marketplace_fee: null, marketplace_order_id: null, buyer_name: null } })
        const page = await retail(open)
        await chase(page)
        await mark(card(page, "S91010").getByText("Missing", { exact: true }), "badge")
        await bring(page, card(page, "S91010"), 0.5, "order")
        await mark(card(page, "S91010").getByRole("link"), "odoo")
        await shot(page, "missing")
        await orders()
        const after = await retail(open)
        await monthOf(after, "Shopee").click()
        await after.waitForTimeout(500)
        await mark(card(after, "S91010").getByText("OK", { exact: true }), "badge")
        await bring(after, card(after, "S91010"), 0.5, "order")
        await shot(after, "ok")
      },
    },
  }),
}
