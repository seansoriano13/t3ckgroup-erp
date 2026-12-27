import { functions } from "../../release-reels/recorder.mjs"
import { buying, date } from "../business.mjs"
import { inWindow, scrollTo } from "../screen.mjs"
import { at, db, people, put, rpc } from "../seed.mjs"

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
  await put("ipas set odoo_copy = jsonb_set(odoo_copy, '{supplier,contact}', '\"sales@demo.local\"')")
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
      for (const box of document.querySelectorAll("input[inputmode=decimal]")) box.value = box.value.replace(/\d/g, "•")
    })
}
/** The same tutorials, with every screen's amounts hidden before it is kept. */
const withoutAmounts = (tutorials) =>
  Object.fromEntries(
    Object.entries(tutorials).map(([key, { record, ...rest }]) => [key, { ...rest, record: ({ shot, ...tools }) => record({ ...tools, shot: async (page, name) => (await hideAmounts(page), shot(page, name)) }) }]),
  )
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
        { text: "Sign-offs shows who has signed. Tap any section to open it.", pause: 1, do: [{ ring: "css:.s6", on: "signed", pad: 0 }, { tap: "css:.s1", then: "order", on: "open", look: "css:.s1" }] },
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
        { text: "Tap Raise IPAS, and it gets its own number.", pause: 1, do: [{ tap: "css:.raise", then: "made", how: "up", on: "Raise" }, { ring: "TGIPAS_* · Coast Rescue (sample)*", on: "number", pad: 6 }] },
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
        await shot(page, "made")
        odoo()
      },
    },
  }),
}
