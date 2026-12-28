import { functions } from "../../release-reels/recorder.mjs"
import { inWindow, scrollTo, withNotice } from "../screen.mjs"
import { at, db, people, rpc } from "../seed.mjs"
import { ask, clean, dealRequest, itemsOf, LAST, mark, officeHours, openRequest, order, odoo, start, TAPE, toList } from "./purchase-requests.mjs"

const action = { label: "Open Canvasses", to: "/purchasing/canvasses" }
const request = { label: "Open Purchase Requests", to: "/purchasing" }
const [HARNESS, ANCHOR, HELMET] = ["Full body harness", "Anchor point", "Safety helmet"]
const [NORTH, BAY, HILL] = ["North Supply (sample)", "Bay Trading (sample)", "Hill Safety (sample)"]
/** What each made-up supplier asks for one piece. */
const PRICES = {
  [NORTH]: { [HARNESS]: 6200, [ANCHOR]: 5100, [HELMET]: 2300 },
  [BAY]: { [HARNESS]: 6900, [ANCHOR]: 5400, [HELMET]: 2150 },
  [HILL]: { [HARNESS]: 7300, [ANCHOR]: 5000, [HELMET]: 2600 },
}
const day = (days) => at(days).slice(0, 10)

/** A supplier on the Canvass of a request, with its prices, as Dan adds them. */
const supplier = async (id, name, { prices = PRICES[name], currency = "PHP", rate = null, until = 20, lead = "2 weeks" } = {}) => {
  const { supplier: made } = await rpc("dan", "canvass_add_supplier", { p_request_id: id, p_supplier: { supplier_name: name, currency, valid_until: day(until), lead_time: lead }, p_price: { comparison_rate: rate } })
  const items = await itemsOf(id)
  for (const [item, price] of Object.entries(prices)) await rpc("dan", "canvass_save_quote", { p_supplier_id: made.id, p_item_id: items[item], p_quote: { brand: "Sample" }, p_price: { unit_price: price } })
  return made.id
}
/** Who won what, and why. */
const wins = async (id, winners) => {
  const items = await itemsOf(id)
  await db(async (c) => {
    const { dan } = await people(c)
    for (const [item, who, reason] of winners) await c.query("insert into request_canvass_winners (item_id, supplier_id, reason, chosen_by, chosen_at) values ($1, $2, $3, $4, $5)", [items[item], who, reason, dan, at(-LAST, 14)])
  })
}
/** The request of Sample Tower with a Canvass of these suppliers, in office hours. */
const compared = async (names = [NORTH, BAY, HILL], options = {}) => {
  await clean()
  const id = await dealRequest("tower", { status: "to_purchase" })
  const who = {}
  for (const name of names) who[name] = await supplier(id, name, options[name])
  await dated()
  return { id, who }
}
const dated = async () => {
  await officeHours()
  await db((c) => c.query("alter table request_canvasses disable trigger user; update request_canvasses set created_at = now() - interval '2 days', updated_at = now() - interval '2 days'; alter table request_canvasses enable trigger user"))
}

/** The Canvass of a request on the screen. */
const canvass = async (open, who, id) => {
  const page = await openRequest(open, who, id)
  await inWindow(page).getByRole("button", { name: "Canvass", exact: true }).click()
  await page.getByTestId("canvass-grid").waitFor()
  await page.waitForTimeout(1200)
  return page
}
/** The grid moved sideways to a supplier (0 is the first), and `more` pixels into its column; and down to a line. */
const seek = async (page, n, { more = 0, line = null, place = 0.3 } = {}) => {
  if (line) await scrollTo(page.getByRole("rowheader", { name: line, exact: true }), place)
  else await page.getByTestId("canvass-scroller").evaluate((el) => (el.scrollTop = 0))
  await page.getByTestId("canvass-scroller").evaluate((el, x) => (el.scrollLeft = x), n * 272 + more)
  await page.waitForTimeout(400)
}
const cell = (page, supplierName, item) => page.getByRole("gridcell").filter({ has: page.locator(`[aria-label="Details, ${supplierName}, ${item}"], [aria-label="Quote, ${supplierName}, ${item}"], [aria-label="Unit price, ${supplierName}, ${item}"]`) })
const price = (page, supplierName, item) => page.getByLabel(`Unit price, ${supplierName}, ${item}`)
const gone = (page) => page.waitForTimeout(6500)

