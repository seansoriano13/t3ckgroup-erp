import { functions } from "../../release-reels/recorder.mjs"
import { buying, date } from "../business.mjs"
import { inWindow, scrollTo } from "../screen.mjs"
import { at, db, pdf, people, put, remove, rpc, upload } from "../seed.mjs"

const action = { label: "Open IPAS", to: "/purchasing/ipas" }

/** Odoo says the order is still the same, so no page says that Odoo didn't answer. */
export const odoo = () => (functions["odoo-po-ipas"] = () => ({ success: true, refreshed: true, result: { changed: false, filed: false, preparer_ids: [] } }))
/** The two sample orders, raised a few days ago in office hours. */
export const orders = async () => {
  odoo()
  const made = await buying()
  await put("ipas set created_at = $1, odoo_fetched_at = $2", [at(-3, 10, 15), at(-1, 9, 5)])
  await put("ipas_payment_asks set asked_at = $1", [at(-1, 14, 20)])
  await rpc("dan", "ipas_set_status", { p_ipas_id: made.b.id, p_step: "delivered", p_reached_on: date(-1) })
  await put("ipas_events set created_at = $1", [at(-1, 15, 5)])
  await put("ipas_messages set created_at = $1", [at(-1, 15, 5)])
  await put("ipas set odoo_copy = jsonb_set(odoo_copy, '{supplier,contact}', '\"sales@demo.local\"'), supplier_contact = 'sales@demo.local'")
  await db((c) => c.query("delete from notifications"))
  return made
}
export const id = (po) => db(async (c) => (await c.query("select id from ipas where po_number = $1", [po])).rows[0].id)
/** One person's phone, with the IPAS of an order open. */
export const record = async (open, who, po = "P90501") => {
  const page = await open(who, `/purchasing/ipas/${await id(po)}`, po)
  await page.getByText("6 · Sign-offs").first().waitFor()
  await page.waitForTimeout(1500)
  return page
}

/** Hides every amount with dots, even made-up ones: a recording is public, so none may be in it. Also inside the printed form. */
export const hideAmounts = async (page) => {
  for (const frame of page.frames())
    await frame.evaluate(() => {
      const amount = /([€₱$]|PHP|USD|EUR)\s?\d[\d,]*(?:\.\d+)?|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g
      const dots = (text) => text.replace(amount, (found) => found.replace(/\d/g, "•"))
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) if (/\d/.test(walker.currentNode.nodeValue)) walker.currentNode.nodeValue = dots(walker.currentNode.nodeValue)
      // The bill check draws each character on its own, so an amount there is only seen in the whole
      const whole = /^\s*(?:[€₱$]|PHP|USD|EUR)\s?\d[\d,]*(?:\.\d+)?\s*$/
      for (const el of document.body.querySelectorAll("*")) {
        if (!whole.test(el.textContent)) continue
        const inside = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        while (inside.nextNode()) inside.currentNode.nodeValue = inside.currentNode.nodeValue.replace(/\d/g, "•")
      }
      if (/[€₱$]\s?\d/.test(document.body.textContent)) throw new Error("an amount is still on the screen: " + document.body.textContent.match(/.{20}[€₱$]\s?\d.{12}/)?.[0])
      for (const box of document.querySelectorAll("input[inputmode=decimal]")) box.value = box.value.replace(/\d/g, "•")
    })
}
/** A sheet's height is a share of the window, and the player's window is not a phone: this keeps the phone's height. */
const keepHeights = (page) =>
  page.evaluate(() => {
    for (const el of document.querySelectorAll("[class*='vh']")) {
      const { maxHeight } = getComputedStyle(el)
      if (/max-h-\S*vh/.test(el.className) && maxHeight.endsWith("px")) el.style.maxHeight = maxHeight
      if (/(^|[\s:])h-\S*vh/.test(el.className)) el.style.height = `${el.offsetHeight}px`
    }
  })
/** What was just done gets an office hour, on the page and in the ERP. */
export const officeHours = async () => {
  for (const [table, column] of [["ipas_events", "created_at"], ["ipas_messages", "created_at"], ["ipas_payment_asks", "asked_at"], ["ipas_payment_asks", "closed_at"], ["ipas_signoffs", "signed_at"]])
    await put(`${table} set ${column} = $1 where ${column} > now() - interval '15 minutes' and ${column} < now() + interval '1 minute'`, [at(0, 10, 5)])
}
/** The same tutorials, with every screen's amounts hidden before it is kept. */
const withoutAmounts = (tutorials) =>
  Object.fromEntries(
    Object.entries(tutorials).map(([key, { record, ...rest }]) => [key, { ...rest, record: ({ shot, ...tools }) => record({ ...tools, shot: async (page, name) => (await hideAmounts(page), await keepHeights(page), shot(page, name)) }) }]),
  )
