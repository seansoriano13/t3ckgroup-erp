import { matchP0ToItems, lacksRowForProduct, pickedLineIds } from "../../../supabase/functions/_shared/p0Matching.ts"
import { buildAttachOffer } from "../../../supabase/functions/_shared/p0Offer.ts"
import { p0Facts, rankP0Suggestions } from "../../../supabase/functions/_shared/p0Suggestions.ts"
import { demoEmail } from "../../release-reels/cast.mjs"
import { functions } from "../../release-reels/recorder.mjs"
import { buying, wipeBuying } from "../business.mjs"
import { inWindow, scrollTo } from "../screen.mjs"
import { at, db, people, rpc, seed } from "../seed.mjs"

const action = { label: "Open Purchase Requests", to: "/purchasing" }
let S // what buying() made: the five deals and who is who

/** The working day before today, so nothing on a screen says it was asked at night or on a Sunday. */
const LAST = [1, 2, 3].find((n) => ![0, 6].includes(new Date(`${at(-n).slice(0, 10)}T12:00:00+08:00`).getUTCDay()))
/** Puts everything on the requests in office hours, a few minutes apart, in the order it happened. */
const officeHours = () =>
  db(async (c) => {
    for (const t of ["purchase_requests", "purchase_request_items"])
      await c.query(
        `with o as (select id, row_number() over (order by created_at, id) n from ${t}) update ${t} x set created_at = $1::timestamptz + o.n * interval '1 second' from o where o.id = x.id`,
        [at(-LAST, 9, 20)],
      )
    await c.query(
      "with o as (select id, row_number() over (order by created_at, id) n from purchase_request_messages) update purchase_request_messages x set created_at = $1::timestamptz + o.n * interval '4 minutes' from o where o.id = x.id",
      [at(-LAST, 9, 20)],
    )
  })

/** No requests at all, and the notices and Odoo answers of an earlier video gone. */
const clean = async () => {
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
const ask = async (who, title, items, { yes = false, buyer = false } = {}) => {
  const id = await rpc(who, "purchase_request_open", { p_title: title, p_items: items.map(([name, quantity, unit, description = ""]) => ({ name, quantity, unit, description })) })
  if (yes) await approve(id)
  if (buyer) await rpc("dan", "purchase_request_take", { p_request_id: id })
  return id
}
const TAPE = [
  ["Packing tape", 24, "roll", "Clear, 2 inches wide"],
  ["Shipping box", 50, "pc", "Medium"],
]
const itemsOf = (id) => db(async (c) => Object.fromEntries((await c.query("select id, name from purchase_request_items where request_id = $1", [id])).rows.map((r) => [r.name, r.id])))

/** The window of one request. */
const openRequest = async (open, who, id) => {
  const page = await open(who, `/purchasing?request=${id}`, "Requested Items")
  await page.getByText(/ of \d+ ready/).first().waitFor()
  await page.waitForTimeout(1500)
  return page
}
const again = async (page) => {
  await page.reload()
  await page.getByText(/ of \d+ ready/).first().waitFor()
  await page.waitForTimeout(1500)
}
const toTop = async (page) => {
  await scrollTo(inWindow(page).getByText(/^Requested Items/).first(), 0.32)
  await page.waitForTimeout(200)
}
const mark = (locator, name) => locator.evaluate((el, n) => el.classList.add(n), name)
const chat = async (page) => {
  // A page opened again keeps its chat open.
  if (!(await page.locator("[data-testid=request-message]").count())) await inWindow(page).getByRole("button", { name: "Chat", exact: true }).click()
  await page.getByText(/^\d+ members?$/).first().waitFor()
  await page.waitForTimeout(1000)
}

export default {
  async seed() {
    await seed()
    S = await buying()
  },
  tutorials: {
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
        await page.waitForTimeout(6000)
        await officeHours()
        await again(page)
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
        { text: "The count at the top is what's ready now. Finished items fold away. Tap show to see them.", pause: 1, do: [{ show: "page", on: "count", look: "css:.x-ready" }, { ring: "css:.x-ready", on: "top", pad: 2 }, { tap: "show", then: "done", on: "Tap", look: "css:.x-done" }] },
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
        await mark(inWindow(page).locator("[data-testid=requested-section-other]"), "x-done")
        await shot(page, "done")
      },
    },
  },
}