/**
 * Keeps a screen without its amounts (the recorder refuses them), with a dot for each digit, then gives them back. A
 * recording also forgets how far a strip was scrolled sideways, so its first thing is pushed out by that much instead.
 */
async function withoutAmounts(page, work) {
  await page.evaluate(() => {
    const amount = /(?:[₱€$]|USD|PHP)\s?\d[\d,]*(?:\.\d+)?|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g
    const dots = (text) => text.replace(amount, (found) => (/^USD 1$/.test(found) ? found : found.replace(/\d/g, "•")))
    const back = []
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      const next = dots(node.nodeValue)
      if (next !== node.nodeValue) back.push([node, "nodeValue", node.nodeValue]) && (node.nodeValue = next)
    }
    // React keeps "Total " and the amount as two pieces of one text
    for (const el of document.querySelectorAll("[data-testid=cell-total]"))
      for (const node of el.childNodes) if (/\d/.test(node.nodeValue ?? "")) back.push([node, "nodeValue", node.nodeValue]) && (node.nodeValue = node.nodeValue.replace(/\d/g, "•"))
    for (const box of document.querySelectorAll("input"))
      if (/\d/.test(box.value) && /^Unit price/.test(box.ariaLabel ?? "")) back.push([box, "value", box.value]) && (box.value = box.value.replace(/\d/g, "•"))
    for (const el of document.querySelectorAll('[class*="vw"], [class*="vh"]')) {
      const { width, height } = el.getBoundingClientRect()
      for (const [side, size] of [["width", width], ["height", height]]) {
        back.push([el.style, side, el.style[side]])
        el.style[side] = `${size}px`
      }
    }
    for (const strip of document.querySelectorAll("*")) {
      const by = strip.scrollLeft
      const first = by > 0 && strip.firstElementChild
      if (!first) continue
      back.push([strip, "scrollLeft", by], [first.style, "marginLeft", first.style.marginLeft])
      const own = parseFloat(getComputedStyle(first).marginLeft) || 0
      strip.scrollLeft = 0
      first.style.marginLeft = `${own - by}px`
    }
    window.amountsBack = () => back.reverse().forEach(([thing, key, words]) => (thing[key] = words))
  })
  await work()
  await page.evaluate(() => window.amountsBack())
}
/** Every tutorial with its amounts hidden, and "S0" and "P0" said with a zero; the caption keeps them as written. */
const finished = (tutorials) =>
  Object.fromEntries(
    Object.entries(tutorials).map(([key, { record, lines, ...rest }]) => [
      key,
      {
        ...rest,
        lines: lines.map((line) => (/\b[SP]0s?\b/.test(line.text) ? { ...line, say: line.text.replace(/\b([SP])0(s?)\b/g, "$1 zero$2") } : line)),
        record: ({ shot, ...tools }) => record({ ...tools, shot: (page, name) => withoutAmounts(page, () => shot(page, name)) }),
      },
    ]),
  )