/** Attaches a sample file to every required document of an order that has none, and ticks both boxes. */
export const files = async (order, only = () => true) => {
  const documents = await db(async (c) => (await c.query("select d.id, coalesce(o.label, d.label) as name, o.required_before from ipas_documents d left join ipas_options o on o.id = d.kind_id where d.ipas_id = $1 and o.required_before is not null", [order.id])).rows)
  for (const { id: document, name } of documents.filter(only)) {
    const { url } = await upload("dan", "attachments", `${name.replace(/\W+/g, " ")}.pdf`, "application/pdf", pdf(name, "Sample only"))
    await rpc("dan", "ipas_add_document_file", { p_document_id: document, p_url: url, p_file_name: `${name}.pdf` })
  }
}
/** Brings the helmets' order (from here, in pesos) to where only the signing is left: paid, received, and its Landed Cost final. */
export const ready = async ({ b: order }) => {
  await remove("ipas_charges where ipas_id = $1", [order.id])
  await files(order)
  const option = (list, label) => db(async (c) => (await c.query("select id from ipas_options where list = $1 and label = $2", [list, label])).rows[0].id)
  const proof = await upload("ella", "attachments", "Bank slip.pdf", "application/pdf", pdf("Bank slip", "Sample only"))
  await rpc("ella", "ipas_add_payment", { p_ipas_id: order.id, p_kind: "full_payment", p_paid_on: date(-2), p_amount: 64500, p_php_debited: 64500, p_charge_fee_php: null, p_method_id: await option("payment_method", "Bank Deposit"), p_check_no: null, p_proof_url: proof.url })
  await rpc("dan", "ipas_set_item_location", { p_ipas_id: order.id, p_option_id: await option("item_location", "BM Office") })
  await rpc("dan", "ipas_set_compliance", { p_ipas_id: order.id, p_needed: false })
  await rpc("ben", "ipas_sign", { p_ipas_id: order.id, p_section: 8, p_role: "approved", p_decline_signature: true })
  for (const status of ["encoded", "lc_gs_done", "lc_odoo_done"]) await rpc("dan", "ipas_set_header", { p_ipas_id: order.id, p_fields: { computation_status: status } })
}
/** Gives something a class of its own, so a move can point at it with `css:.name`. */
export const mark = (target, name) => target.evaluate((el, c) => el.classList.add(c), name)
/** Every section closed, the list of them on the screen. */
export const closed = async (page) => {
  const close = inWindow(page).getByRole("button", { name: "Close all" })
  if (await close.isEnabled()) await close.click()
  await page.waitForTimeout(900)
}
/** The head line of one section, by its number. */
export const head = (page, n) => inWindow(page).getByRole("button", { name: new RegExp(`^${n} · `) }).first()
/** Opens one section and brings its head to the top of the window. */
export const openSection = async (page, n, place = 0.03) => {
  if ((await head(page, n).getAttribute("aria-expanded")) !== "true") await head(page, n).click()
  await page.waitForTimeout(900)
  await scrollTo(head(page, n), place)
  await page.waitForTimeout(300)
}
/** The Your move sheet of a phone. */
export const yourMove = async (page) => {
  await page.getByText(/^Your move ·/).last().click()
  await page.waitForTimeout(1200)
}
/** An order that Odoo has and the ERP doesn't, and what Odoo says about it. */
const HOOKS = {
  supplier: { id: 9600, name: "Coast Rescue (sample)", contact: "sales@demo.local" },
  po: { id: 9600, name: "P90601", state: "purchase", currency: "PHP", partner_ref: "PI-P90601", origin: "S90101", company: "T3CK GROUP", amount_untaxed: 84000, amount_tax: 0, amount_total: 84000, date_order: date(-1) },
  lines: [["Rescue hook", 20, 2700], ["Throw bag", 20, 1500]].map(([name, quantity, price_unit], i) => ({ line_id: 9600 + i, product_id: 9700 + i, name, quantity, unit: "pc", price_unit, price_subtotal: quantity * price_unit, taxes: [], analytic: [], brand: "Sample", received: 0 })),
  receipts: { status: "pending", done: 0, total: 1 },
  bills: { count: 0, draft: 0 },
}
const raiseIt = (body) =>
  db(async (c) => {
    const { dan } = await people(c)
    await c.query("begin")
    await c.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
    const { rows } = await c.query("select to_jsonb(r) as ipas from ipas_raise_from_odoo($1,$2,$3,$4,$5,$6,$7,'found',$8) r", [dan, body.poNumber, body.priority, body.source, body.purpose, body.sorIds, body.remarks, JSON.stringify(HOOKS)])
    await c.query("commit")
    await put("ipas set created_at = $2, odoo_fetched_at = $2 where id = $1", [rows[0].ipas.id, at(0, 10, 5)])
    return rows[0].ipas
  })

