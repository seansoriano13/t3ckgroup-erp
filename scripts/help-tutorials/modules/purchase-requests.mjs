import { lacksRowForProduct, pickedLineIds } from "../../../supabase/functions/_shared/p0Matching.ts"
import { buildAttachOffer } from "../../../supabase/functions/_shared/p0Offer.ts"
import { p0Facts, rankP0Suggestions } from "../../../supabase/functions/_shared/p0Suggestions.ts"
import { demoEmail } from "../../release-reels/cast.mjs"
import { functions } from "../../release-reels/recorder.mjs"
import { buying, wipeBuying } from "../business.mjs"
import { inWindow, scrollTo, withNotice } from "../screen.mjs"
import { at, db, people, rpc, seed } from "../seed.mjs"

const action = { label: "Open Purchase Requests", to: "/purchasing" }
let S // what buying() made: the five deals and who is who

/** The working day before today, so nothing on a screen says it was asked at night or on a Sunday. */
export const LAST = [1, 2, 3].find((n) => ![0, 6].includes(new Date(`${at(-n).slice(0, 10)}T12:00:00+08:00`).getUTCDay()))
/** Puts everything on the requests in office hours, a few minutes apart, in the order it happened. */
export const officeHours = () =>
  db(async (c) => {
    for (const t of ["purchase_requests", "purchase_request_items"])
      await c.query(
        `with o as (select id, row_number() over (order by created_at, id) n from ${t}) update ${t} x set created_at = $1::timestamptz + o.n * interval '1 second' from o where o.id = x.id`,
        [at(-LAST, 9, 20)],
      )
    await c.query("update purchase_requests set approval_at = $1 where approval_at is not null", [at(-LAST, 10, 15)])
    await c.query(
      "with o as (select id, row_number() over (order by created_at, coalesce(metadata->>'event', '') <> 'opened', id) n from purchase_request_messages) update purchase_request_messages x set created_at = $1::timestamptz + o.n * interval '4 minutes' from o where o.id = x.id",
      [at(-LAST, 9, 20)],
    )
  })

/** No requests at all, and the notices and Odoo answers of an earlier video gone. */
export const clean = async () => {
  for (const name of Object.keys(functions)) delete functions[name]
  await db(async (c) => {
    await wipeBuying(c)
    await c.query("delete from notifications")
    await c.query("delete from sor_stock_snapshots")
  })
}
const approve = (id, answer = "approved", reason = null) =>
  rpc("cara", "approval_answer", { p_type: "request_approval", p_record: id, p_step: "approve", p_answer: answer, p_reason: reason, p_detail: {}, p_seen_state: null })
/** A request with no project, as `who` asks for it. */
export const ask = async (who, title, items, { yes = false, buyer = false } = {}) => {
  const id = await rpc(who, "purchase_request_open", { p_title: title, p_items: items.map(([name, quantity, unit, description = ""]) => ({ name, quantity, unit, description })) })
  if (yes) await approve(id)
  if (buyer) await rpc("dan", "purchase_request_take", { p_request_id: id })
  return id
}
export const TAPE = [
  ["Packing tape", 24, "roll", "Clear, 2 inches wide"],
  ["Shipping box", 50, "pc", "Medium"],
]
/** Odoo's number for each product of the made-up deals. */
const ODOO = { "Full body harness": 701, "Anchor point": 702, "Safety helmet": 703, "First aid cabinet": 704, Stretcher: 705 }
/** The request of a deal, with Ana and Dan on it, its products known to Odoo, each at one status. */
export const dealRequest = async (deal, { yes = true, status = "not_checked", free = null } = {}) => {
  const { id } = await db(async (c) => {
    await c.query("delete from sales_opportunity_items where opportunity_id = $1 and created_at > (select min(created_at) from sales_opportunity_items where opportunity_id = $1) + interval '5 minutes'", [S[deal]])
    for (const [name, number] of Object.entries(ODOO)) await c.query("update sales_opportunity_items set odoo_product_id = $1 where product_name = $2 and opportunity_id = $3", [number, name, S[deal]])
    const made = (await c.query("insert into purchase_requests (opportunity_id, buyer_id, created_by, access_until, requesters) values ($1, $2, $3, 'terminal', '[]') returning id", [S[deal], S.P.dan, S.P.ana])).rows[0]
    for (const [who, side] of [["ana", "sales"], ["dan", "purchasing"]])
      await c.query("insert into purchase_request_members (request_id, employee_id, side, added_by) values ($1, $2, $3, $2) on conflict do nothing", [made.id, S.P[who], side])
    await c.query("update purchase_request_items set status = $2 where request_id = $1", [made.id, status])
    if (free) {
      const products = Object.fromEntries(Object.entries(free).map(([name, n]) => [ODOO[name], { type: "product", free: n, on_hand: n, onHand: n, name }]))
      await c.query("insert into sor_stock_snapshots (opportunity_id, fetched_at, fetched_by, data) values ($1, $2, $3, $4)", [S[deal], at(-LAST, 9), S.P.dan, JSON.stringify({ products })])
    }
    return made
  })
  if (yes) await approve(id)
  await officeHours()
  return id
}
export const itemsOf = (id) => db(async (c) => Object.fromEntries((await c.query("select id, name from purchase_request_items where request_id = $1", [id])).rows.map((r) => [r.name, r.id])))

/** An order as the ERP reads it from Odoo. */
export const order = (name, supplier, lines, { state = "purchase", origin = "S90103" } = {}) => ({
  name,
  supplier,
  state,
  origin,
  date_order: at(-LAST).slice(0, 10),
  date_planned: at(12).slice(0, 10),
  currency: "PHP",
  lines: lines.map(([product, quantity, received = 0], i) => ({ id: 91000 + i, product_id: ODOO[product] ?? 890 + i, product_name: product, quantity, received, price_unit: 1000 })),
})
/** Odoo with these orders in it: it suggests them, and attaching one does what the ERP's own server function does. */
export const odoo = (orders) => {
  const attach = async ({ itemIds, poNumber, orderEarly = false, orderEarlyReason = null }) => {
    const p0 = orders.find((o) => o.name === poNumber)
    if (!p0) return { success: false, message: `No Odoo purchase order found matching "${poNumber}".` }
    return db(async (c) => {
      const q = async (sql, values) => (await c.query(sql, values)).rows
      let items
      const results = []
      for (const itemId of itemIds) {
        items = await q("select id, name, quantity::float, status, odoo_product_id, po_number from purchase_request_items where request_id = (select request_id from purchase_request_items where id = $1)", [itemId])
        const self = items.find((i) => i.id === itemId)
        const picked = pickedLineIds(p0, self, items)
        const facts = p0Facts(p0, self.odoo_product_id, picked, self.quantity)
        try {
          const [item] = await q("select * from purchase_request_item_attach_po($1, $2, $3, $4, $5, $6, $7)", [demoEmail("dan"), itemId, poNumber, JSON.stringify(facts), orderEarly, orderEarlyReason, picked])
          await q("update purchase_request_items set bought_product_id = $2 where id = $1", [itemId, facts.bought_product_id])
          results.push({ itemId, ok: true, status: item.status, item, warning: lacksRowForProduct(p0, self) ? "This P0 has no line for this product. It may be the wrong P0." : null })
        } catch (error) {
          return { success: false, message: error.message.replace(/^[a-z_]+: /, ""), code: error.hint }
        }
      }
      return { success: true, results, items }
    })
  }
  functions["odoo-po-suggest"] = ({ reference, productId }) => ({ success: true, ...rankP0Suggestions({ reference, productId, p0s: orders }) })
  functions["odoo-po-sync"] = () => ({ success: true, changed: 0 })
  functions["odoo-po-verify"] = async (body) => {
    const answer = await attach({ ...body, itemIds: body.itemIds ?? [body.itemId] })
    if (!answer.success || body.itemIds) return answer
    const [{ item, warning }] = answer.results
    const offer = buildAttachOffer(orders.find((o) => o.name === body.poNumber), answer.items, body.itemId)
    return { success: true, item, offer, ...(warning ? { warning } : {}) }
  }
  return attach
}

/** The window of one request. */
export const openRequest = async (open, who, id) => {
  const page = await open(who, `/purchasing?request=${id}`, "Requested Items")
  await page.getByText(/ of \d+ ready/).first().waitFor()
  await page.waitForTimeout(1500)
  return page
}
export const again = async (page) => {
  await page.reload()
  await page.getByText(/ of \d+ ready/).first().waitFor()
  await page.waitForTimeout(1500)
}
const toTop = async (page) => {
  await scrollTo(inWindow(page).getByText(/^Requested Items/).first(), 0.32)
  await page.waitForTimeout(200)
}
export const mark = (locator, name) => locator.evaluate((el, n) => el.classList.add(n), name)
/** The window on top, only as tall as what is in it: on a phone it fills the screen, and a camera close by would see it blank. */
export const snug = async (page) => {
  await inWindow(page).evaluate((el) => {
    const body = el.querySelector("[data-modal-shell-body]")
    if (!body?.lastElementChild) return
    const top = el.getBoundingClientRect().top
    el.style.height = "auto"
    el.style.bottom = "auto"
    if (Math.abs(el.getBoundingClientRect().top - top) > 1) el.style.transform = "none"
  })
  await page.waitForTimeout(300)
}
/** One item of the open request: its row, its details opened or closed, its status button. */
const named = (name) => new RegExp(`^(Asked as: )?${name}$`)
export const row = (page, name) => inWindow(page).locator("[data-testid=requested-item]", { has: page.getByText(named(name)) }).first()
export const press = async (page, name) => {
  await row(page, name).getByText(named(name)).first().click()
  await page.waitForTimeout(800)
}
/** An item with its details open, its buttons on the screen and named for the finger. */
const opened = async (page, name, share = 0.62) => {
  const group = inWindow(page).getByRole("group", { name: `Purchasing actions for ${name}` })
  await scrollTo(group, share)
  await mark(group, "x-buttons")
  for (const [button, as] of [["Attach P0", "x-attach"], ["Replace", "x-replace"]]) await mark(group.getByRole("button", { name: button }), as)
  await page.waitForTimeout(300)
}
const statusOf = (page, name) => inWindow(page).locator(`[aria-label='Change status of ${name}']`)
/** The list of items, from its heading down. */
export const toList = async (page, key = "s0", share = 0.12) => {
  const section = inWindow(page).locator(`[data-testid=requested-section-${key}]`)
  await mark(section, "x-list")
  await scrollTo(section, share)
  await page.waitForTimeout(300)
}
export const chat = async (page) => {
  // A page opened again keeps its chat open.
  if (!(await page.locator("[data-testid=request-message]").count())) await inWindow(page).getByRole("button", { name: "Chat", exact: true }).click()
  await page.getByText(/^\d+ members?$/).first().waitFor()
  await page.waitForTimeout(1000)
}

