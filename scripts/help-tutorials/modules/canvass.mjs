import { functions } from "../../release-reels/recorder.mjs"
import { inWindow, scrollTo } from "../screen.mjs"
import { at, db, people, rpc } from "../seed.mjs"
import { ask, chat, clean, dealRequest, itemsOf, LAST, mark, officeHours, openRequest, order, odoo, snug, start, TAPE } from "./purchase-requests.mjs"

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
/** A made-up quotation on paper, in place of the picture that the sample file has nowhere to come from. */
const drawQuotation = async (page) => {
  const sheet = await page.context().browser().newPage({ viewport: { width: 420, height: 540 } })
  const row = (y) => `<rect x="40" y="${y}" width="170" height="12" fill="#b9bfca"/><rect x="250" y="${y}" width="40" height="12" fill="#b9bfca"/><rect x="320" y="${y}" width="60" height="12" fill="#8a93a5"/>`
  await sheet.setContent(`<style>body{margin:0;background:#fff;font-family:sans-serif}</style><svg width="420" height="540"><rect width="420" height="84" fill="#1f5f7a"/><text x="40" y="54" font-size="34" font-weight="700" fill="#fff">QUOTATION</text><text x="40" y="126" font-size="22" fill="#333">North Supply</text>${[170, 206, 242, 278].map(row).join("")}<path d="M40 330h340" stroke="#999" stroke-width="2"/>${row(350)}<path d="M250 460q30-50 50 0t60-20" fill="none" stroke="#1d3f8f" stroke-width="5"/></svg>`)
  const body = await sheet.screenshot({ type: "jpeg", quality: 88 })
  await sheet.context().close()
  await page.route("**/res.cloudinary.com/**", (route) => route.fulfill({ contentType: "image/jpeg", body }))
}
const gone = (page) => page.waitForTimeout(6500)

/**
 * Keeps a screen without its amounts (the recorder refuses them), with a dot for each digit, then gives them back. A
 * recording also forgets how far a strip was scrolled sideways, so its first thing is pushed out by that much instead.
 */