export default {
  seed: orders,
  tutorials: withoutAmounts({
    "help-ipas-sections": {
      number: "21.1",
      title: "What is an IPAS?",
      level: "basic",
      action,
      steps: [
        "An IPAS is the record of one supplier order from Odoo. It follows the order until everything is paid, received and signed.",
        "1 · Order: the items, the supplier's papers and the sale it is for.",
        "2 · Payments: what still has to be paid. 3 · Costs: what was paid, and the Landed Cost, which is what the goods really cost.",
        "4 · Delivery: where the goods are. 5 · Documents: the files.",
        "6 · Sign-offs: who signed, and who signs next.",
      ],
      lines: [
        { text: "An IPAS follows one order to a supplier, until it's paid, received and signed.", do: [{ show: "list" }, { tap: "North Supply (sample)", then: "record", how: "up", on: "signed" }] },
        { text: "At the top, you see the supplier, and how far the order is.", do: [{ ring: "css:.status", on: "far", pad: 4 }] },
        { text: "Below, there are six sections. Order shows what was bought.", do: [{ show: "sections", on: "Below", look: ["css:.s1", "css:.s3"] }, { ring: "css:.s1", on: "Order", pad: 0 }] },
        { text: "Payments shows what must still be paid. Costs shows what was paid.", do: [{ ring: "css:.s2", on: "Payments", pad: 0 }, { ring: "css:.s3", on: "Costs", pad: 0 }] },
        { text: "Delivery says where the goods are, and Documents keeps the files.", do: [{ ring: "css:.s4", on: "Delivery", pad: 0 }, { ring: "css:.s5", on: "Documents", pad: 0 }] },
        { text: "Sign-offs shows who has signed. Tap any section to open it.", pause: 1, do: [{ ring: "css:.s6", on: "has", pad: 0 }, { tap: "css:.s1", then: "order", on: "open", look: "css:.s1" }] },
      ],
      async record({ open, shot }) {
        await orders()
        const list = await open("dan", "/purchasing/ipas", "P90501")
        await list.waitForTimeout(800)
        await shot(list, "list")
        const page = await record(open, "dan")
        await closed(page)
        await mark(inWindow(page).getByText("Order-Draft").first().locator("xpath=ancestor::button[1]"), "status")
        await scrollTo(inWindow(page).getByText("Dan Demo").first(), 0.5)
        await shot(page, "record")
        for (let n = 1; n <= 6; n++) await mark(head(page, n), `s${n}`)
        await scrollTo(head(page, 1), 0.12)
        await shot(page, "sections")
        await openSection(page, 1, 0.12)
        await shot(page, "order")
      },
    },
    "help-ipas-raise": {
      number: "21.2",
      title: "How do I raise an IPAS from an Odoo PO?",
      level: "basic",
      action,
      steps: [
        "Make the PO in Odoo first. Then, in IPAS, press Raise IPAS. Only Purchasing can.",
        "Type the PO number, such as P01234, and press Check in Odoo.",
        "Pick the Priority, the Source and the Purpose. For a project, check the sale under SORs.",
        "Press Raise IPAS. The IPAS gets its own number.",
        "One PO has one IPAS. If it has one already, the ERP tells you its number.",
      ],
      lines: [
        { text: "The order is already in Odoo. Now it needs an IPAS. Tap Raise IPAS.", do: [{ show: "list" }, { tap: "Raise IPAS", then: "form", how: "up", on: "Raise" }] },
        { text: "Type the order number from Odoo, and tap Check in Odoo.", do: [{ show: "typed", on: "number", look: "css:.po" }, { tap: "Check in Odoo", then: "checked", on: "Check", look: "css:.found" }] },
        { text: "The ERP reads the supplier and the items for you.", do: [{ ring: "css:.found", on: "supplier", pad: 4 }] },
        { text: "Pick how urgent it is, if it's bought here or abroad, and what it's for.", do: [{ show: "picked", on: "Pick", look: "css:.picks" }, { ring: "css:.picks", on: "urgent", pad: 6 }] },
        { text: "For a project, also check the sale it belongs to.", do: [{ ring: "css:.sors", on: "sale", pad: 8 }] },
        { text: "Tap Raise IPAS, and it gets its own number.", pause: 1, do: [{ tap: "css:.raise", then: "made", how: "up", on: "Raise" }, { ring: "css:.number", on: "number", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await orders()
        functions["odoo-po-ipas"] = async (body) => (body.action === "raise" ? { success: true, ipas: await raiseIt(body) } : body.action === "refresh" ? { success: true, refreshed: true, result: { changed: false } } : { success: true, found: true, ...HOOKS })
        const page = await open("dan", "/purchasing/ipas", "P90501")
        await page.waitForTimeout(800)
        await shot(page, "list")
        await page.getByRole("button", { name: "Raise IPAS" }).click()
        await page.waitForTimeout(700)
        await shot(page, "form")
        const box = inWindow(page).getByPlaceholder("e.g. P02552")
        await mark(box, "po")
        await box.fill("P90601")
        await shot(page, "typed")
        await inWindow(page).getByRole("button", { name: "Check in Odoo" }).click()
        await inWindow(page).getByText("Coast Rescue (sample)").waitFor()
        await page.waitForTimeout(500)
        await mark(inWindow(page).getByText("Coast Rescue (sample)").locator("xpath=ancestor::div[1]"), "found")
        await shot(page, "checked")
        for (const [i, name] of ["High", "Local", "Project"].entries()) {
          await inWindow(page).getByRole("combobox").nth(i).click()
          await page.getByRole("option", { name, exact: true }).click()
          await page.waitForTimeout(300)
        }
        await page.waitForTimeout(700)
        await mark(inWindow(page).getByRole("combobox").first().locator("xpath=ancestor::div[contains(@class,'grid')][1]"), "picks")
        await mark(inWindow(page).getByText(/^SORs/).first().locator("xpath=ancestor::div[1]"), "sors")
        await mark(inWindow(page).getByRole("button", { name: "Raise IPAS" }).last(), "raise")
        await scrollTo(inWindow(page).getByPlaceholder("e.g. P02552"), 0.02)
        await shot(page, "picked")
        await inWindow(page).getByRole("button", { name: "Raise IPAS" }).last().click()
        await inWindow(page).getByText("6 · Sign-offs").waitFor()
        await page.waitForTimeout(1500)
        await mark(inWindow(page).getByText(/^TGIPAS_\d+$/).last(), "number")
        await shot(page, "made")
        odoo()
      },
    },
    "help-ipas-your-move": {
      number: "21.3",
      title: "What does this IPAS need from me?",
      level: "basic",
      action,
      steps: [
        "Open the IPAS. Your move is at the bottom on a phone, and at the side on a computer.",
        "A yellow box is something you can do now. Its button takes you to the right place.",
        "The other boxes show Who has to do them.",
        "1. Get it ready is the work. 2. Sign the final IPAS opens when all of that is done.",
      ],
      lines: [
        { text: "Not sure what an order needs from you? Look at the bottom of its IPAS.", do: [{ show: "record" }, { ring: "css:.bar", on: "bottom", pad: 2 }] },
        { text: "Tap Your move. A yellow box is something you can do now.", do: [{ tap: "css:.bar", then: "move", how: "up", on: "Tap" }, { ring: "css:.files", on: "yellow", pad: 2 }] },
        { text: "This one says which files are missing.", do: [{ ring: "css:.files", on: "files", pad: 2 }] },
        { text: "Tap its button, and it takes you to the right place.", do: [{ tap: "css:.attach", then: "documents", how: "up", on: "Tap", look: "css:.place" }] },
        { text: "The other boxes tell you who does the rest.", do: [{ show: "others", how: "down", on: "other", look: "css:.logistics" }, { ring: "css:.logistics", on: "who", pad: 2 }] },
        { text: "When all of it is done, the signing opens.", pause: 1, do: [{ show: "signing", on: "all", look: "css:.signing" }, { ring: "css:.signing", on: "signing", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await orders()
        const page = await record(open, "dan")
        await mark(page.getByText(/^Your move ·/).last().locator("xpath=ancestor-or-self::button[1]"), "bar")
        await scrollTo(inWindow(page).getByText("Dan Demo").first(), 0.5)
        await shot(page, "record")
        await yourMove(page)
        for (const [key, name] of [["files", "files"], ["logistics", "logistics"]]) await mark(page.getByTestId(`ipas-journey-${key}`).last(), name)
        await mark(page.getByRole("button", { name: "Attach in 5 · Documents" }).last(), "attach")
        await shot(page, "move")
        await scrollTo(page.getByTestId("ipas-journey-logistics").last(), 0.45)
        await shot(page, "others")
        const heading = page.getByText("2. Sign the final IPAS").last()
        await mark(heading, "signing")
        await scrollTo(heading, 0.3)
        await shot(page, "signing")
        await page.getByRole("button", { name: "Attach in 5 · Documents" }).last().click()
        await page.waitForTimeout(1500)
        await mark(head(page, 5), "place")
        await shot(page, "documents")
      },
    },
    "help-ipas-status": {
      number: "21.4",
      title: "How do I change the Status, and what do the steps mean?",
      level: "basic",
      action,
      steps: [
        "Open the IPAS and press Status near the top.",
        "Pick the step the order has reached. It saves at once, and the Chat gets a line about it. You can also go back a step.",
        "Purchasing and Logistics can change it.",
        "The question mark beside it says what the steps mean.",
        "Done can't be picked. It comes when the IPAS is filed.",
      ],
      lines: [
        { text: "The Status says where the order is now.", do: [{ show: "record" }, { ring: "css:.status", on: "where", pad: 4 }] },
        { text: "Tap it, and pick the step the order has reached.", do: [{ tap: "css:.status", then: "list", on: "Tap" }, { tap: "css:.pick", then: "after", on: "step", look: "css:.status" }] },
        { text: "It saves at once, and the chat keeps a note of it.", do: [{ ring: "css:.status", on: "saves", pad: 4 }, { show: "chat", on: "chat", look: "css:.line" }, { ring: "css:.line", on: "keeps", pad: 6 }] },
        { text: "Not sure what a step means? Tap the question mark.", do: [{ show: "after", on: "sure", look: "css:.ask" }, { tap: "css:.ask", then: "guide", how: "up", on: "question" }] },
        { text: "Customs is a normal step, not a problem.", do: [{ ring: "css:.customs", on: "normal", pad: 2 }] },
        { text: "And you can't pick Done. It comes by itself when the order is filed.", pause: 1, do: [{ ring: "css:.done", on: "Done", pad: 2 }] },
      ],
      async record({ open, shot }) {
        const { a } = await orders()
        await rpc("dan", "ipas_set_status", { p_ipas_id: a.id, p_step: "ordered", p_reached_on: date(-2) })
        await put("ipas_messages set created_at = $1", [at(-1, 15, 5)])
        await put("ipas_events set created_at = $1", [at(-1, 15, 5)])
        const page = await record(open, "dan")
        const status = () => inWindow(page).getByRole("button", { name: /Status/ }).filter({ hasText: /Status/ }).first()
        const name = async () => {
          await mark(status(), "status")
          await mark(page.getByTestId("ipas-status-guide-button").last(), "ask")
          await scrollTo(inWindow(page).getByText("Dan Demo").first(), 0.5)
        }
        await name()
        await shot(page, "record")
        await status().click()
        await page.waitForTimeout(700)
        const pick = page.getByText("Shipped / Picked Up", { exact: true }).last()
        await mark(pick, "pick")
        await shot(page, "list")
        await pick.click()
        await page.waitForTimeout(6500)
        await name()
        await shot(page, "after")
        await page.getByTestId("ipas-status-guide-button").last().click()
        await page.waitForTimeout(700)
        for (const [words, c] of [["Customs / Port Hold", "customs"], ["Done", "done"]]) await mark(page.getByTestId("ipas-status-guide").getByText(words, { exact: true }).locator("xpath=ancestor::li[1]"), c)
        await shot(page, "guide")
        await page.keyboard.press("Escape")
        await page.waitForTimeout(500)
        await officeHours()
        const again = await record(open, "dan")
        const line = again.getByText(/Shipped \/ Picked Up/).last()
        await mark(line, "line")
        await scrollTo(line, 0.4)
        await shot(again, "chat")
      },
    },
    "help-ipas-ask-payment": {
      number: "21.5",
      title: "How do I ask for a payment?",
      level: "everyday",
      action,
      steps: [
        "Open the IPAS, then 2 · Payments, and press Add payment.",
        "Pick For payment (not paid yet).",
        "Pick what it's for: Down payment, Balance or Full payment. Type the amount, or a % of the order.",
        "Set the Priority, and press Save all.",
        "It stays under For payment until someone records it as paid, or you withdraw it.",
        "For a charge such as Brokerage Fee, open Not asked yet and press Ask for payment beside it.",
      ],
      lines: [
        { text: "Does the supplier need to be paid? Ask for it in the IPAS.", do: [{ show: "payments" }] },
        { text: "In Payments, tap Add payment.", do: [{ tap: "css:.add", then: "form", on: "Add", look: "css:.choice" }] },
        { text: "Tap For payment, because it isn't paid yet.", do: [{ tap: "css:.choice", then: "chosen", on: "For", look: "css:.choice" }] },
        { text: "Pick what it's for, and type the amount or the percent.", do: [{ show: "typed", on: "Pick", look: "css:.what" }, { ring: "css:.what", on: "for", pad: 6 }, { ring: "css:.percent", on: "percent", pad: 6 }] },
        { text: "Say how urgent it is, and tap Save all.", do: [{ show: "urgent", on: "Say", look: "css:.priority" }, { ring: "css:.priority", on: "urgent", pad: 6 }, { tap: "css:.save", then: "asked", on: "Save", look: "css:.ask" }] },
        { text: "Now it's in the list to pay. You can still change it, or take it back.", pause: 1, do: [{ ring: "css:.ask", on: "list", pad: 4 }] },
      ],
      async record({ open, shot }) {
        await orders()
        await remove("ipas_payment_asks where purpose <> 'charge'", [])
        const page = await record(open, "dan")
        await openSection(page, 2)
        await mark(inWindow(page).getByRole("button", { name: "Add payment" }), "add")
        await shot(page, "payments")
        await inWindow(page).getByRole("button", { name: "Add payment" }).click()
        await page.waitForTimeout(1200)
        const choice = inWindow(page).getByText("For payment (not paid yet)").first()
        await mark(choice.locator("xpath=ancestor::*[self::label or self::button][1]"), "choice")
        await scrollTo(choice, 0.35)
        await shot(page, "form")
        await choice.click()
        await page.waitForTimeout(700)
        await scrollTo(choice, 0.35)
        await shot(page, "chosen")
        const box = (name) => page.locator(`[id^=pay-new][id$=-${name}]`).last().locator("xpath=ancestor::div[.//label][1]")
        await page.locator("[id^=pay-new][id$=-percentOfOrder]").last().fill("50")
        await page.waitForTimeout(500)
        await mark(box("askPurpose"), "what")
        await mark(box("percentOfOrder"), "percent")
        await scrollTo(box("askPurpose"), 0.12)
        await shot(page, "typed")
        await mark(box("askPriority"), "priority")
        await mark(inWindow(page).getByRole("button", { name: /^Save all/ }), "save")
        await scrollTo(box("askPriority"), 0.35)
        await shot(page, "urgent")
        await inWindow(page).getByRole("button", { name: /^Save all/ }).click()
        await page.waitForTimeout(7000)
        await officeHours()
        const after = await record(open, "dan")
        await openSection(after, 2)
        await mark(after.getByTestId("payment-queue-row").filter({ hasText: "Down payment" }), "ask")
        await shot(after, "asked")
      },
    },
    "help-ipas-record-paid": {
      number: "21.6",
      title: "How do I record a payment, with its proof?",
      level: "everyday",
      action,
      steps: [
        "Open the IPAS, then 2 · Payments. Find what you paid and press Record as paid.",
        "Fill the date, the amount and the Method.",
        "If the order is in another currency, add the Pesos taken from the bank. You can add it later, when the bank's paper comes.",
        "Attach the proof of payment and press Save as paid.",
        "It leaves the list to pay, and you find it in 3 · Costs.",
      ],
      lines: [
        { text: "You paid something for an order. Now record it.", do: [{ show: "payments" }, { person: "Ella, Finance" }] },
        { text: "Find it in Payments, and tap Record as paid.", do: [{ tap: "css:.pay", then: "form", on: "Record", look: "css:.date" }] },
        { text: "Check the date and the amount, and pick how you paid.", do: [{ show: "filled", on: "Check", look: ["css:.date", "css:.amount"] }, { ring: ["css:.date", "css:.amount"], on: "date", pad: 6 }, { ring: "css:.method", on: "how", pad: 6 }] },
        { text: "Paid in dollars? Type the pesos the bank took, now or later.", do: [{ ring: "css:.pesos", on: "pesos", pad: 6 }] },
        { text: "Attach the proof, and tap Save as paid.", do: [{ show: "proof", on: "Attach", look: "css:.proof" }, { ring: "css:.proof", on: "proof", pad: 6 }, { tap: "css:.save", then: "costs", how: "up", on: "Save", look: "css:.paid" }] },
        { text: "It leaves the list to pay, and moves to Costs.", pause: 1, do: [{ ring: "css:.paid", on: "Costs", pad: 4 }] },
      ],
      async record({ open, shot }) {
        await orders()
        const page = await record(open, "ella")
        await openSection(page, 2)
        const press = inWindow(page).getByRole("button", { name: "Record as paid: Down payment" })
        await mark(press, "pay")
        await shot(page, "payments")
        await press.click()
        await page.waitForTimeout(1000)
        const form = inWindow(page).locator("form[aria-label^='Record']")
        const field = (label) => form.getByLabel(label).first().locator("xpath=ancestor::div[2]")
        await mark(field(/^Date paid/), "date")
        await scrollTo(field(/^Date paid/), 0.12)
        await shot(page, "form")
        await form.getByRole("combobox").first().click()
        await page.getByRole("option", { name: "Bank TT", exact: true }).click()
        await form.getByLabel(/^Pesos taken/).fill("121500")
        await page.evaluate(() => document.activeElement?.blur())
        await page.waitForTimeout(500)
        await mark(field(/^Amount paid/), "amount")
        await mark(field(/^Pesos taken/), "pesos")
        await mark(form.getByRole("combobox").first().locator("xpath=ancestor::div[2]"), "method")
        await scrollTo(field(/^Date paid/), 0.12)
        await shot(page, "filled")
        await form.locator("input[type=file]").first().setInputFiles({ name: "Bank slip.pdf", mimeType: "application/pdf", buffer: pdf("Bank slip", "Sample only") })
        await page.waitForTimeout(2500)
        const save = form.getByRole("button", { name: "Save as paid" })
        await mark(save, "save")
        await mark(form.getByText(/^Proof/).first().locator("xpath=ancestor::div[2]"), "proof")
        await scrollTo(save, 0.6)
        await shot(page, "proof")
        await save.click()
        await page.waitForTimeout(6500)
        await officeHours()
        const after = await record(open, "ella")
        await openSection(after, 3)
        await mark(after.getByTestId("ipas-payment-row").last(), "paid")
        await scrollTo(head(after, 3), 0.03)
        await shot(after, "costs")
      },
    },
    "help-ipas-charges": {
      number: "21.7",
      title: "How do I add freight and other charges?",
      level: "everyday",
      action,
      steps: [
        "Open the IPAS, then 2 · Payments, and open Not asked yet. The usual charges wait there.",
        "Press Ask for payment beside a charge, or Record as paid if the money has gone out.",
        "Press Not needed if this order doesn't have that charge.",
        "For freight, or a charge that isn't there, press Add charge. Say if it's paid, pick the kind, fill the rest and press Save all.",
        "All charges count in the Landed Cost.",
      ],
      lines: [
        { text: "An order has other costs too, like the broker, or the truck.", do: [{ show: "payments" }, { ring: "css:.usual", on: "broker", pad: 4 }] },
        { text: "Tap Not asked yet, to see the usual ones.", do: [{ tap: "css:.usual", then: "open", on: "Not", look: "css:.usual" }] },
        { text: "Ask for the payment, or record it if it's already paid.", do: [{ ring: "css:.askrow", on: "Ask", pad: 4 }, { ring: "css:.paidrow", on: "record", pad: 4 }] },
        { text: "Does this order not have that charge? Tap Not needed.", do: [{ tap: "css:.drop", then: "dropped", on: "Tap", look: "css:.usual" }] },
        { text: "For freight, tap Add charge. Say if it's paid, and pick Freight.", do: [{ show: "top", on: "freight", look: "css:.add" }, { tap: "css:.add", then: "form", on: "Add", look: "css:.choices" }, { show: "freight", on: "pick", look: "css:.kind" }, { ring: "css:.kind", on: "Freight", pad: 6 }] },
        { text: "Type the amount, and tap Save all. It counts in what the goods cost you.", pause: 1, do: [{ show: "typed", on: "amount", look: "css:.amount" }, { tap: "css:.save", then: "saved", on: "Save", look: "css:.freight" }, { ring: "css:.freight", on: "counts", pad: 4 }] },
      ],
      async record({ open, shot }) {
        await orders()
        const page = await record(open, "dan")
        await openSection(page, 2)
        const usual = () => inWindow(page).getByRole("button", { name: /^Not asked yet/ })
        await mark(usual(), "usual")
        await scrollTo(usual(), 0.5)
        await shot(page, "payments")
        await usual().click()
        await page.waitForTimeout(800)
        await scrollTo(usual(), 0.12)
        await mark(inWindow(page).getByRole("button", { name: "Ask for payment: Brokerage Fee" }), "askrow")
        await mark(inWindow(page).getByRole("button", { name: "Record as paid: Brokerage Fee" }), "paidrow")
        await mark(inWindow(page).getByRole("button", { name: "Not needed: Destination Charges" }), "drop")
        await shot(page, "open")
        await inWindow(page).getByRole("button", { name: "Not needed: Destination Charges" }).click()
        await page.waitForTimeout(1500)
        const sure = page.getByRole("button", { name: /^(Remove|Not needed|Yes)/ }).last()
        if (await page.getByRole("alertdialog").count()) await sure.click()
        await page.waitForTimeout(5000)
        await scrollTo(usual(), 0.12)
        await shot(page, "dropped")
        const add = inWindow(page).getByRole("button", { name: "Add charge" }).first()
        await mark(add, "add")
        await openSection(page, 2)
        await shot(page, "top")
        await add.click()
        await page.waitForTimeout(1300)
        const choice = inWindow(page).getByText("For payment (not paid yet)").last()
        await mark(choice.locator("xpath=ancestor::*[.//*[text()='Paid already']][1]"), "choices")
        await scrollTo(choice, 0.35)
        await shot(page, "form")
        await choice.click()
        await page.waitForTimeout(600)
        const kind = page.locator("button[id^=chg-new][id*=ind]").first()
        await kind.click()
        await page.getByRole("option", { name: "Freight", exact: true }).click()
        await page.waitForTimeout(500)
        await mark(kind.locator("xpath=ancestor::div[.//label][1]"), "kind")
        await scrollTo(kind, 0.3)
        await shot(page, "freight")
        const amount = page.locator("input[id^=chg-new][id*=amount]").first()
        await amount.fill("9000")
        await page.evaluate(() => document.activeElement?.blur())
        await mark(amount.locator("xpath=ancestor::div[.//label][1]"), "amount")
        await mark(inWindow(page).getByRole("button", { name: /^Save all/ }), "save")
        await scrollTo(amount, 0.4)
        await shot(page, "typed")
        await inWindow(page).getByRole("button", { name: /^Save all/ }).click()
        await page.waitForTimeout(6000)
        await officeHours()
        const after = await record(open, "dan")
        await openSection(after, 2)
        const row = after.getByTestId("payment-queue-row").filter({ hasText: "Freight" })
        await mark(row, "freight")
        await scrollTo(row, 0.4)
        await shot(after, "saved")
      },
    },
    "help-ipas-documents": {
      number: "21.8",
      title: "How do I attach the documents of an order?",
      level: "everyday",
      action,
      steps: [
        "Open the IPAS, press Your move, then Attach in 5 · Documents. Or open 5 · Documents and press Edit section.",
        "The documents under Needed before signing have a red star. The signing can't start without them.",
        "Press Attach beside a document and pick the file. You can pick more than one.",
        "For a paper that isn't in the list, press Add document.",
        "Press Save all.",
        "On a computer, each document in 5 · Documents also has two boxes: Purchasing has it, and Finance has it. Each department ticks its own.",
      ],
      lines: [
        { text: "An order needs its papers before anyone can sign it.", do: [{ show: "record" }] },
        { text: "Tap Your move, then the button to attach the files.", do: [{ tap: "css:.bar", then: "move", how: "up", on: "Tap" }, { tap: "css:.attach", then: "documents", how: "up", on: "button", look: "css:.first" }] },
        { text: "The ones with a red star are needed.", do: [{ ring: "css:.first", on: "star", pad: 2 }] },
        { text: "Tap Attach beside one, and pick the file.", do: [{ tap: "css:.pick", then: "attached", on: "Attach", look: "css:.first" }, { ring: "css:.first", on: "file", pad: 2 }] },
        { text: "Then tap Save all.", do: [{ tap: "css:.save", then: "saved", on: "Save", look: "css:.five" }] },
        { text: "On a computer, each document also has two boxes, to tick who has the paper.", pause: 1, do: [{ rows: [["Purchasing has it", "Purchasing ticks this one"], ["Finance has it", "Finance ticks this one"]], on: "boxes" }] },
      ],
      async record({ open, shot }) {
        await orders()
        const page = await record(open, "dan")
        await mark(page.getByText(/^Your move ·/).last().locator("xpath=ancestor-or-self::button[1]"), "bar")
        await scrollTo(inWindow(page).getByText("Dan Demo").first(), 0.5)
        await shot(page, "record")
        await yourMove(page)
        const attach = page.getByRole("button", { name: "Attach in 5 · Documents" }).last()
        await mark(attach, "attach")
        await shot(page, "move")
        await attach.click()
        await page.waitForTimeout(1500)
        const row = page.getByRole("group", { name: "Proforma Invoice" })
        await mark(row, "first")
        await mark(row.getByText("Attach", { exact: true }).last(), "pick")
        await scrollTo(row, 0.35)
        await shot(page, "documents")
        await row.locator("input[type=file]").setInputFiles({ name: "Supplier invoice.pdf", mimeType: "application/pdf", buffer: pdf("Proforma Invoice", "Sample only") })
        await page.waitForTimeout(3000)
        await mark(inWindow(page).getByRole("button", { name: /^Save all/ }), "save")
        await scrollTo(row, 0.35)
        await shot(page, "attached")
        await inWindow(page).getByRole("button", { name: /^Save all/ }).click()
        await page.waitForTimeout(6500)
        await officeHours()
        const after = await record(open, "dan")
        await closed(after)
        await mark(head(after, 5), "five")
        await scrollTo(head(after, 5), 0.6)
        await shot(after, "saved")
      },
    },
    "help-ipas-remark": {
      number: "21.13",
      title: "How do I note where an order really is?",
      level: "everyday",
      action,
      steps: [
        "Open the IPAS and press Add remark, near the top. If there is one already, press Edit.",
        "Type one short line, such as: Waiting for the forwarder's booking.",
        "Press Save remark.",
        "Everyone who opens the IPAS sees it. Change it when things move, or empty it to take it away.",
      ],
      lines: [
        { text: "Sometimes the Status alone doesn't tell the whole story.", do: [{ show: "record" }, { ring: "css:.status", on: "Status", pad: 4 }] },
        { text: "So leave a short remark. Near the top, tap Add remark.", do: [{ tap: "css:.add", then: "form", on: "Add", look: "css:.form" }] },
        { text: "Type where the order really is, and tap Save remark.", do: [{ show: "typed", on: "Type", look: "css:.form" }, { tap: "css:.save", then: "saved", on: "Save", look: "css:.remark" }] },
        { text: "Now anyone who opens this order sees it.", do: [{ ring: "css:.remark", on: "sees", pad: 6 }] },
        { text: "When things change, tap Edit and write the new one.", pause: 1, do: [{ ring: "css:.edit", on: "Edit", pad: 4 }] },
      ],
      async record({ open, shot }) {
        const { a } = await orders()
        await rpc("dan", "ipas_set_status", { p_ipas_id: a.id, p_step: "in_transit", p_reached_on: date(-1) })
        const page = await record(open, "dan")
        const status = inWindow(page).getByRole("button", { name: /Status/ }).filter({ hasText: /Status/ }).first()
        await mark(status, "status")
        await mark(inWindow(page).getByRole("button", { name: "Add remark" }), "add")
        await shot(page, "record")
        await inWindow(page).getByRole("button", { name: "Add remark" }).click()
        await page.waitForTimeout(600)
        const form = page.getByTestId("ipas-status-remark-form").last()
        await mark(form, "form")
        await shot(page, "form")
        await form.locator("textarea").fill("On the ship. The forwarder expects it on Friday.")
        await mark(form.getByRole("button", { name: "Save remark" }), "save")
        await shot(page, "typed")
        await form.getByRole("button", { name: "Save remark" }).click()
        await page.waitForTimeout(3000)
        await mark(page.getByTestId("ipas-status-remark").last(), "remark")
        await mark(page.getByTestId("ipas-status-remark").last().getByRole("button", { name: "Edit" }), "edit")
        await shot(page, "saved")
      },
    },
  }),
}