export default {
  seed: start,
  tutorials: finished({
    "help-canvass-what": {
      number: "19.1",
      title: "What is a Canvass, and where does it start?",
      level: "basic",
      action,
      steps: [
        "A Canvass compares what a few suppliers charge, before Purchasing buys.",
        "One Canvass covers the whole request. The products go down, and each supplier has a column.",
        "It starts on the Purchase Request. Open the request and press Canvass. Only Purchasing has this button.",
        "Press Add a supplier. The first supplier starts the Canvass.",
        "All of them are in the menu, under Canvasses. You see the ones whose request you can open.",
      ],
      lines: [
        { text: "Before we buy, we ask a few suppliers for their price. That's a Canvass.", do: [{ show: "grid" }] },
        { text: "The products go down this side. Each supplier has a column. Swipe sideways to see the next one.", do: [{ ring: "css:.x-line", on: "products", pad: 0 }, { ring: "css:.x-first", on: "column", pad: 0 }, { show: "second", on: "Swipe", look: "css:.x-line" }] },
        { text: "It starts on the Purchase Request. Purchasing opens it, and taps Canvass.", do: [{ show: "request", how: "side", on: "starts" }, { tap: "css:.x-canvass", then: "empty", how: "up", on: "taps", look: "css:.x-add" }] },
        { text: "Add the first supplier here, and the Canvass has begun.", do: [{ ring: "css:.x-add", on: "here", pad: 6 }] },
        { text: "Looking for an old one? They're all on the Canvasses page.", pause: 1, do: [{ show: "list", how: "side", on: "all" }, { ring: "css:.x-row", on: "Canvasses", pad: 2 }] },
      ],
      async record({ open, shot }) {
        const { id, who } = await compared()
        await wins(id, [[HARNESS, who[NORTH], "Best price, and they deliver on time"]])
        const page = await canvass(open, "dan", id)
        const marks = async () => {
          await mark(page.getByRole("rowheader").first(), "x-line")
          await mark(page.getByRole("columnheader").nth(1), "x-first")
        }
        await marks()
        await shot(page, "grid")
        await seek(page, 1)
        await marks()
        await shot(page, "second")
        const list = await open("dan", "/purchasing/canvasses", "One Canvass per Purchase Request")
        await list.getByTestId("canvass-row").first().waitFor()
        await list.waitForTimeout(800)
        await mark(list.getByTestId("canvass-row").first(), "x-row")
        await shot(list, "list")
        await clean()
        const fresh = await dealRequest("tower", { status: "to_purchase" })
        const begin = await openRequest(open, "dan", fresh)
        await mark(inWindow(begin).getByRole("button", { name: "Canvass", exact: true }), "x-canvass")
        await shot(begin, "request")
        await inWindow(begin).getByRole("button", { name: "Canvass", exact: true }).click()
        await begin.getByText("No supplier yet").waitFor()
        await begin.waitForTimeout(800)
        await mark(begin.getByRole("button", { name: "Add a supplier" }), "x-add")
        await shot(begin, "empty")
      },
    },
    "help-canvass-suppliers": {
      number: "19.2",
      title: "How do I add suppliers and their prices?",
      level: "basic",
      action: request,
      steps: [
        "In the Canvass, press Add a supplier. Type the name, or pick it from Odoo's list.",
        "Add how long the quote holds and the lead time, if you know them. Press Add supplier.",
        "In that supplier's column, type the price of one piece beside each product. It saves when you leave the box.",
        "They don't sell a product? Leave its box empty.",
        "Add at least three suppliers. Without them, you can't pick a winner.",
      ],
      lines: [
        { text: "Three suppliers sent you their prices. Tap Add a supplier.", do: [{ show: "empty" }, { tap: "css:.x-add", then: "form", how: "up", on: "Tap", look: "css:.x-window" }] },
        { text: "Type the name. If the list shows it, pick it there.", do: [{ show: "found", on: "Type", look: "css:.x-window" }, { ring: "css:.x-list", on: "pick", pad: 4 }] },
        { text: "Add how long the price is good, and how soon they deliver. Then tap Add supplier.", do: [{ show: "filled", on: "Add", look: "css:.x-window" }, { ring: "css:.x-dates", on: "long", pad: 6 }, { tap: "css:.x-save", then: "column", how: "down", on: "tap", look: "css:.x-row" }] },
        { text: "Now type the price of one piece, beside each product.", do: [{ ring: "css:.x-price", on: "type", pad: 5 }, { show: "priced", on: "beside", look: "css:.x-grid" }] },
        { text: "It saves by itself, and the total is worked out for you.", do: [{ ring: "css:.x-total", on: "total", pad: 5 }] },
        { text: "Add the others the same way. You need three before you can pick a winner.", pause: 1, do: [{ show: "three", on: "others", look: "css:.x-strip" }, { ring: "css:.x-strip", on: "three", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await clean()
        const id = await dealRequest("tower", { status: "to_purchase" })
        functions["odoo-supplier-search"] = ({ query }) => ({ success: true, suppliers: /^north/i.test(query) ? [{ id: 501, name: NORTH }, { id: 502, name: "Northern Tools (sample)" }] : [] })
        const page = await canvass(open, "dan", id)
        const add = page.getByRole("button", { name: "Add a supplier" })
        await mark(add, "x-add")
        await shot(page, "empty")
        await add.click()
        await page.waitForTimeout(700)
        const window = inWindow(page)
        await mark(window, "x-window")
        await shot(page, "form")
        await window.getByRole("combobox", { name: "Supplier" }).fill("North")
        await page.getByRole("option").first().waitFor()
        await page.waitForTimeout(400)
        await mark(page.getByRole("listbox"), "x-list")
        await shot(page, "found")
        await page.getByRole("option").first().getByRole("button").dispatchEvent("mousedown")
        await window.getByLabel("Quote holds until").fill(day(20))
        await window.getByLabel("Lead time").fill("2 weeks")
        await page.waitForTimeout(400)
        await mark(window.getByLabel("Lead time").locator("xpath=ancestor::div[contains(@class,'grid')][1]"), "x-dates")
        await mark(window.getByRole("button", { name: "Add supplier" }), "x-save")
        await shot(page, "filled")
        await window.getByRole("button", { name: "Add supplier" }).click()
        await page.getByText("1 of 3 suppliers").waitFor()
        await gone(page)
        const marks = async () => {
          await mark(page.getByRole("rowheader").first(), "x-row")
          await mark(page.getByRole("gridcell").first().locator("input"), "x-price")
          await mark(page.getByTestId("canvass-scroller"), "x-grid")
        }
        await seek(page, 0)
        await marks()
        await shot(page, "column")
        for (const [item, each] of Object.entries(PRICES[NORTH])) {
          await price(page, NORTH, item).fill(String(each))
          await price(page, NORTH, item).blur()
          await page.waitForTimeout(700)
        }
        await page.waitForTimeout(800)
        await seek(page, 0)
        await marks()
        await mark(page.getByTestId("cell-total").first(), "x-total")
        await shot(page, "priced")
        await supplier(id, BAY)
        await supplier(id, HILL)
        await dated()
        const all = await canvass(open, "dan", id)
        await seek(all, 1)
        await mark(all.getByTestId("strip-suppliers"), "x-strip")
        await shot(all, "three")
        delete functions["odoo-supplier-search"]
      },
    },
    "help-canvass-winner": {
      number: "19.3",
      title: "How do I pick the winner?",
      level: "basic",
      action: request,
      steps: [
        "The lowest price on each product says Cheapest. You don't have to take it.",
        "Press Pick under the price you want. Only Purchasing can.",
        "Type why, then press Pick winner. A winner always needs a reason.",
        "Pick one for every product. Each can have a different winner.",
        "Changed your mind? Press Un-pick, or Pick another supplier.",
      ],
      lines: [
        { text: "Three suppliers answered. The lowest price is marked Cheapest.", do: [{ show: "grid" }, { ring: "css:.x-cheap", on: "Cheapest", pad: 5 }] },
        { text: "You don't have to take the cheapest. Tap Pick under the one you want.", do: [{ show: "pick", on: "Tap", look: "css:.x-cell" }, { tap: "css:.x-pick", then: "why", how: "up", on: "want", look: "css:.x-window" }] },
        { text: "Say why, in one line. A winner always needs a reason.", do: [{ show: "typed", on: "Say", look: "css:.x-window" }] },
        { text: "Tap Pick winner. It turns green, and your reason stays below.", do: [{ tap: "css:.x-save", then: "won", how: "down", on: "Tap", look: "css:.x-cell" }, { ring: "css:.x-liner", on: "reason", pad: 2 }] },
        { text: "Now do the next product. Each one can have its own winner.", pause: 1, do: [{ show: "strip", on: "next", look: "css:.x-strip" }, { ring: "css:.x-strip", on: "own", pad: 5 }] },
      ],
      async record({ open, shot }) {
        const { id } = await compared()
        const page = await canvass(open, "dan", id)
        await seek(page, 1, { line: HELMET })
        await mark(cell(page, BAY, HELMET).getByText("Cheapest", { exact: true }), "x-cheap")
        await shot(page, "grid")
        const marks = async () => {
          await seek(page, 0, { more: 70, line: HELMET })
          await mark(cell(page, NORTH, HELMET), "x-cell")
        }
        await marks()
        const pick = page.getByRole("button", { name: `Pick ${NORTH}, ${HELMET}` })
        await mark(pick, "x-pick")
        await shot(page, "pick")
        await pick.click()
        await page.waitForTimeout(700)
        const window = inWindow(page)
        await mark(window, "x-window")
        await shot(page, "why")
        await window.locator("textarea").fill("A little more, but they deliver a month sooner")
        await page.waitForTimeout(300)
        await mark(window.getByRole("button", { name: "Pick winner" }), "x-save")
        await shot(page, "typed")
        await window.getByRole("button", { name: "Pick winner" }).click()
        await page.getByTestId("winner-liner").waitFor()
        await gone(page)
        await marks()
        await mark(page.getByTestId("winner-liner"), "x-liner")
        await shot(page, "won")
        await seek(page, 0)
        await mark(page.getByTestId("strip-lines"), "x-strip")
        await shot(page, "strip")
      },
    },
  }),
}
void [withNotice, ask, TAPE, order, odoo, toList]