async function withoutAmounts(page, work) {
  await page.evaluate(() => {
    const amount = /(?:[₱€$]|USD|PHP)\s?\d[\d,]*(?:\.\d+)?|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g
    const dots = (text) => text.replace(amount, (found) => found.replace(/\d/g, "•"))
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
        await snug(page)
        await mark(window, "x-window")
        await shot(page, "form")
        await window.getByRole("combobox", { name: "Supplier" }).fill("North")
        await page.getByRole("option").first().waitFor()
        await page.waitForTimeout(400)
        await mark(page.getByRole("listbox"), "x-list")
        await shot(page, "found")
        await page.getByRole("option").first().getByRole("button").dispatchEvent("mousedown")
        await window.getByLabel("Quote holds until").fill(day(20))
        await window.getByLabel("Lead time (days)").fill("14")
        await page.waitForTimeout(400)
        await mark(window.getByLabel("Lead time (days)").locator("xpath=ancestor::div[contains(@class,'grid')][1]"), "x-dates")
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
          await seek(page, 0, { more: 42, line: HELMET })
          await mark(cell(page, NORTH, HELMET), "x-cell")
        }
        await marks()
        const pick = page.getByRole("button", { name: `Pick ${NORTH}, ${HELMET}` })
        await mark(pick, "x-pick")
        await shot(page, "pick")
        await pick.click()
        await page.waitForTimeout(700)
        const window = inWindow(page)
        await snug(page)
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
    "help-canvass-one-winner": {
      number: "19.4",
      title: "Can one supplier win every line?",
      level: "everyday",
      action: request,
      steps: [
        "Yes. Under the supplier's name, press Wins every line.",
        "Type one reason and press Pick on every line.",
        "It wins every product it quoted. A product it didn't quote still needs a winner, and Purchased lines are skipped.",
        "Different winners, but one reason fits all? Press Same reason for all. It replaces every reason, except on Purchased lines.",
      ],
      lines: [
        { text: "Is one supplier best for everything? You don't have to pick line by line.", do: [{ show: "grid" }] },
        { text: "Under the supplier's name, tap Wins every line.", do: [{ tap: "css:.x-all", then: "why", how: "up", on: "tap", look: "css:.x-window" }] },
        { text: "Type one reason, then tap Pick on every line.", do: [{ show: "typed", on: "Type", look: "css:.x-window" }, { tap: "css:.x-save", then: "won", how: "down", on: "tap", look: "css:.x-grid" }] },
        { text: "It wins only what it quoted. It gave no price for the helmet, so that line still needs a winner.", do: [{ show: "helmet", on: "only", look: "css:.x-open" }, { ring: "css:.x-open", on: "helmet", pad: 0 }] },
        { text: "Different winners, but the same reason? Tap Same reason for all, and type it once.", pause: 1, do: [{ show: "strip", on: "Different", look: "css:.x-same" }, { ring: "css:.x-same", on: "Tap", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const { [HELMET]: _none, ...two } = PRICES[NORTH]
        const { id } = await compared([NORTH, BAY, HILL], { [NORTH]: { prices: two } })
        const page = await canvass(open, "dan", id)
        const all = page.getByRole("button", { name: `${NORTH} wins every line` })
        await seek(page, 0)
        await mark(all, "x-all")
        await shot(page, "grid")
        await all.click()
        await page.waitForTimeout(700)
        const window = inWindow(page)
        await snug(page)
        await mark(window, "x-window")
        await shot(page, "why")
        await window.locator("textarea").fill("Best price on both, and they deliver on time")
        await page.waitForTimeout(300)
        await mark(window.getByRole("button", { name: "Pick on every line" }), "x-save")
        await shot(page, "typed")
        await window.getByRole("button", { name: "Pick on every line" }).click()
        await page.getByTestId("winner-liner").first().waitFor()
        await gone(page)
        await seek(page, 0, { more: 30, line: HARNESS, place: 0.1 })
        await mark(page.getByTestId("canvass-scroller"), "x-grid")
        await shot(page, "won")
        await seek(page, 0, { line: HELMET, place: 0.3 })
        await mark(page.getByRole("rowheader", { name: HELMET }), "x-open")
        await shot(page, "helmet")
        await seek(page, 0)
        await mark(page.getByRole("button", { name: "Same reason for all" }), "x-same")
        await shot(page, "strip")
      },
    },
    "help-canvass-quotation": {
      number: "19.5",
      title: "Where do I put the supplier's quotation?",
      level: "everyday",
      action: request,
      steps: [
        "Type the supplier's price first. Then press Details under that price.",
        "Press Attach and choose the PDF or photo. You can keep up to three files on each price.",
        "A small picture shows under the price. Press it to open the file.",
        "Wrong file? Open Details again and press remove.",
        "Only people who can see prices see these files.",
      ],
      lines: [
        { text: "The supplier sent a quotation. Keep it right beside the price.", do: [{ show: "grid" }] },
        { text: "Under that price, tap Details.", do: [{ tap: "css:.x-details", then: "details", on: "tap", look: "css:.x-liner" }] },
        { text: "Tap Attach, and choose the photo or the PDF.", do: [{ tap: "css:.x-attach", then: "attached", on: "Attach", look: "css:.x-liner" }] },
        { text: "Now a small picture of it shows under the price. Tap it to open the file.", do: [{ show: "picture", on: "picture", look: "css:.x-file" }, { ring: "css:.x-file", on: "Tap", pad: 4 }] },
        { text: "Each price can keep up to three files. Only people who can see prices can see them.", pause: 1, do: [{ look: "css:.x-cell", on: "three" }] },
      ],
      async record({ open, shot }) {
        const { id } = await compared()
        const page = await canvass(open, "dan", id)
        await drawQuotation(page)
        const tag = `${NORTH}, ${HARNESS}`
        const details = page.getByRole("button", { name: `Details, ${tag}` })
        await seek(page, 0, { line: HARNESS, place: 0.2 })
        await mark(details, "x-details")
        await shot(page, "grid")
        await details.click()
        const liner = page.getByTestId("cell-liner")
        await liner.waitFor()
        await seek(page, 0, { line: HARNESS, place: 0.02 })
        const marks = async () => {
          await mark(liner, "x-liner")
          await mark(liner.getByRole("button", { name: "Attach", exact: true }), "x-attach")
        }
        await marks()
        await shot(page, "details")
        await liner.locator("input[type=file]").setInputFiles({ name: "Quotation North Supply.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 sample") })
        await liner.getByRole("button", { name: /^Remove/ }).waitFor()
        await db((c) => c.query("update request_canvass_quotes set brochure = jsonb_set(brochure, '{0,url}', '\"https://res.cloudinary.com/sample/image/upload/v1/quotation.pdf\"') where jsonb_array_length(brochure) > 0"))
        await gone(page)
        await marks()
        await shot(page, "attached")
        const again = await canvass(open, "dan", id)
        await drawQuotation(again)
        await again.reload()
        await inWindow(again).getByRole("button", { name: "Canvass", exact: true }).click()
        await again.getByTestId("cell-files").waitFor()
        await seek(again, 0, { line: HARNESS, place: 0.05 })
        await again.waitForTimeout(1500)
        await mark(again.getByTestId("cell-files"), "x-file")
        await mark(cell(again, NORTH, HARNESS), "x-cell")
        await shot(again, "picture")
      },
    },
    "help-canvass-dollars": {
      number: "19.6",
      title: "The price is in dollars. How do I compare it?",
      level: "everyday",
      action: request,
      steps: [
        "When you add the supplier, change Currency to the one on the quotation, such as USD.",
        "The Comparison rate fills in from the latest Reference Rate. You can type another.",
        "Type the prices in dollars. The ERP uses the rate only to find the Cheapest.",
        "The comparison rate is not the rate that will be paid.",
        "To change the rate later, press the pencil beside the supplier's name.",
      ],
      lines: [
        { text: "One supplier wants dollars, and the others want pesos. Which one is cheaper?", do: [{ show: "grid" }] },
        { text: "When you add that supplier, change the currency to USD.", do: [{ show: "form", how: "up", on: "add", look: "css:.x-window" }, { ring: "css:.x-money", on: "currency", pad: 6 }] },
        { text: "A rate fills in by itself. You can type another one.", do: [{ ring: "css:.x-rate", on: "rate", pad: 6 }] },
        { text: "Now type the price in dollars. The ERP compares it in pesos, and marks the cheapest.", do: [{ show: "priced", how: "down", on: "type", look: "css:.x-cell" }, { ring: "css:.x-cheap", on: "marks", pad: 5 }] },
        { text: "This rate is only for comparing. It's not the rate we'll pay.", pause: 1, do: [{ ring: "css:.x-shown", on: "rate", pad: 5 }] },
      ],
      async record({ open, shot }) {
        const { id } = await compared([NORTH, BAY])
        const page = await canvass(open, "dan", id)
        await seek(page, 0)
        await shot(page, "grid")
        await page.getByRole("button", { name: "Add a supplier" }).click()
        await page.waitForTimeout(700)
        const window = inWindow(page)
        await window.getByRole("combobox", { name: "Supplier" }).fill("Harbor Import (sample)")
        await window.getByRole("combobox", { name: "Currency" }).click()
        await page.getByRole("option", { name: "USD", exact: true }).click()
        await window.getByLabel("Comparison rate").waitFor()
        await page.waitForTimeout(1200)
        await window.getByLabel("Lead time (days)").fill("42")
        await snug(page)
        await mark(window, "x-window")
        await mark(window.getByRole("combobox", { name: "Currency" }), "x-money")
        await mark(window.getByLabel("Comparison rate"), "x-rate")
        await shot(page, "form")
        await window.getByRole("button", { name: "Add supplier" }).click()
        await page.getByText("3 of 3 suppliers").waitFor()
        for (const [item, each] of [[HARNESS, 110], [ANCHOR, 95], [HELMET, 40]]) {
          await price(page, "Harbor Import (sample)", item).fill(String(each))
          await price(page, "Harbor Import (sample)", item).blur()
          await page.waitForTimeout(700)
        }
        await gone(page)
        const first = await page.getByRole("rowheader").first().getAttribute("aria-label")
        await seek(page, 2)
        await mark(cell(page, "Harbor Import (sample)", first), "x-cell")
        await mark(cell(page, "Harbor Import (sample)", first).getByText("Cheapest", { exact: true }), "x-cheap")
        await mark(page.getByText("Rate 50", { exact: true }), "x-shown")
        await shot(page, "priced")
      },
    },
    "help-canvass-download": {
      number: "19.7",
      title: "Can I print or download a Canvass?",
      level: "everyday",
      action,
      steps: [
        "The Canvass has no Print button for now.",
        "You can download the list. Open Canvasses and use the search, the status buttons or Filters to keep only what you need.",
        "Press the download button beside Filters. You get an Excel file of the rows you see.",
        "It has the number, the request, the project, the Canvasser, the suppliers, the winners and the status. It has no prices.",
      ],
      lines: [
        { text: "Looking for a Print button in the Canvass? There isn't one for now.", do: [{ show: "grid" }] },
        { text: "But you can download the list. Open the Canvasses page.", do: [{ show: "list", how: "side", on: "Open" }] },
        { text: "Keep only what you need. For example, tap Needs winners.", do: [{ tap: "css:.x-tab", then: "fewer", on: "tap", look: "css:.x-row" }] },
        { text: "Then tap the download button. You get an Excel file of what you see here.", do: [{ tap: "css:.x-down", on: "download" }] },
        { text: "It counts the suppliers and the winners, but it shows no prices.", pause: 1, do: [{ rows: [["Suppliers", "How many answered"], ["Winners", "How many lines are decided"], ["Status", "What it still needs"]], on: "counts" }] },
      ],
      async record({ open, shot }) {
        const { id, who } = await compared()
        await wins(id, [[HARNESS, who[NORTH], "Best price, and they deliver on time"]])
        const second = await ask("ben", "Tape and boxes for the warehouse", TAPE, { yes: true, buyer: true })
        await supplier(second, BAY, { prices: { "Packing tape": 45, "Shipping box": 38 } })
        await dated()
        const page = await canvass(open, "dan", id)
        await shot(page, "grid")
        const list = await open("dan", "/purchasing/canvasses", "One Canvass per Purchase Request")
        await list.getByTestId("canvass-row").nth(1).waitFor()
        await list.waitForTimeout(800)
        const tab = list.getByRole("tab", { name: /^Needs winners/ }).or(list.getByRole("button", { name: /^Needs winners/ })).first()
        const marks = async () => {
          await mark(tab, "x-tab")
          await mark(list.getByRole("button", { name: "Export to Excel" }), "x-down")
          await mark(list.getByTestId("canvass-row").first(), "x-row")
        }
        await marks()
        await shot(list, "list")
        await tab.click()
        await list.waitForTimeout(700)
        await marks()
        await shot(list, "fewer")
      },
    },
    "help-canvass-few-suppliers": {
      number: "19.8",
      title: "I only found one supplier. Can I still pick a winner?",
      level: "tricky",
      action: request,
      steps: [
        "A winner needs three suppliers, or a note that says why there are fewer.",
        "Add at least one supplier first. Then press No other supplier.",
        "Type why, such as \"Only dealer in the country\", and press Save note.",
        "Now Pick works. The note stays on top of the Canvass, where everyone who opens it can read it.",
        "Found another supplier later? Add it as usual.",
      ],
      lines: [
        { text: "Only one supplier sells this, but a winner needs three. Are you stuck?", do: [{ show: "grid" }, { ring: "css:.x-count", on: "three", pad: 5 }] },
        { text: "No. Tap No other supplier.", do: [{ tap: "css:.x-none", then: "why", how: "up", on: "Tap", look: "css:.x-window" }] },
        { text: "Say why nobody else can sell it, then tap Save note.", do: [{ show: "typed", on: "Say", look: "css:.x-window" }, { tap: "css:.x-save", then: "noted", how: "down", on: "Save", look: "css:.x-note" }] },
        { text: "Your note stays on top, so everyone knows why.", do: [{ ring: "css:.x-note", on: "note", pad: 5 }] },
        { text: "And now you can pick your winner.", pause: 1, do: [{ show: "pick", on: "now", look: "css:.x-cell" }, { ring: "css:.x-pick", on: "pick", pad: 5 }] },
      ],
      async record({ open, shot }) {
        const { id } = await compared([NORTH])
        const page = await canvass(open, "dan", id)
        await mark(page.getByTestId("strip-suppliers"), "x-count")
        await mark(page.getByRole("button", { name: "No other supplier" }), "x-none")
        await shot(page, "grid")
        await page.getByRole("button", { name: "No other supplier" }).click()
        await page.waitForTimeout(700)
        const window = inWindow(page)
        await snug(page)
        await mark(window, "x-window")
        await shot(page, "why")
        await window.locator("textarea").fill("They are the only dealer of this brand here")
        await page.waitForTimeout(300)
        await mark(window.getByRole("button", { name: "Save note" }), "x-save")
        await shot(page, "typed")
        await window.getByRole("button", { name: "Save note" }).click()
        await page.getByTestId("strip-note").waitFor()
        await gone(page)
        await mark(page.getByTestId("strip-note"), "x-note")
        await shot(page, "noted")
        const first = await page.getByRole("rowheader").first().getAttribute("aria-label")
        await seek(page, 0, { more: 42 })
        await mark(cell(page, NORTH, first), "x-cell")
        await mark(page.getByRole("button", { name: `Pick ${NORTH}, ${first}` }), "x-pick")
        await shot(page, "pick")
      },
    },
    "help-canvass-expired": {
      number: "19.9",
      title: "It says Quote expired. What do I do?",
      level: "tricky",
      action: request,
      steps: [
        "The date in Quote holds until has passed, so the supplier may charge a new price.",
        "Ask the supplier if the price is still good.",
        "Press the pencil beside the supplier's name, change Quote holds until, and press Save supplier.",
        "If the price changed too, type the new one in the column.",
        "The mark is only a warning. You can still pick that supplier.",
      ],
      lines: [
        { text: "A red mark says Quote expired. The date this supplier gave has passed.", do: [{ show: "grid" }, { ring: "css:.x-red", on: "Quote", pad: 5 }] },
        { text: "Ask them first: is the price still good?", do: [{ look: "css:.x-head", on: "price" }] },
        { text: "Got a new date? Tap the pencil beside their name.", do: [{ show: "swiped", on: "Got", look: "css:.x-head" }, { tap: "css:.x-pencil", then: "form", how: "up", on: "pencil", look: "css:.x-window" }] },
        { text: "Change the date here, then tap Save supplier.", do: [{ show: "filled", on: "date", look: "css:.x-window" }, { ring: "css:.x-date", on: "here", pad: 5 }, { tap: "css:.x-save", then: "good", how: "down", on: "Save", look: "css:.x-head" }] },
        { text: "The red mark is gone. If the price changed too, type the new one.", pause: 1, do: [{ look: "css:.x-head", on: "gone" }, { ring: "css:.x-price", on: "type", pad: 5 }] },
      ],
      async record({ open, shot }) {
        const { id } = await compared([NORTH, BAY, HILL], { [NORTH]: { until: -4 } })
        const page = await canvass(open, "dan", id)
        const marks = async () => {
          await seek(page, 0)
          await mark(page.getByRole("columnheader").nth(1), "x-head")
          await mark(page.getByRole("gridcell").first().locator("input"), "x-price")
        }
        await marks()
        await seek(page, 0, { more: 62 })
        await mark(page.getByText("Quote expired").first(), "x-red")
        await shot(page, "grid")
        const pencil = page.getByRole("button", { name: `Edit ${NORTH}` })
        await seek(page, 0, { more: 164 })
        await mark(pencil, "x-pencil")
        await shot(page, "swiped")
        await pencil.click()
        await page.waitForTimeout(700)
        const window = inWindow(page)
        await snug(page)
        await mark(window, "x-window")
        await shot(page, "form")
        await window.getByLabel("Quote holds until").fill(day(25))
        await page.waitForTimeout(400)
        await snug(page)
        await mark(window.getByLabel("Quote holds until"), "x-date")
        await mark(window.getByRole("button", { name: "Save supplier" }), "x-save")
        await shot(page, "filled")
        await window.getByRole("button", { name: "Save supplier" }).click()
        await page.getByText("Quote expired").waitFor({ state: "hidden" })
        await gone(page)
        await marks()
        await shot(page, "good")
      },
    },
    "help-canvass-locked": {
      number: "19.10",
      title: "The line says Locked. Why can't I change it?",
      level: "tricky",
      action: request,
      steps: [
        "A line locks when its item becomes Purchased or Received, so the prices and the winner stay as they were.",
        "The other lines are still open.",
        "Need to correct it? Ask the Super Admin to press Unlock on that line and say why.",
        "Then Purchasing can change its prices, its winner and the reason. The request's Chat keeps a note of the unlock.",
      ],
      lines: [
        { text: "This line says Locked. You can't change its price or its winner.", do: [{ show: "grid", look: "css:.x-line" }, { ring: "css:.x-line", on: "Locked", pad: 0 }] },
        { text: "That's because it's already bought. The other lines are still open.", do: [{ show: "others", on: "other" }, { ring: "css:.x-open", on: "lines", pad: 0 }] },
        { text: "Is there a mistake in it? Ask the Super Admin. Only they can tap Unlock.", do: [{ person: "Ivy, the Super Admin", on: "Super" }, { show: "admin", how: "side", on: "Super", look: "css:.x-line" }, { tap: "css:.x-unlock", then: "why", how: "up", on: "Unlock", look: "css:.x-window" }] },
        { text: "They say why, and tap Unlock again.", do: [{ show: "typed", on: "why", look: "css:.x-window" }, { tap: "css:.x-save", then: "free", how: "down", on: "Unlock", look: "css:.x-line" }] },
        { text: "Now you can correct it. The request's chat keeps the reason.", pause: 1, do: [{ person: "Dan, the Buyer", on: "you" }, { show: "chat", how: "side", on: "chat" }, { ring: "css:.x-last", on: "keeps", pad: 4 }] },
      ],
      async record({ open, shot }) {
        const { id, who } = await compared()
        await wins(id, [[HARNESS, who[NORTH], "Best price, and they deliver on time"]])
        const attach = odoo([order("P90521", NORTH, [[HARNESS, 30]])])
        await attach({ itemIds: [(await itemsOf(id))[HARNESS]], poNumber: "P90521" })
        await dated()
        const line = (page, name) => page.getByRole("rowheader", { name, exact: true })
        const page = await canvass(open, "dan", id)
        await seek(page, 0, { line: HARNESS, place: 0.25 })
        await mark(line(page, HARNESS), "x-line")
        await shot(page, "grid")
        await seek(page, 0, { line: HELMET, place: 0.3 })
        await mark(line(page, HELMET), "x-open")
        await shot(page, "others")
        const admin = await canvass(open, "ivy", id)
        await seek(admin, 0, { line: HARNESS, place: 0.25 })
        await mark(line(admin, HARNESS), "x-line")
        const unlock = line(admin, HARNESS).getByRole("button", { name: "Unlock" })
        await mark(unlock, "x-unlock")
        await shot(admin, "admin")
        await unlock.click()
        await admin.waitForTimeout(700)
        const window = inWindow(admin)
        await snug(admin)
        await mark(window, "x-window")
        await shot(admin, "why")
        await window.locator("textarea").fill("The price was typed wrong")
        await admin.waitForTimeout(300)
        await mark(window.getByRole("button", { name: "Unlock" }), "x-save")
        await shot(admin, "typed")
        await window.getByRole("button", { name: "Unlock" }).click()
        await unlock.waitFor({ state: "hidden" })
        await gone(admin)
        await seek(admin, 0, { line: HARNESS, place: 0.25 })
        await mark(line(admin, HARNESS), "x-line")
        await shot(admin, "free")
        await officeHours()
        const buyer = await openRequest(open, "dan", id)
        await chat(buyer)
        await mark(buyer.locator("[data-testid=request-message]").last(), "x-last")
        await shot(buyer, "chat")
      },
    },
    "help-canvass-no-prices": {
      number: "19.11",
      title: "Why can't I see the prices in a Canvass?",
      level: "tricky",
      action,
      steps: [
        "Prices show only to Purchasing, Finance, the Super Admin and those who may see the deal's costs.",
        "You can still open the Canvass of a request you are on: open the request, press a product, then press its Canvass line. Pressing it on the Canvasses page works too.",
        "You see the suppliers, who quoted each product, the winner and the reason.",
        "The supplier's files are hidden too, because they show prices.",
        "Only Purchasing can change a Canvass. Ask the Buyer in the request's Chat.",
      ],
      lines: [
        { text: "In your request, tap a product. Its Canvass is right there, so tap that too.", do: [{ show: "request", look: "css:.x-item" }, { tap: "css:.x-item", then: "opened", on: "product", look: "css:.x-note" }, { tap: "css:.x-note", then: "grid", how: "up", on: "tap", look: "css:.x-hint" }] },
        { text: "It shows no prices, but nothing is broken.", do: [{ ring: "css:.x-hint", on: "prices", pad: 5 }] },
        { text: "Prices are for Purchasing, Finance, and the people who may see the deal's costs.", do: [{ rows: [["Purchasing", "They buy it"], ["Finance", "They pay for it"], ["Cost people", "They may see the deal's costs"]], says: ["Purchasing", "Finance", "costs"], on: "Purchasing" }] },
        { text: "You can still see which suppliers answered, for each product.", do: [{ show: "grid", on: "still", look: "css:.x-cell" }, { ring: "css:.x-cell", on: "answered", pad: 0 }] },
        { text: "You can also see who won, and why.", do: [{ show: "won", on: "also", look: "css:.x-liner" }, { ring: "css:.x-liner", on: "won", pad: 2 }] },
        { text: "Is something wrong in it? Tell the Buyer. Only Purchasing can change it.", pause: 1, do: [{ wide: true, on: "Buyer" }] },
      ],
      async record({ open, shot }) {
        await clean()
        const id = await ask("ben", "Tape and boxes for the warehouse", TAPE, { yes: true, buyer: true })
        await supplier(id, NORTH, { prices: { "Packing tape": 48, "Shipping box": 40 } })
        const bay = await supplier(id, BAY, { prices: { "Packing tape": 45, "Shipping box": 38 } })
        await supplier(id, HILL, { prices: { "Packing tape": 51 } })
        await wins(id, [["Packing tape", bay, "Lowest price, and they are near us"]])
        await dated()
        const page = await openRequest(open, "ben", id)
        const item = page.getByText("Packing tape", { exact: true }).last()
        await mark(item, "x-item")
        await scrollTo(item, 0.3)
        await shot(page, "request")
        await item.click()
        await page.waitForTimeout(900)
        await scrollTo(item, 0.3)
        const note = page.getByRole("button", { name: /^Open the Canvass at Packing tape/ })
        await mark(note, "x-note")
        await shot(page, "opened")
        await note.click()
        await page.getByTestId("canvass-grid").waitFor()
        await page.waitForTimeout(1500)
        const marks = async () => {
          await mark(page.getByText("Prices and rates are not shown to you."), "x-hint")
          await mark(cell(page, NORTH, "Shipping box"), "x-cell")
          await mark(page.getByTestId("winner-liner"), "x-liner")
        }
        await marks()
        await shot(page, "grid")
        await seek(page, 1, { line: "Packing tape", place: 0.15 })
        await marks()
        await shot(page, "won")
      },
    },
    "help-canvass-number": {
      number: "19.12",
      title: "Why doesn't my Canvass have a number yet?",
      level: "tricky",
      action: request,
      steps: [
        "Opening a Canvass saves nothing, so it has no number and is not in the Canvasses list.",
        "Press Add a supplier and save the first one.",
        "It gets its number then, like CNV_0012. The number never changes.",
        "The number counts on from the last Canvass, whatever the request.",
      ],
      lines: [
        { text: "You opened a Canvass, and it has no number. Did you miss a step?", do: [{ show: "empty" }, { look: "css:.x-strip", on: "number" }] },
        { text: "Just one. Opening it doesn't save anything yet.", do: [{ look: "css:.x-hint", on: "Opening" }] },
        { text: "Add the first supplier.", do: [{ tap: "css:.x-add", then: "filled", how: "up", on: "Add", look: "css:.x-window" }] },
        { text: "Tap Add supplier, and there it is: the Canvass has its number.", do: [{ tap: "css:.x-save", then: "number", how: "down", on: "Tap", look: "css:.x-strip" }, { ring: "css:.x-number", on: "number", pad: 5 }] },
        { text: "The number never changes, and now you can find it on the Canvasses page.", pause: 1, do: [{ show: "list", how: "side", on: "find" }, { ring: "css:.x-row", on: "Canvasses", pad: 2 }] },
      ],
      async record({ open, shot }) {
        await clean()
        const id = await dealRequest("tower", { status: "to_purchase" })
        const page = await canvass(open, "dan", id)
        const add = page.getByRole("button", { name: "Add a supplier" })
        await mark(add, "x-add")
        await mark(page.getByTestId("strip-suppliers"), "x-strip")
        await mark(page.getByText("No supplier yet"), "x-hint")
        await shot(page, "empty")
        await add.click()
        await page.waitForTimeout(700)
        const window = inWindow(page)
        await window.getByRole("combobox", { name: "Supplier" }).fill(NORTH)
        await window.getByLabel("Lead time (days)").fill("14")
        await page.waitForTimeout(400)
        await snug(page)
        await mark(window, "x-window")
        await mark(window.getByRole("button", { name: "Add supplier" }), "x-save")
        await shot(page, "filled")
        await window.getByRole("button", { name: "Add supplier" }).click()
        await page.getByText("1 of 3 suppliers").waitFor()
        await gone(page)
        await mark(page.getByTestId("canvass-strip"), "x-strip")
        await mark(page.getByText(/^CNV_\d+$/).first(), "x-number")
        await shot(page, "number")
        await dated()
        const list = await open("dan", "/purchasing/canvasses", "One Canvass per Purchase Request")
        await list.getByTestId("canvass-row").first().waitFor()
        await list.waitForTimeout(800)
        await mark(list.getByTestId("canvass-row").first(), "x-row")
        await shot(list, "list")
      },
    },
  }),
}