/** "S0" and "P0" said with a zero, as people say them; the caption keeps them as written. */
const finished = (tutorials) =>
  Object.fromEntries(
    Object.entries(tutorials).map(([key, { lines, ...rest }]) => [key, { ...rest, lines: lines.map((line) => (/\b[SP]0s?\b/.test(line.text) ? { ...line, say: line.text.replace(/\b([SP])0(s?)\b/g, "$1 zero$2") } : line)) }]),
  )

/** The made-up business, for this module and for canvass.mjs. */
export const start = async () => {
  await seed()
  S = await buying()
  return S
}

export default {
  seed: start,
  tutorials: finished({
    "help-ask-purchasing": {
      number: "18.1",
      title: "How do I ask Purchasing to buy something?",
      level: "basic",
      action,
      steps: [
        "Open Purchase Requests and press New Purchase Request.",
        "Type what it is for, then the product, the quantity and the unit.",
        "In Details, add the brand, the size or a link, so Purchasing buys the right one.",
        "Need more than one thing? Press Add another item.",
        "Press Send to Purchasing. Your request opens, so you can follow it.",
      ],
      lines: [
        { text: "Do you need something for work? Ask Purchasing to buy it. Anyone can.", do: [{ show: "page" }] },
        { text: "Tap New Purchase Request.", do: [{ tap: "New Purchase Request", then: "form", how: "up", on: "New" }] },
        { text: "Say what it's for. Then type the product, how many, and the unit.", do: [{ show: "typed", on: "Say" }, { ring: "css:.x-item", on: "product", pad: 4 }] },
        { text: "In Details, add the brand, the size, or a link, so they buy the right one.", do: [{ ring: "css:.x-details", on: "Details", pad: 8 }] },
        { text: "Now tap Send to Purchasing.", do: [{ tap: "Send to Purchasing", then: "sent", how: "up", on: "Send" }] },
        { text: "Purchasing gets a notice, and so do the people who approve requests.", pause: 1, do: [{ ring: "Next move*", on: "approve", pad: 4 }] },
      ],
      async record({ open, shot }) {
        await clean()
        const page = await open("ben", "/purchasing", "New Purchase Request")
        await shot(page, "page")
        await page.getByRole("button", { name: "New Purchase Request" }).click()
        await page.waitForTimeout(800)
        await shot(page, "form")
        const form = inWindow(page)
        await form.getByPlaceholder(/Printer toner/).fill("Tape for the packing table")
        await form.getByPlaceholder("What do you need?").fill("Packing tape")
        await form.locator("input[type=number]").fill("24")
        await form.locator("fieldset").getByRole("combobox").last().click()
        await page.getByRole("option", { name: "roll", exact: true }).click()
        await form.getByPlaceholder("Brand, specs, a link").fill("Clear, 2 inches wide")
        await page.waitForTimeout(400)
        await mark(form.locator("fieldset"), "x-item")
        await mark(form.getByPlaceholder("Brand, specs, a link"), "x-details")
        await shot(page, "typed")
        await form.getByRole("button", { name: "Send to Purchasing" }).click()
        await page.getByText(/ of 1 ready/).first().waitFor()
        await page.waitForTimeout(6500)
        await shot(page, "sent")
      },
    },
    "help-follow-purchase": {
      number: "18.2",
      title: "How do I follow my Purchase Request?",
      level: "basic",
      action,
      steps: [
        "Your requests are in Purchase Requests. Approval says if it was approved. Buyer says who is buying it.",
        "Press the request to see each thing you asked for and its status.",
        "Press the speech bubble to open its Chat. It also lists everything that happened to the request.",
        "Type your question and press Send. The Buyer gets a notice.",
        "Look here now and then: there may be no notice at the moment something is ordered.",
      ],
      lines: [
        { text: "You asked for something. Has it been bought yet?", do: [{ show: "page" }] },
        { text: "Here you see if it was approved, and who is buying it.", do: [{ ring: "css:.x-row", on: "see", pad: 4 }] },
        { text: "Tap your request. Each thing you asked for has its own status.", do: [{ tap: "Tape and boxes for the warehouse", then: "open", how: "up", on: "Tap" }, { ring: "css:.x-status", on: "status", pad: 6 }] },
        { text: "To ask something, tap the speech bubble.", do: [{ tap: "css:.x-chat", then: "chat", how: "up", on: "tap", look: "css:.x-messages" }] },
        { text: "Type your question, and tap Send. The Buyer gets a notice.", do: [{ show: "typed", on: "Type", look: "css:.x-box" }, { tap: "css:.x-send", then: "sent", on: "Send", look: "css:.x-last" }] },
        { text: "The chat also keeps everything that happened to your request.", pause: 1, do: [{ ring: "css:.x-messages", on: "everything", pad: 2 }] },
      ],
      async record({ open, shot }) {
        await clean()
        const id = await ask("ben", "Tape and boxes for the warehouse", TAPE, { yes: true, buyer: true })
        await rpc("dan", "purchase_request_set_item_status", { p_item_id: (await itemsOf(id))["Packing tape"], p_status: "to_purchase" })
        await officeHours()
        const page = await open("ben", "/purchasing", "Tape and boxes")
        await mark(page.locator("[data-testid=queue-row]"), "x-row")
        await shot(page, "page")
        await page.locator("[data-testid=queue-row]").click()
        await inWindow(page).getByText(/ of 2 ready/).first().waitFor()
        await page.waitForTimeout(1500)
        await toTop(page)
        const marks = async () => {
          await mark(inWindow(page).getByRole("button", { name: "Chat", exact: true }), "x-chat")
          await mark(inWindow(page).locator("[aria-label='Change status of Packing tape']"), "x-status")
        }
        await marks()
        await shot(page, "open")
        const chatMarks = async () => {
          await mark(page.locator("[data-testid=request-message]").first().locator("xpath=.."), "x-messages")
          await mark(page.locator("[data-testid=request-message]").last(), "x-last")
          await mark(page.getByPlaceholder(/Message the request/), "x-box")
          await mark(page.getByRole("button", { name: /^Send/ }).last(), "x-send")
        }
        await chat(page)
        await chatMarks()
        await shot(page, "chat")
        await page.getByPlaceholder(/Message the request/).fill("Hi Dan, when will the tape arrive?")
        await page.waitForTimeout(300)
        await shot(page, "typed")
        await page.getByRole("button", { name: /^Send/ }).last().click()
        await page.waitForTimeout(1500)
        await officeHours()
        await again(page)
        await chat(page)
        await chatMarks()
        await shot(page, "sent")
      },
    },
    "help-item-status": {
      number: "18.3",
      title: "What does each item's status mean?",
      level: "basic",
      action,
      steps: [
        "Not checked: Purchasing has not looked at it yet. Available: it is already in the warehouse.",
        "To purchase: it has to be bought. Still canvassing: they are comparing suppliers.",
        "Purchased: it is on a confirmed order. Received: it arrived.",
        "Cannot source: they could not find it. Cancelled: it was dropped.",
        "The line at the top counts what is ready: Available and Received. Finished items fold away under done; press show to see them.",
      ],
      lines: [
        { text: "Every item in a request has its own status. Here is what they mean.", do: [{ show: "page" }] },
        { text: "Not checked: nobody has looked yet. Available: we already have it in the warehouse.", do: [{ rows: [["Not checked", "Nobody has looked yet", "#8b8d98"], ["Available", "Already in the warehouse", "#12a594"]], says: ["Not", "Available"], on: "Not" }] },
        { text: "To purchase: it has to be bought. Still canvassing: they're comparing suppliers.", do: [{ rows: [["To purchase", "It has to be bought", "#ffb224"], ["Still canvassing", "Comparing suppliers", "#6e56cf"]], says: ["To", "Still"], on: "To" }] },
        { text: "Purchased: it's ordered. Received: it's here.", do: [{ rows: [["Purchased", "Ordered", "#0091ff"], ["Received", "It's here", "#30a46c"]], says: ["Purchased", "Received"], on: "Purchased" }] },
        { text: "Cannot source means they couldn't find it. Cancelled means it was dropped.", do: [{ rows: [["Cannot source", "They couldn't find it", "#e5484d"], ["Cancelled", "It was dropped", "#8e8c99"]], says: ["Cannot", "Cancelled"], on: "Cannot" }] },
        { text: "The count at the top is what's ready now. Finished items fold away. Tap show to see them.", pause: 1, do: [{ show: "page", on: "count", look: "css:.x-ready" }, { ring: "css:.x-ready", on: "top", pad: 2 }, { tap: "show", then: "done", on: "Tap", look: "Marker pen" }] },
      ],
      async record({ open, shot }) {
        await clean()
        const id = await ask("ben", "Supplies for the warehouse", [["Label printer", 1, "unit"], ["Marker pen", 12, "pc"], ["Shipping box", 50, "pc"], ["Packing tape", 24, "roll"]], { yes: true, buyer: true })
        await db((c) =>
          c.query(
            "update purchase_request_items set status = v.s, po_number = v.po, po_state = case when v.po is null then null else 'confirmed' end, po_ordered = quantity, po_received = case when v.s = 'received' then quantity else 0 end from (values ('Packing tape','available',null),('Shipping box','purchased','P90511'),('Marker pen','received','P90510'),('Label printer','still_canvassing',null)) v(n,s,po) where name = v.n and request_id = $1",
            [id],
          ),
        )
        await officeHours()
        const page = await openRequest(open, "ben", id)
        await toTop(page)
        await mark(inWindow(page).locator("[data-testid=ready-bar]"), "x-ready")
        await shot(page, "page")
        await inWindow(page).getByRole("button", { name: "show", exact: true }).click()
        await page.waitForTimeout(600)
        await scrollTo(inWindow(page).getByText("Marker pen", { exact: true }).first(), 0.6)
        await shot(page, "done")
      },
    },
    "help-ask-several-products": {
      number: "18.4",
      title: "Can I ask for several products at once?",
      level: "everyday",
      action,
      steps: [
        "Open the request and press Ask for a product. Anyone on the request can.",
        "Type a few letters and pick the product from Odoo's list. Set the quantity.",
        "Press Add another product for the next one. If Odoo doesn't have it, type it in your own words and describe it.",
        "Press Send requests. They all go in together, under Other requests, as Not checked.",
      ],
      lines: [
        { text: "Need a few more things on this request? Add them all at once.", do: [{ show: "page" }] },
        { text: "Tap Ask for a product.", do: [{ tap: "Ask for a product", then: "form", how: "up", on: "Tap" }] },
        { text: "Type a few letters, then pick the product from Odoo's list.", do: [{ show: "list", on: "Type" }, { tap: "[RR50] Rescue rope 50 m", then: "picked", on: "pick" }] },
        { text: "For the next one, tap Add another product.", do: [{ tap: "Add another product", then: "two", on: "tap", look: "css:.x-second" }] },
        { text: "Not in Odoo? Just type it in your own words, and describe it.", do: [{ show: "words", on: "Just", look: "css:.x-second" }] },
        { text: "Tap Send 2 requests. Both are now under Other requests.", pause: 1, do: [{ tap: "Send 2 requests", then: "sent", how: "down", on: "Tap", look: "css:.x-other" }, { ring: "css:.x-other", on: "Other", pad: 2 }] },
      ],
      async record({ open, shot }) {
        await clean()
        const id = await dealRequest("tower")
        functions["odoo-product-search"] = ({ query }) => ({
          success: true,
          products: /^rescue rope$/i.test(query) ? [{ id: 801, name: "Rescue rope 50 m", code: "RR50" }, { id: 802, name: "Rescue rope 100 m", code: "RR100" }] : [],
        })
        const page = await openRequest(open, "ana", id)
        await toTop(page)
        await shot(page, "page")
        await page.getByRole("button", { name: "Ask for a product" }).click()
        await page.waitForTimeout(800)
        await shot(page, "form")
        const form = inWindow(page)
        await form.getByRole("combobox", { name: "What do you need?" }).fill("rescue rope")
        await page.getByRole("option").first().waitFor()
        await page.waitForTimeout(300)
        await shot(page, "list")
        await page.getByRole("option").first().getByRole("button").dispatchEvent("mousedown")
        await form.locator("input[type=number]").fill("4")
        await page.waitForTimeout(500)
        await shot(page, "picked")
        await form.getByRole("button", { name: "Add another product" }).click()
        await page.waitForTimeout(500)
        const second = form.locator("fieldset").nth(1)
        await mark(second, "x-second")
        await scrollTo(second, 0.12)
        await page.waitForTimeout(300)
        await shot(page, "two")
        await second.getByRole("combobox", { name: "What do you need?" }).fill("Bag for the rope")
        await second.locator("input[type=number]").fill("4")
        await second.locator("textarea").fill("Waterproof, with shoulder straps")
        await page.waitForTimeout(800)
        await shot(page, "words")
        await form.getByRole("button", { name: "Send 2 requests" }).click()
        await page.getByText("Bag for the rope").first().waitFor()
        await page.waitForTimeout(6500)
        const other = inWindow(page).locator("[data-testid=requested-section-other]")
        await mark(other, "x-other")
        await scrollTo(other, 0.25)
        await page.waitForTimeout(300)
        await shot(page, "sent")
        delete functions["odoo-product-search"]
      },
    },
    "help-request-for-project": {
      number: "18.5",
      title: "How do I say which project it's for?",
      level: "everyday",
      action,
      steps: [
        "Press New Purchase Request and find the box For a project (optional).",
        "Type the SOR number, the SO number or the project's name, then press Pick.",
        "For now, only Purchasing and the people on the Warehouse list can search here. Anyone else: write the project's number in What is it for?",
        "The deal's own team sees it on that SOR, in the PMS tab, under Direct requests for this project. The project's list of products stays the same.",
      ],
      lines: [
        { text: "Are you buying something for a project? You can say which one.", do: [{ show: "form" }] },
        { text: "Under For a project, type its number or its name.", do: [{ show: "found", on: "Under", look: "css:.x-project" }, { ring: "css:.x-project", on: "type", pad: 6 }] },
        { text: "When it shows up, tap Pick.", do: [{ tap: "Pick", then: "picked", on: "tap", look: "css:.x-project" }] },
        { text: "Only Purchasing and the Warehouse list can search here. If you can't, write the project's number up here instead.", do: [{ ring: "css:.x-what", on: "up", pad: 6 }] },
        { text: "Fill in the rest, and tap Send to Purchasing.", do: [{ show: "filled", on: "Fill" }, { tap: "Send to Purchasing", then: "sor", how: "side", on: "Send", look: "css:.x-direct" }] },
        { text: "The deal's team now sees it on the project. The project's own list of products stays the same.", pause: 1, do: [{ person: "Ana, on the deal's team", on: "team" }, { ring: "css:.x-direct", on: "sees", pad: 10 }] },
      ],
      async record({ open, shot }) {
        await clean()
        const page = await open("ben", "/purchasing", "New Purchase Request")
        await page.getByRole("button", { name: "New Purchase Request" }).click()
        await page.waitForTimeout(800)
        const form = inWindow(page)
        const marks = async () => {
          await mark(form.getByText("For a project (optional)").locator("xpath=ancestor::div[contains(@class,'space-y-1.5')][1]"), "x-project")
          await mark(form.getByPlaceholder(/Printer toner/), "x-what")
        }
        await form.getByPlaceholder(/Printer toner/).fill("Straps to tie the boxes")
        await marks()
        await shot(page, "form")
        await form.getByPlaceholder(/SOR number/).fill("Fall protection")
        await form.getByRole("button", { name: "Pick" }).waitFor()
        await page.waitForTimeout(400)
        await marks()
        await shot(page, "found")
        await form.getByRole("button", { name: "Pick" }).click()
        await page.waitForTimeout(400)
        await marks()
        await shot(page, "picked")
        await form.getByPlaceholder("What do you need?").fill("Cargo strap")
        await form.locator("input[type=number]").fill("6")
        await page.waitForTimeout(300)
        await marks()
        await shot(page, "filled")
        await form.getByRole("button", { name: "Send to Purchasing" }).click()
        await page.getByText(/ of 1 ready/).first().waitFor()
        const sor = await open("ana", `/sors?record=${S.tower}`, "Fall protection")
        await sor.waitForTimeout(3000)
        await inWindow(sor).getByText("PMS", { exact: true }).first().click()
        const direct = sor.locator("section[aria-label='Direct requests for this project']")
        await direct.waitFor()
        await sor.waitForTimeout(1500)
        await scrollTo(direct, 0.35)
        await mark(direct, "x-direct")
        await sor.waitForTimeout(300)
        await shot(sor, "sor")
      },
    },
    "help-edit-purchase-item": {
      number: "18.6",
      title: "Can I change or remove something I asked for?",
      level: "everyday",
      action,
      steps: [
        "Open the request and press the item, so its details open.",
        "Press Edit to change the product, the quantity or the description, then Save.",
        "Press Remove if you don't need it anymore, and press Remove again to confirm.",
        "The Chat keeps a line about each change, and the Buyer gets a notice.",
        "Products under From the S0 are changed on the S0, not here.",
      ],
      lines: [
        { text: "Asked for the wrong number? Tap the item to open it.", do: [{ show: "page" }, { tap: "Packing tape", then: "item", on: "Tap", look: "css:.x-buttons" }] },
        { text: "Tap Edit, change it, and tap Save.", do: [{ tap: "css:.x-edit", then: "edit", how: "up", on: "Edit", look: "css:.x-qty" }, { tap: "Save", then: "saved", how: "down", on: "Save", look: "css:.x-item" }] },
        { text: "Don't need the boxes anymore? Open that item the same way.", do: [{ show: "second", on: "Open", look: "css:.x-buttons" }] },
        { text: "Tap Remove. The ERP asks if you're sure, so tap Remove once more.", do: [{ tap: "css:.x-remove", then: "sure", on: "Remove", look: "css:.x-yes" }, { tap: "css:.x-yes", then: "gone", on: "once", look: "css:.x-list" }] },
        { text: "The Buyer gets a notice, and the chat says what changed.", pause: 1, do: [{ show: "chat", how: "up", on: "chat", look: "css:.x-last" }, { ring: "css:.x-last", on: "changed", pad: 4 }] },
      ],
      async record({ open, shot }) {
        await clean()
        const id = await ask("ben", "Tape and boxes for the warehouse", TAPE, { yes: true, buyer: true })
        await officeHours()
        const page = await openRequest(open, "ben", id)
        const row = (name) => inWindow(page).locator("[data-testid=requested-item]", { hasText: name })
        const list = async () => {
          const section = inWindow(page).locator("[data-testid=requested-section-other]")
          await mark(section, "x-list")
          await scrollTo(section, 0.1)
          await page.waitForTimeout(300)
        }
        const buttons = async (name) => {
          const group = inWindow(page).getByRole("group", { name: `Change ${name}` })
          await scrollTo(group, 0.6)
          await mark(group, "x-buttons")
          await mark(group.getByRole("button", { name: "Edit" }), "x-edit")
          await mark(group.getByRole("button", { name: "Remove" }), "x-remove")
          await page.waitForTimeout(300)
        }
        await list()
        await shot(page, "page")
        await row("Packing tape").getByText("Packing tape").first().click()
        await page.waitForTimeout(700)
        await buttons("Packing tape")
        await shot(page, "item")
        await inWindow(page).getByRole("group", { name: "Change Packing tape" }).getByRole("button", { name: "Edit" }).click()
        await page.waitForTimeout(900)
        await inWindow(page).locator("input[type=number]").fill("36")
        await mark(inWindow(page).locator("input[type=number]"), "x-qty")
        await shot(page, "edit")
        await inWindow(page).getByRole("button", { name: "Save" }).click()
        await inWindow(page).getByText("×36 roll").first().waitFor()
        await page.waitForTimeout(6500)
        await list()
        await mark(row("Packing tape"), "x-item")
        await shot(page, "saved")
        await row("Packing tape").getByText("Packing tape").first().click()
        await row("Shipping box").getByText("Shipping box").first().click()
        await page.waitForTimeout(700)
        await buttons("Shipping box")
        await shot(page, "second")
        await inWindow(page).getByRole("group", { name: "Change Shipping box" }).getByRole("button", { name: "Remove" }).click()
        await page.waitForTimeout(700)
        await mark(page.getByRole("button", { name: "Remove", exact: true }).last(), "x-yes")
        await shot(page, "sure")
        await page.getByRole("button", { name: "Remove", exact: true }).last().click()
        await inWindow(page).getByText(/of 1 ready/).waitFor()
        await page.waitForTimeout(6500)
        await list()
        await shot(page, "gone")
        await officeHours()
        await again(page)
        await chat(page)
        await mark(page.locator("[data-testid=request-message]").last(), "x-last")
        await shot(page, "chat")
      },
    },
    "help-approve-purchase": {
      number: "18.7",
      title: "How do I approve or decline a Purchase Request?",
      level: "everyday",
      action,
      steps: [
        "If you are on the approvers list, you get a notice when a request comes in. Open it from the notice.",
        "Read what they need. Then press Your move at the bottom of the screen.",
        "Press Approve, and Approve again to confirm. One yes covers every item, even ones added later.",
        "To say no, press Decline and type your reason. The person who asked and the Buyer are told.",
        "You can change your answer later, in the same place. Declining does not block buying: the Buyer is asked first.",
      ],
      lines: [
        { text: "Someone wants to buy something, and it needs your yes. Read what they need first.", do: [{ show: "page" }, { ring: "css:.x-list", on: "Read", pad: 2 }] },
        { text: "Then tap Your move, at the bottom.", do: [{ tap: "css:.x-move", then: "move", how: "up", on: "Your", look: "Approve or decline this request." }] },
        { text: "Tap Approve, then Approve again. Your yes covers every item, even ones added later.", do: [{ tap: "css:.x-approve", then: "sure", on: "Approve" }, { tap: "css:.x-yes", then: "yes", on: "again", look: "css:.x-step" }] },
        { text: "Is it a no? Tap Decline instead, and type your reason.", do: [{ show: "move", on: "no", look: "Decline" }, { tap: "Decline", then: "decline", how: "up", on: "Decline", look: "css:textarea" }, { show: "reason", on: "type", look: "css:textarea" }] },
        { text: "The person who asked, and the Buyer, are told your answer and why.", do: [{ tap: "css:.x-no", then: "no", how: "down", on: "told", look: "css:.x-step" }] },
        { text: "Changed your mind? You can still change your answer here.", pause: 1, do: [{ ring: "css:.x-other", on: "change", pad: 8 }] },
      ],
      async record({ open, shot }) {
        await clean()
        const requests = [await ask("ben", "Tape and boxes for the warehouse", TAPE, { buyer: true }), await ask("ben", "Tape and boxes for the warehouse", TAPE, { buyer: true })]
        await officeHours()
        const view = async (id) => {
          const page = await openRequest(open, "cara", id)
          await toTop(page)
          await mark(inWindow(page).locator("[data-testid=requested-section-other]"), "x-list")
          await mark(page.getByText(/^(Your|Next) move ·/).last(), "x-move")
          return page
        }
        const move = async (page) => {
          await page.getByText(/^(Your|Next) move ·/).last().click()
          await page.waitForTimeout(900)
          await mark(page.getByText("Request approval", { exact: true }).last().locator("xpath=ancestor::button[1]"), "x-step")
        }
        const button = (page, name) => page.getByRole("button", { name, exact: true }).last()
        const answered = async (page, words) => {
          await page.getByText(words).last().waitFor()
          await page.waitForTimeout(1200)
          await officeHours()
          await again(page)
          await toTop(page)
          await move(page)
        }
        const yes = await view(requests[0])
        await shot(yes, "page")
        await move(yes)
        await mark(button(yes, "Approve"), "x-approve")
        await shot(yes, "move")
        await button(yes, "Approve").click()
        await yes.waitForTimeout(800)
        await mark(button(yes, "Approve"), "x-yes")
        await shot(yes, "sure")
        await button(yes, "Approve").click()
        await answered(yes, /Nothing else is needed/)
        await shot(yes, "yes")
        const no = await view(requests[1])
        await move(no)
        await button(no, "Decline").click()
        await no.waitForTimeout(900)
        await shot(no, "decline")
        await no.locator("textarea").last().fill("We still have two boxes of tape in the stockroom.")
        await mark(button(no, "Decline"), "x-no")
        await shot(no, "reason")
        await button(no, "Decline").click()
        await answered(no, /You declined it/)
        await mark(button(no, "Approve"), "x-other")
        await shot(no, "no")
      },
    },
    "help-take-purchase": {
      number: "18.8",
      title: "I'm the Buyer. How do I work through a request?",
      level: "everyday",
      action,
      steps: [
        "In Purchase Requests, find one with no Buyer and press Take. Now it's yours, and the person who asked is told.",
        "Open it and check each item. Press its status to change it.",
        "Already in the warehouse? Choose Available. Has to be bought? Choose To purchase.",
        "Comparing suppliers is done in Canvass. Purchased and Received are never chosen by hand: they follow the P0 you attach.",
        "Can't find it anywhere? Choose Cannot source. That closes the item.",
      ],
      lines: [
        { text: "You buy for the company. Requests with a Take button have no Buyer yet.", do: [{ show: "page" }, { ring: "Take", on: "Take", pad: 6 }] },
        { text: "Tap Take, and it's yours. Then open it.", do: [{ tap: "Take", then: "taken", on: "Take", look: "css:.x-row" }, { tap: "Tape and boxes for the warehouse", then: "open", how: "up", on: "open" }] },
        { text: "Check each item. Tap its status to change it.", do: [{ tap: "css:.x-tape", then: "menu", on: "Tap", look: "css:.x-menu" }] },
        { text: "Is it in the warehouse? Pick Available. Do we have to buy it? Pick To purchase.", do: [{ ring: "Available", on: "Available", pad: 2 }, { tap: "To purchase", then: "status", on: "purchase", look: "css:.x-tape" }] },
        { text: "Purchased and Received are not here. They follow the P0 you attach later.", do: [{ show: "menu2", on: "Purchased", look: "css:.x-menu" }] },
        { text: "Can't find it anywhere? Pick Cannot source.", pause: 1, do: [{ ring: "Cannot source", on: "Cannot", pad: 2 }] },
      ],
      async record({ open, shot }) {
        await clean()
        await ask("ben", "Tape and boxes for the warehouse", TAPE, { yes: true })
        await officeHours()
        const page = await open("dan", "/purchasing", "Tape and boxes")
        await shot(page, "page")
        await page.getByRole("button", { name: "Take", exact: true }).click()
        await page.locator("[data-testid=queue-row]").getByText("Dan Demo").waitFor()
        await page.waitForTimeout(6000)
        await mark(page.locator("[data-testid=queue-row]"), "x-row")
        await shot(page, "taken")
        await page.locator("[data-testid=queue-row]").click()
        await page.getByText(/ of 2 ready/).first().waitFor()
        await page.waitForTimeout(1500)
        const tape = inWindow(page).locator("[aria-label='Change status of Packing tape']")
        const ready = async () => {
          await scrollTo(tape, 0.4)
          await mark(tape, "x-tape")
          await page.waitForTimeout(300)
        }
        await ready()
        await shot(page, "open")
        await tape.click()
        await page.waitForTimeout(600)
        await mark(page.getByRole("menu"), "x-menu")
        await shot(page, "menu")
        await page.getByRole("menu").getByRole("button", { name: "To purchase" }).click()
        await inWindow(page).getByText(/1 needs buying/).waitFor()
        await page.waitForTimeout(11000)
        await ready()
        await shot(page, "status")
        await tape.click()
        await page.waitForTimeout(600)
        await mark(page.getByRole("menu"), "x-menu")
        await shot(page, "menu2")
      },
    },
    "help-attach-p0": {
      number: "18.9",
      title: "I'm the Buyer. How do I attach the P0?",
      level: "everyday",
      action,
      steps: [
        "In Odoo, write the project's S0 number (or the request's PR number) in the order's Source Document, so the ERP can find it.",
        "Open the request, press the item, and press Attach P0.",
        "Press Choose beside the right P0. Not in the list? Type its number at the bottom.",
        "Press Attach. If the P0 also covers other items, tick them and attach it to those too.",
        "A confirmed P0 makes the item Purchased. When Odoo says everything arrived, it becomes Received.",
      ],
      lines: [
        { text: "You made the order in Odoo. Now connect it to the request.", do: [{ show: "page" }] },
        { text: "Tap the item to open it, then tap Attach P0.", do: [{ tap: "Full body harness", then: "item", on: "Tap", look: "css:.x-buttons" }, { tap: "css:.x-attach", then: "dialog", how: "up", on: "Attach", look: "css:.x-choose" }] },
        { text: "Here are the orders in Odoo that name this project. Choose yours.", do: [{ tap: "css:.x-choose", then: "chosen", on: "Choose", look: "css:.x-choose" }] },
        { text: "Not in the list? Type its number here.", do: [{ ring: "css:.x-type", on: "number", pad: 6 }] },
        { text: "Tap Attach. If it covers other items too, attach it to those as well.", do: [{ tap: "Attach P90511", then: "offer", on: "Tap" }, { tap: "Attach to 1 item", then: "done", on: "well", look: "css:.x-list" }] },
        { text: "They're Purchased now. When Odoo says they arrived, they become Received.", pause: 1, do: [{ ring: "css:.x-list", on: "Purchased", pad: 2 }] },
      ],
      async record({ open, shot }) {
        await clean()
        const id = await dealRequest("tower", { status: "to_purchase" })
        odoo([order("P90511", "North Supply (sample)", [["Full body harness", 30], ["Anchor point", 40]]), order("P90498", "Bay Trading (sample)", [["Tool bag", 5]])])
        const page = await openRequest(open, "dan", id)
        await toList(page)
        await shot(page, "page")
        await press(page, "Full body harness")
        await opened(page, "Full body harness")
        await shot(page, "item")
        await inWindow(page).getByRole("button", { name: "Attach P0" }).first().click()
        await page.getByRole("button", { name: "Choose P90511" }).waitFor()
        await page.waitForTimeout(600)
        await mark(page.getByRole("button", { name: "Choose P90511" }), "x-choose")
        await shot(page, "dialog")
        await page.getByRole("button", { name: "Choose P90511" }).click()
        await mark(page.getByRole("button", { name: "Choose P90511" }), "x-choose")
        await mark(page.getByPlaceholder("P01234"), "x-type")
        await page.waitForTimeout(300)
        await shot(page, "chosen")
        await page.getByRole("button", { name: "Attach P90511" }).click()
        await page.getByText("covers these other items too").waitFor()
        await page.waitForTimeout(6500)
        await shot(page, "offer")
        await page.getByRole("button", { name: "Attach to 1 item" }).click()
        await page.getByRole("button", { name: "Done" }).waitFor()
        await page.waitForTimeout(600)
        await page.getByRole("button", { name: "Done" }).click()
        await page.waitForTimeout(6500)
        await again(page)
        await toList(page)
        await shot(page, "done")
      },
    },
    "help-change-many-items": {
      number: "18.10",
      title: "Can I change many items at once?",
      level: "everyday",
      action,
      steps: [
        "Tick the small box beside each item. A bar appears on top.",
        "Press the status you want. The bar offers only what fits every ticked item.",
        "Made a mistake? Press Undo in the green notice. It stays for about ten seconds.",
        "Cannot source and Cancelled ask for one reason, kept in the Chat for every item.",
      ],
      lines: [
        { text: "Ten items to update? You don't have to open them one by one.", do: [{ show: "page" }] },
        { text: "Tick the small box beside each one. A bar shows up on top.", do: [{ tap: "css:.x-tick", then: "ticked", on: "Tick", look: "css:.x-list" }, { ring: "css:.x-bar", on: "bar", pad: 4 }] },
        { text: "Tap the new status, and all of them change together.", do: [{ tap: "css:.x-buy", then: "changed", on: "Tap", look: "css:.x-list" }] },
        { text: "Oops, wrong one? Tap Undo in the notice, within ten seconds.", do: [{ tap: "Undo", then: "back", on: "Undo", look: "css:.x-list" }] },
        { text: "If you cancel many items, the ERP asks for one reason, and the chat keeps it.", pause: 1, do: [{ show: "reason", how: "up", on: "cancel", look: "css:.x-why" }] },
      ],
      async record({ open, shot }) {
        await clean()
        const id = await dealRequest("tower")
        const page = await openRequest(open, "dan", id)
        const tick = async () => {
          for (const name of ["Full body harness", "Anchor point", "Safety helmet"]) await page.getByRole("checkbox", { name: `Select ${name}` }).click()
          await page.waitForTimeout(500)
        }
        await toList(page, "s0", 0.4)
        await mark(page.getByRole("checkbox", { name: /^Select / }).first(), "x-tick")
        await shot(page, "page")
        await tick()
        const bar = page.getByRole("region", { name: "Change many lines" })
        await mark(bar, "x-bar")
        await mark(bar.getByRole("button", { name: "To purchase" }), "x-buy")
        await toList(page, "s0", 0.4)
        await shot(page, "ticked")
        await bar.getByRole("button", { name: "To purchase" }).click()
        await page.getByRole("button", { name: "Undo" }).waitFor()
        await page.waitForTimeout(600)
        await toList(page, "s0", 0.4)
        await withNotice(page)
        await shot(page, "changed")
        await page.getByRole("button", { name: "Undo" }).click()
        await inWindow(page).getByText(/3 have not been checked/).waitFor()
        await page.waitForTimeout(6500)
        await toList(page, "s0", 0.4)
        await shot(page, "back")
        await tick()
        await bar.getByRole("button", { name: "Cancelled" }).click()
        await page.waitForTimeout(700)
        await inWindow(page).locator("textarea").fill("The client no longer needs these")
        await mark(inWindow(page), "x-why")
        await shot(page, "reason")
      },
    },
    "help-request-members": {
      number: "18.11",
      title: "How do I add someone to a Purchase Request?",
      level: "everyday",
      action,
      steps: [
        "Only Purchasing people on the request, and the Super Admin, can add or remove members. Anyone else: ask the Buyer.",
        "Open the request and press the button with the two people. Members opens.",
        "Press Add member and pick the person. They can now see the request, use its Chat and ask for products.",
        "They get no notice when you add them, so tell them, or mention them in the Chat with @.",
        "To take someone off, press the x beside their name, then Remove. The Buyer can't be removed.",
      ],
      lines: [
        { text: "Should a coworker follow this request too? Add them to it.", do: [{ show: "page" }] },
        { text: "Tap the button with the two people, then tap Add member.", do: [{ tap: "css:.x-members", then: "members", how: "up", on: "Tap", look: "css:.x-people" }, { tap: "Add member", then: "adding", on: "Add", look: "css:.x-people" }] },
        { text: "Pick their name. Now they can see the request and use its chat.", do: [{ show: "names", on: "Pick", look: "Gina Demo" }, { tap: "Gina Demo", then: "added", on: "name", look: "css:.x-people" }] },
        { text: "They don't get a notice, so tell them.", do: [{ ring: "css:.x-gina", on: "They", pad: 4 }] },
        { text: "To take someone off, tap the X beside the name.", do: [{ tap: "css:.x-off", then: "sure", on: "X", look: "css:.x-yes" }] },
        { text: "Only Purchasing on this request, or the Super Admin, can do this.", pause: 1, do: [{ show: "added", on: "Purchasing", look: "css:.x-people" }, { ring: "css:.x-people", on: "Super", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await clean()
        const id = await ask("ben", "Tape and boxes for the warehouse", TAPE, { yes: true, buyer: true })
        await officeHours()
        const page = await openRequest(open, "dan", id)
        await toTop(page)
        await mark(inWindow(page).getByRole("button", { name: "Members" }), "x-members")
        await shot(page, "page")
        await inWindow(page).getByRole("button", { name: "Members" }).click()
        await page.getByRole("button", { name: "Add member" }).waitFor()
        await page.waitForTimeout(1000)
        const panel = page.locator("section[aria-label=Members]")
        const marks = () => mark(panel, "x-people")
        await marks()
        await shot(page, "members")
        await page.getByRole("button", { name: "Add member" }).click()
        await page.waitForTimeout(500)
        await marks()
        await shot(page, "adding")
        await panel.getByRole("combobox").click()
        await page.waitForTimeout(600)
        await shot(page, "names")
        await page.getByRole("option", { name: "Gina Demo" }).click()
        await panel.getByText("Gina Demo").waitFor()
        await page.waitForTimeout(1000)
        await marks()
        await mark(page.locator("[data-testid=request-member]", { hasText: "Gina" }), "x-gina")
        await mark(page.getByRole("button", { name: "Remove Gina Demo" }), "x-off")
        await shot(page, "added")
        await page.getByRole("button", { name: "Remove Gina Demo" }).click()
        await page.waitForTimeout(800)
        await mark(page.getByRole("button", { name: "Remove", exact: true }), "x-yes")
        await shot(page, "sure")
      },
    },
    "help-buy-before-approval": {
      number: "18.12",
      title: "The request isn't approved yet. Can I still buy?",
      level: "tricky",
      action,
      steps: [
        "Yes. Approval never blocks buying, but the ERP asks you first.",
        "When you attach a P0, it says the request isn't approved yet, or who declined it and why.",
        "Press Cancel to wait for the answer. Press Buy anyway only if it really can't wait.",
        "If the item becomes Purchased, the Chat keeps a note: Bought without approval, or Bought after a decline.",
      ],
      lines: [
        { text: "You're the Buyer, and this request is still waiting for approval.", do: [{ show: "page" }, { ring: "css:.x-row", on: "waiting", pad: 4 }] },
        { text: "You attach the P0 anyway. The ERP stops and asks you first.", do: [{ show: "dialog", how: "up", on: "attach", look: "Attach P90513" }, { tap: "Attach P90513", then: "sure", on: "stops", look: "css:.x-go" }] },
        { text: "Can it wait? Tap Cancel, and nothing changes.", do: [{ ring: "Cancel", on: "Cancel", pad: 4 }] },
        { text: "Is it urgent? Tap Buy anyway, and the item becomes Purchased.", do: [{ tap: "css:.x-go", then: "bought", how: "down", on: "Buy", look: "css:.x-list" }] },
        { text: "But everyone on the request can see it. The chat says: bought without approval.", pause: 1, do: [{ show: "chat", how: "up", on: "chat", look: "css:.x-last" }, { ring: "css:.x-last", on: "bought", pad: 4 }] },
      ],
      async record({ open, shot }) {
        await clean()
        const id = await ask("ben", "Tape for the packing table", [TAPE[0]], { buyer: true })
        await rpc("dan", "purchase_request_set_item_status", { p_item_id: (await itemsOf(id))["Packing tape"], p_status: "to_purchase" })
        const { pr } = await db(async (c) => (await c.query("select pr_number pr from purchase_requests where id = $1", [id])).rows[0])
        odoo([order("P90513", "Bay Trading (sample)", [["Packing tape", 24]], { origin: pr })])
        await officeHours()
        const list = await open("dan", "/purchasing", "Tape for the packing table")
        await mark(list.locator("[data-testid=queue-row]"), "x-row")
        await shot(list, "page")
        const page = await openRequest(open, "dan", id)
        await press(page, "Packing tape")
        await inWindow(page).getByRole("button", { name: "Attach P0" }).first().click()
        await page.getByRole("button", { name: "Choose P90513" }).click()
        await page.waitForTimeout(400)
        await shot(page, "dialog")
        await page.getByRole("button", { name: "Attach P90513" }).click()
        await page.waitForTimeout(800)
        await mark(page.getByRole("button", { name: "Buy anyway" }), "x-go")
        await shot(page, "sure")
        await page.getByRole("button", { name: "Buy anyway" }).click()
        await inWindow(page).getByText(/1 is on P90513/).waitFor()
        await page.waitForTimeout(6500)
        await officeHours()
        await again(page)
        await toList(page, "other", 0.3)
        await shot(page, "bought")
        await chat(page)
        await mark(page.locator("[data-testid=request-message]").last(), "x-last")
        await shot(page, "chat")
      },
    },
    "help-edit-is-off": {
      number: "18.13",
      title: "Why can't I edit an item anymore?",
      level: "tricky",
      action,
      steps: [
        "Edit and Remove turn gray once a P0 is attached, because the order is already in Odoo.",
        "Need a different number, but still want the item? Ask the Buyer in the Chat. They change the order in Odoo.",
        "Don't need it anymore? Press the item's status, then Cancel item, and Cancel item again.",
        "A cancelled item can't be reopened. If you need it later, ask for it again.",
        "This does not cancel the order in Odoo, so tell the Buyer too.",
      ],
      lines: [
        { text: "You want to change this item, but Edit and Remove are gray.", do: [{ show: "item" }, { ring: "css:.x-change", on: "Edit", pad: 6 }] },
        { text: "That's because it has a P0. It's already ordered in Odoo.", do: [{ ring: "css:.x-p0", on: "P0", pad: 6 }] },
        { text: "Don't need it anymore? Tap its status, then Cancel item.", do: [{ tap: "css:.x-status", then: "menu", on: "Tap", look: "css:.x-menu" }, { tap: "Cancel item", then: "sure", on: "Cancel", look: "css:.x-yes" }] },
        { text: "Be sure first. A cancelled item can't be opened again.", do: [{ ring: "Purchasing stops working on it*", on: "cancelled", pad: 6 }] },
        { text: "Then tell the Buyer in the chat, because the order in Odoo is still there.", pause: 1, do: [{ tap: "css:.x-yes", then: "cancelled", how: "down", on: "tell", look: "css:.x-chat" }, { ring: "css:.x-chat", on: "chat", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await clean()
        const id = await ask("ben", "Tape and boxes for the warehouse", TAPE, { yes: true, buyer: true })
        const attach = odoo([order("P90514", "Bay Trading (sample)", [["Packing tape", 24]])])
        await attach({ itemIds: [(await itemsOf(id))["Packing tape"]], poNumber: "P90514" })
        await officeHours()
        const page = await openRequest(open, "ben", id)
        await press(page, "Packing tape")
        const status = statusOf(page, "Packing tape")
        const item = async () => {
          const group = inWindow(page).getByRole("group", { name: "Change Packing tape" })
          await scrollTo(status, 0.2)
          await mark(group, "x-change")
          await mark(status, "x-status")
          await mark(row(page, "Packing tape").getByTestId("requested-item-po"), "x-p0")
          await page.waitForTimeout(300)
        }
        await item()
        await shot(page, "item")
        await status.click()
        await page.waitForTimeout(600)
        await mark(page.getByRole("menu"), "x-menu")
        await shot(page, "menu")
        await page.getByRole("menu").getByRole("button", { name: "Cancel item" }).click()
        await page.waitForTimeout(700)
        await mark(page.getByRole("button", { name: "Cancel item" }).last(), "x-yes")
        await shot(page, "sure")
        await page.getByRole("button", { name: "Cancel item" }).last().click()
        await inWindow(page).getByText(/of 1 ready/).waitFor()
        await page.waitForTimeout(11000)
        await toTop(page)
        await mark(inWindow(page).getByRole("button", { name: "Chat", exact: true }), "x-chat")
        await shot(page, "cancelled")
      },
    },
    "help-p0-is-rfq": {
      number: "18.14",
      title: "I attached the P0. Why is it still To purchase?",
      level: "tricky",
      action,
      steps: [
        "Because in Odoo it is still an RFQ: you asked the supplier for a price, but the order isn't confirmed.",
        "The window tells you before you attach it: RFQ: the line stays To purchase.",
        "Confirm the order in Odoo.",
        "Then open the request again. The ERP reads Odoo and the item becomes Purchased. You don't attach it a second time.",
      ],
      lines: [
        { text: "You attached a P0, but the item still says To purchase. Why?", do: [{ show: "rfq" }, { ring: "css:.x-status", on: "To", pad: 6 }] },
        { text: "Look below it. This one is still an RFQ in Odoo.", do: [{ ring: "RFQ P90515", on: "RFQ", pad: 6 }] },
        { text: "You asked for a price, but the order isn't confirmed yet.", do: [{ ring: "css:.x-p0", on: "confirmed", pad: 6 }] },
        { text: "Confirm it in Odoo. Then open this request again.", do: [{ show: "bought", how: "up", on: "open", look: "css:.x-status" }] },
        { text: "It's Purchased now. You don't have to attach it again.", pause: 1, do: [{ ring: "css:.x-status", on: "Purchased", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await clean()
        const id = await dealRequest("tower", { status: "to_purchase" })
        const orders = [order("P90515", "North Supply (sample)", [["Full body harness", 30]], { state: "sent" })]
        const attach = odoo(orders)
        const item = (await itemsOf(id))["Full body harness"]
        await attach({ itemIds: [item], poNumber: "P90515" })
        await officeHours()
        const show = async () => {
          const page = await openRequest(open, "dan", id)
          await press(page, "Full body harness")
          await mark(statusOf(page, "Full body harness"), "x-status")
          await mark(row(page, "Full body harness").getByTestId("requested-item-po"), "x-p0")
          await scrollTo(statusOf(page, "Full body harness"), 0.2)
          await page.waitForTimeout(300)
          return page
        }
        await shot(await show(), "rfq")
        orders[0].state = "purchase"
        const facts = p0Facts(orders[0], ODOO["Full body harness"], [], 30)
        await db((c) => c.query("select purchase_request_sync_po_facts($1, $2, $3)", [demoEmail("dan"), id, JSON.stringify([{ ...facts, item_id: item }])]))
        await officeHours()
        await shot(await show(), "bought")
      },
    },
    "help-short-stock": {
      number: "18.15",
      title: "It's Available, but the stock is short. Now what?",
      level: "tricky",
      action,
      steps: [
        "Each item from the S0 shows how many are free in the warehouse, from the last stock check.",
        "If you choose Available and there aren't enough, the ERP asks why.",
        "Type a short reason and press Mark Available. The Chat keeps it, and the item shows a warning like Now 12 free of 30.",
        "No good reason? Press Keep it, then choose To purchase.",
      ],
      lines: [
        { text: "This item needs 30, but only 12 are free in the warehouse.", do: [{ show: "page" }, { ring: "css:.x-item", on: "only", pad: 2 }] },
        { text: "You can still mark it Available. The ERP just asks you why.", do: [{ show: "menu", on: "mark", look: "css:.x-menu" }, { tap: "Available", then: "ask", on: "Available", look: "css:.x-ask" }] },
        { text: "Maybe more are coming back tomorrow. Type your reason, then tap Mark Available.", do: [{ show: "typed", on: "Type", look: "css:.x-ask" }, { tap: "Mark Available", then: "short", on: "Mark", look: "css:.x-item" }] },
        { text: "The item keeps a warning, and the chat keeps your reason.", do: [{ ring: "css:.x-warn", on: "warning", pad: 6 }, { show: "chat", how: "up", on: "chat", look: "css:.x-last" }] },
        { text: "No good reason? Then pick To purchase instead, so somebody buys the rest.", pause: 1, do: [{ show: "menu", how: "down", on: "pick", look: "css:.x-menu" }, { ring: "To purchase", on: "purchase", pad: 2 }] },
      ],
      async record({ open, shot }) {
        await clean()
        const id = await dealRequest("tower", { free: { "Full body harness": 12, "Anchor point": 55, "Safety helmet": 31 } })
        const page = await openRequest(open, "dan", id)
        const status = statusOf(page, "Full body harness")
        const item = async () => {
          await scrollTo(row(page, "Full body harness"), 0.35)
          await mark(row(page, "Full body harness"), "x-item")
          await page.waitForTimeout(300)
        }
        await item()
        await shot(page, "page")
        await status.click()
        await page.waitForTimeout(600)
        await mark(page.getByRole("menu"), "x-menu")
        await shot(page, "menu")
        await page.getByRole("menu").getByRole("button", { name: "Available", exact: true }).click()
        await page.waitForTimeout(800)
        const window = inWindow(page)
        await mark(window, "x-ask")
        await shot(page, "ask")
        await window.locator("textarea").fill("18 more come back from a job tomorrow")
        await page.waitForTimeout(300)
        await shot(page, "typed")
        await window.getByRole("button", { name: "Mark Available" }).click()
        await page.getByText("1 of 3 ready").first().waitFor()
        await page.waitForTimeout(11000)
        await inWindow(page).getByRole("button", { name: "show", exact: true }).click()
        await page.waitForTimeout(700)
        await press(page, "Full body harness")
        await item()
        await mark(row(page, "Full body harness").getByText("Now 12 free of 30").first(), "x-warn")
        await shot(page, "short")
        await officeHours()
        await again(page)
        await chat(page)
        await mark(page.locator("[data-testid=request-message]").last(), "x-last")
        await shot(page, "chat")
      },
    },
    "help-replace-product": {
      number: "18.16",
      title: "How do I replace a product with another one?",
      level: "tricky",
      action,
      steps: [
        "Only Purchasing can replace a product, and only before it is Received or Cancelled.",
        "Open the item and press Replace. Pick the new product from Odoo, or type it.",
        "Type why, then press Replace product. If you already have its P0, you can add the number here.",
        "The old item is Cancelled, with your reason. The new one joins Other requests, with the same quantity.",
        "The S0 still lists the old product until Sales changes it there.",
      ],
      lines: [
        { text: "The supplier doesn't have it, but there's something just as good.", do: [{ show: "page" }] },
        { text: "Open the item, and tap Replace.", do: [{ show: "item", on: "Open", look: "css:.x-buttons" }, { tap: "css:.x-replace", then: "form", how: "up", on: "Replace" }] },
        { text: "Pick the new product, and say why. Then tap Replace product.", do: [{ show: "filled", on: "Pick", look: "css:.x-form" }, { tap: "Replace product", then: "new", how: "down", on: "tap", look: "css:.x-list" }] },
        { text: "The new one is here, under Other requests, with the same quantity.", do: [{ ring: "css:.x-list", on: "here", pad: 2 }] },
        { text: "The old one is cancelled, with your reason beside it.", do: [{ show: "old", on: "old", look: "css:.x-old" }, { ring: "css:.x-old", on: "cancelled", pad: 2 }] },
        { text: "The S0 still lists the old product, so ask Sales to change it there.", pause: 1, do: [{ ring: "css:.x-s0", on: "still", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await clean()
        const id = await dealRequest("tower", { status: "to_purchase" })
        functions["odoo-product-search"] = ({ query }) => ({ success: true, products: /helmet with/i.test(query) ? [{ id: 811, name: "Helmet with chin strap", code: null }] : [] })
        const page = await openRequest(open, "dan", id)
        await toList(page)
        await shot(page, "page")
        await press(page, "Safety helmet")
        await opened(page, "Safety helmet")
        await shot(page, "item")
        await inWindow(page).getByRole("group", { name: "Purchasing actions for Safety helmet" }).getByRole("button", { name: "Replace" }).click()
        await page.waitForTimeout(900)
        await snug(page)
        await shot(page, "form")
        await page.getByPlaceholder(/Search Odoo/).fill("Helmet with")
        await page.getByRole("option").first().waitFor()
        await page.getByRole("option").first().getByRole("button").dispatchEvent("mousedown")
        await inWindow(page).locator("textarea").fill("The supplier has no stock of the first one")
        await page.waitForTimeout(500)
        await mark(inWindow(page), "x-form")
        await shot(page, "filled")
        await page.getByRole("button", { name: "Replace product" }).click()
        await page.getByText("Helmet with chin strap").first().waitFor()
        await page.waitForTimeout(6500)
        await officeHours()
        await again(page)
        await toList(page, "other", 0.3)
        await shot(page, "new")
        await press(page, "Safety helmet")
        await mark(row(page, "Safety helmet"), "x-old")
        await scrollTo(row(page, "Safety helmet"), 0.2)
        await mark(row(page, "Safety helmet").getByText(/^S0 still lists/).first(), "x-s0")
        await page.waitForTimeout(300)
        await shot(page, "old")
        delete functions["odoo-product-search"]
      },
    },
    "help-is-this-yours": {
      number: "18.17",
      title: "\"Is this from your purchase request?\" What do I answer?",
      level: "tricky",
      action,
      steps: [
        "The ERP asks this when a new product on the S0 looks the same as something already ordered under Other requests.",
        "Press Is this yours? and compare the two: the product and the quantity.",
        "Same product, ordered only once: press Yes, same product. The P0 and its delivery move to the S0 line, and the other request closes.",
        "You need both, or it's something else: press No, they are different. Both stay.",
        "Purchasing and the sales side can answer.",
      ],
      lines: [
        { text: "You see this question on an item: Is this yours? Here's what it means.", do: [{ show: "page" }, { ring: "css:.x-yours", on: "question", pad: 6 }] },
        { text: "Someone already asked for this product, and it's ordered. Now it's on the S0 too.", do: [{ tap: "css:.x-yours", then: "ask", how: "up", on: "already" }] },
        { text: "Is it the same thing, ordered just once? Tap Yes, same product.", do: [{ ring: "css:.x-yes", on: "Yes", pad: 4 }] },
        { text: "Do you need both? Tap No, they are different. Then both stay.", do: [{ ring: "css:.x-no", on: "No", pad: 4 }] },
        { text: "After a yes, the P0 moves to the S0 line, so nobody buys it twice.", pause: 1, do: [{ tap: "css:.x-yes", then: "merged", how: "down", on: "yes", look: "css:.x-item" }, { ring: "css:.x-item", on: "moves", pad: 2 }] },
      ],
      async record({ open, shot }) {
        await clean()
        const id = await dealRequest("tower", { status: "available" })
        await rpc("ana", "purchase_request_add_items", { p_request_id: id, p_items: [{ name: "Rescue rope 50 m", quantity: 4, unit: "roll", purpose: "client", odoo_product_id: 801 }] })
        await db((c) => c.query("update purchase_request_items set odoo_product_id = 801 where request_id = $1 and name = 'Rescue rope 50 m'", [id]))
        ODOO["Rescue rope 50 m"] = 801
        const attach = odoo([order("P90516", "North Supply (sample)", [["Rescue rope 50 m", 4]])])
        await attach({ itemIds: [(await itemsOf(id))["Rescue rope 50 m"]], poNumber: "P90516" })
        await officeHours()
        await db((c) => c.query("insert into sales_opportunity_items (opportunity_id, product_name, unit, quantity, unit_price, sort_order, odoo_product_id, created_at) values ($1, 'Rescue rope 50 m', 'roll', 4, 21000, 9, 801, now() + interval '1 hour')", [S.tower]))
        await officeHours()
        const page = await openRequest(open, "ana", id)
        const line = () => inWindow(page).locator("[data-testid=requested-section-s0] [data-testid=requested-item]", { hasText: "Rescue rope" }).first()
        await line().getByText("Rescue rope 50 m").first().click()
        await page.waitForTimeout(700)
        await scrollTo(line(), 0.3)
        await mark(page.getByRole("button", { name: /yours\? Compare/ }), "x-yours")
        await page.waitForTimeout(300)
        await shot(page, "page")
        await page.getByRole("button", { name: /yours\? Compare/ }).click()
        await page.waitForTimeout(900)
        await snug(page)
        await mark(page.getByRole("button", { name: "Yes, same product" }), "x-yes")
        await mark(page.getByRole("button", { name: "No, they are different" }), "x-no")
        await shot(page, "ask")
        await page.getByRole("button", { name: "Yes, same product" }).click()
        await inWindow(page).getByText(/on P90516/).first().waitFor()
        await page.waitForTimeout(6500)
        await officeHours()
        await again(page)
        await mark(line(), "x-item")
        await scrollTo(line(), 0.3)
        await page.waitForTimeout(300)
        await shot(page, "merged")
      },
    },
    "help-order-early": {
      number: "18.18",
      title: "The deal isn't won yet. Can I order early?",
      level: "tricky",
      action,
      steps: [
        "Yes, if you're in Purchasing. Buying normally opens at a stage your company picks, such as Awarded.",
        "Attach the P0 as usual. If the deal has not reached that stage, a red line says so.",
        "Under Order early: why now?, type your reason. Then press Order early and attach.",
        "The Deal Owner gets a notice with your reason, and the item keeps it too.",
        "Can it wait? Close the window. Nothing is attached.",
      ],
      lines: [
        { text: "The supplier needs weeks, but this deal isn't awarded yet. Can you order now?", do: [{ show: "page" }] },
        { text: "Attach the P0 as usual. The ERP stops you, and says buying isn't open yet.", do: [{ show: "chosen", how: "up", on: "Attach", look: "css:.x-attach" }, { tap: "Attach P90517", then: "stopped", on: "stops", look: "css:.x-early" }] },
        { text: "Must it be now? Type your reason.", do: [{ show: "typed", on: "Type", look: "css:.x-early" }, { ring: "css:.x-early", on: "reason", pad: 6 }] },
        { text: "Then tap Order early and attach.", do: [{ tap: "Order early and attach P90517", then: "done", how: "down", on: "attach", look: "css:.x-item" }] },
        { text: "The item is Purchased, and it keeps your reason.", do: [{ ring: "css:.x-why", on: "keeps", pad: 6 }] },
        { text: "The Deal Owner gets a notice too, because money is out before the win.", pause: 1, do: [{ person: "Ana, the Deal Owner", on: "Owner" }, { show: "notice", how: "side", on: "Owner", look: "css:.x-notice" }] },
      ],
      async record({ open, shot }) {
        await clean()
        ODOO["First aid cabinet"] = 704
        const id = await dealRequest("clinic", { status: "to_purchase" })
        odoo([order("P90517", "Hill Safety (sample)", [["Stretcher", 4]], { origin: "S90102" })])
        const page = await openRequest(open, "dan", id)
        await toList(page)
        await shot(page, "page")
        await press(page, "Stretcher")
        await inWindow(page).getByRole("group", { name: "Purchasing actions for Stretcher" }).getByRole("button", { name: "Attach P0" }).click()
        await page.getByRole("button", { name: "Choose P90517" }).click()
        await page.waitForTimeout(500)
        await mark(page.getByRole("button", { name: "Attach P90517" }), "x-attach")
        await shot(page, "chosen")
        await page.getByRole("button", { name: "Attach P90517" }).click()
        const early = page.getByTestId("order-early")
        await early.waitFor()
        await page.waitForTimeout(6500)
        const near = async () => {
          await mark(early, "x-early")
          await scrollTo(early, 0.35)
          await page.waitForTimeout(300)
        }
        await near()
        await shot(page, "stopped")
        await early.locator("textarea").fill("Delivery takes six weeks and the client is in a hurry")
        await near()
        await shot(page, "typed")
        await page.getByRole("button", { name: "Order early and attach P90517" }).click()
        await inWindow(page).getByText(/on P90517/).first().waitFor()
        await page.waitForTimeout(6500)
        await officeHours()
        await again(page)
        await press(page, "Stretcher")
        await mark(row(page, "Stretcher"), "x-item")
        await mark(page.locator("[data-testid=requested-item-ordered-early]:visible").first(), "x-why")
        await scrollTo(row(page, "Stretcher"), 0.15)
        await page.waitForTimeout(300)
        await shot(page, "done")
        const bell = await open("ana", "/purchasing", "New Purchase Request")
        await bell.getByRole("button", { name: /^Notifications/ }).first().click()
        await bell.getByText("Ordered early on your deal").first().waitFor()
        await bell.waitForTimeout(800)
        await mark(bell.getByText("Ordered early on your deal").first().locator("xpath=.."), "x-notice")
        await shot(bell, "notice")
      },
    },
    "help-p0-other-product": {
      number: "18.19",
      title: "The P0 has a different product. What do I check?",
      level: "tricky",
      action,
      steps: [
        "In Attach P0, orders with a different product are under Other P0s. Open the products inside before you choose.",
        "If you attach one anyway, a yellow notice says: This P0 has no line for this product. It may be the wrong P0.",
        "The item then shows Bought as, with what the P0 really has.",
        "Bought something else on purpose? Leave it, and tell Sales so they can change the S0.",
        "Wrong P0? Press Attach P0 again and choose the right one. It takes the place of the first.",
      ],
      lines: [
        { text: "You attached a P0, and a yellow notice shows up. What does it mean?", do: [{ show: "warned" }, { ring: "css:.x-warned", on: "yellow", pad: 4 }] },
        { text: "This P0 has no line for the product they asked for. It may be the wrong one.", do: [{ ring: "css:.x-warned", on: "no", pad: 4 }] },
        { text: "Look at the item. Bought as tells you what the P0 really has.", do: [{ show: "item", on: "Look", look: "css:.x-item" }, { ring: "css:.x-as", on: "Bought", pad: 6 }] },
        { text: "Did you buy that one on purpose? Then leave it, and tell Sales.", do: [{ look: "css:.x-item", on: "leave" }] },
        { text: "If it's a mistake, tap Attach P0 again.", do: [{ tap: "css:.x-attach", then: "dialog", how: "up", on: "Attach", look: "css:.x-choose" }] },
        { text: "Choose the order that lists this item. It takes the place of the wrong one.", pause: 1, do: [{ ring: "css:.x-mine", on: "lists", pad: 2 }, { show: "fixed", how: "down", on: "place", look: "css:.x-p0" }, { ring: "css:.x-p0", on: "wrong", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await clean()
        const id = await dealRequest("tower", { status: "to_purchase" })
        ODOO["Climbing harness"] = 720
        odoo([order("P90518", "Bay Trading (sample)", [["Climbing harness", 30]]), order("P90519", "North Supply (sample)", [["Full body harness", 30]])])
        const page = await openRequest(open, "dan", id)
        await press(page, "Full body harness")
        const group = () => inWindow(page).getByRole("group", { name: "Purchasing actions for Full body harness" })
        await group().getByRole("button", { name: "Attach P0" }).click()
        await page.getByRole("button", { name: "Choose P90518" }).click()
        await page.getByRole("button", { name: "Attach P90518" }).click()
        const notice = page.getByText(/no line for this product/).first()
        await notice.waitFor()
        await page.waitForTimeout(7000)
        await mark(notice, "x-warned")
        await withNotice(page)
        await shot(page, "warned")
        await page.waitForTimeout(9000)
        await officeHours()
        const show = async () => {
          await again(page)
          if (!(await group().count())) await press(page, "Full body harness")
          await opened(page, "Full body harness", 0.75)
          await mark(row(page, "Full body harness"), "x-item")
        }
        await show()
        await mark(page.getByTestId("requested-item-bought-as").first(), "x-as")
        await shot(page, "item")
        await group().getByRole("button", { name: "Attach P0" }).click()
        await page.getByRole("button", { name: "Choose P90519" }).waitFor()
        await page.waitForTimeout(600)
        await mark(page.getByRole("button", { name: "Choose P90519" }), "x-choose")
        await mark(page.getByTestId("p0-line").first(), "x-mine")
        await shot(page, "dialog")
        await page.getByRole("button", { name: "Choose P90519" }).click()
        await page.getByRole("button", { name: "Attach P90519" }).click()
        await inWindow(page).getByText(/on P90519/).first().waitFor()
        await page.waitForTimeout(6500)
        await officeHours()
        await show()
        await mark(page.getByTestId("requested-item-po").first(), "x-p0")
        await shot(page, "fixed")
      },
    },
    "help-delete-purchase-request": {
      number: "18.20",
      title: "How do I delete a request, or bring it back?",
      level: "tricky",
      action,
      steps: [
        "Open the request, press More, then Delete request. Type why and confirm.",
        "You can delete your own request. Purchasing can delete any.",
        "It leaves every list, and the people on it get a notice.",
        "To bring it back, someone in Purchasing presses Deleted at the top of Purchase Requests, then Restore.",
        "It's refused once an item is Purchased, Received or on an IPAS. Cancel the items you don't need one by one instead.",
      ],
      lines: [
        { text: "You don't need this request anymore. Open it, and tap More.", do: [{ show: "page" }, { tap: "css:.x-more", then: "menu", on: "More", look: "css:.x-menu" }] },
        { text: "Tap Delete request, say why, and confirm.", do: [{ tap: "css:.x-delete", then: "why", how: "up", on: "Delete", look: "css:.x-ask" }, { show: "typed", on: "why", look: "css:.x-ask" }, { tap: "css:.x-yes", then: "gone", how: "down", on: "confirm" }] },
        { text: "Oh no, you still need it? Purchasing can bring it back.", do: [{ person: "Dan, in Purchasing", on: "Purchasing" }, { show: "queue", how: "side", on: "Purchasing" }] },
        { text: "They tap Deleted, then Restore. It comes back the way it was.", do: [{ tap: "css:.x-deleted", then: "deleted", how: "up", on: "Deleted" }, { tap: "Restore", then: "back", how: "down", on: "Restore", look: "css:.x-row" }] },
        { text: "Was something already bought? Then the ERP won't delete it. Cancel the other items one by one instead.", pause: 1, do: [{ show: "refused", how: "up", on: "already", look: "css:.x-ask" }, { ring: "css:.x-refused", on: "delete", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await clean()
        const id = await ask("ben", "Tape and boxes for the warehouse", TAPE, { yes: true, buyer: true })
        await officeHours()
        const page = await openRequest(open, "ben", id)
        const more = () => inWindow(page).getByRole("button", { name: /^More/ }).first()
        const askWhy = async (reason) => {
          await more().click()
          await page.waitForTimeout(600)
          const item = page.getByRole("button", { name: "Delete request" })
          await mark(item, "x-delete")
          await mark(item.locator("xpath=../.."), "x-menu")
          await shot(page, "menu")
          await item.click()
          await page.getByPlaceholder("One line, for the history").waitFor()
          await page.waitForTimeout(700)
          await snug(page)
          await mark(inWindow(page), "x-ask")
          await shot(page, "why")
          await inWindow(page).locator("textarea").fill(reason)
          await page.waitForTimeout(300)
          await mark(inWindow(page).getByRole("button", { name: "Delete request" }), "x-yes")
        }
        await mark(more(), "x-more")
        await shot(page, "page")
        await askWhy("We found enough tape and boxes in the back room")
        await shot(page, "typed")
        await inWindow(page).getByRole("button", { name: "Delete request" }).click()
        await page.getByText("No Purchase Requests yet").waitFor()
        await page.waitForTimeout(6500)
        await shot(page, "gone")
        await db((c) => c.query("update purchase_requests set deleted_at = $2 where id = $1", [id, at(-LAST, 11)]))
        const queue = await open("dan", "/purchasing", "New Purchase Request")
        await queue.waitForTimeout(1500)
        await mark(queue.getByRole("button", { name: "Deleted", exact: true }), "x-deleted")
        await shot(queue, "queue")
        await queue.getByRole("button", { name: "Deleted", exact: true }).click()
        await queue.getByRole("button", { name: "Restore" }).waitFor()
        await queue.waitForTimeout(800)
        await shot(queue, "deleted")
        await queue.getByRole("button", { name: "Restore" }).click()
        await queue.getByText("No deleted requests.").waitFor()
        await inWindow(queue).getByRole("button", { name: /close/i }).first().click()
        await queue.getByText("Tape and boxes for the warehouse").first().waitFor()
        await queue.waitForTimeout(6500)
        await mark(queue.locator("[data-testid=queue-row]"), "x-row")
        await shot(queue, "back")
        await db((c) => c.query("update purchase_request_items set status = 'purchased', po_number = 'P90520', po_state = 'confirmed' where request_id = $1 and name = 'Packing tape'", [id]))
        await page.goto(page.url().replace(/\/purchasing.*/, `/purchasing?request=${id}`))
        await page.getByText(/ of \d+ ready/).first().waitFor()
        await page.waitForTimeout(1500)
        const kept = shot
        shot = async () => {}
        await askWhy("We don't need these anymore")
        shot = kept
        await inWindow(page).getByRole("button", { name: "Delete request" }).click()
        await inWindow(page).getByRole("alert").waitFor()
        await page.waitForTimeout(600)
        await snug(page)
        await mark(inWindow(page), "x-ask")
        await mark(inWindow(page).getByRole("alert"), "x-refused")
        await shot(page, "refused")
      },
    },
  }),
}
