import { functions } from "../../release-reels/recorder.mjs"
import { buying, cost, sales } from "../business.mjs"
import { inWindow, paper, scrollTo } from "../screen.mjs"
import { at, db, people, put, remove, rpc, seed } from "../seed.mjs"

const action = { label: "Open S0 Evaluation", to: "/costing-matrix" }

/**
 * Hides every amount with dots while `work` runs, even a made-up one: a recording is public, so none may be in it. The
 * page gets its own words back after, because the ERP goes on changing them.
 */
async function withoutAmounts(page, work) {
  await page.evaluate(() => {
    const amount = /[₱€$]\s?\d[\d,]*(?:\.\d+)?|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g
    const dots = (text) => text.replace(amount, (found) => found.replace(/\d/g, "•"))
    const back = []
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      const next = dots(node.nodeValue)
      if (next !== node.nodeValue) back.push([node, "nodeValue", node.nodeValue]) && (node.nodeValue = next)
    }
    for (const [key, all] of [["title", "[title]"], ["placeholder", "[placeholder]"]])
      for (const el of document.querySelectorAll(all)) if (dots(el[key]) !== el[key]) back.push([el, key, el[key]]) && (el[key] = dots(el[key]))
    for (const box of document.querySelectorAll("input"))
      if (/\d/.test(box.value) && /ABC \/|ABC total|Offer|Acquire|SRP|Amount|Marketing/.test(box.ariaLabel ?? "") && !/percent|discount/i.test(box.ariaLabel))
        back.push([box, "value", box.value]) && (box.value = box.value.replace(/\d/g, "•"))
    window.amountsBack = () => back.forEach(([thing, key, words]) => (thing[key] = words))
  })
  await work()
  await page.evaluate(() => window.amountsBack())
}
/**
 * Every tutorial with its amounts hidden, and "S0" said with a zero, as people say it; the caption keeps it as written.
 */
const finished = (tutorials) =>
  Object.fromEntries(
    Object.entries(tutorials).map(([key, { record, lines, ...rest }]) => [
      key,
      {
        ...rest,
        lines: lines.map((line) => (/\bS0\b/.test(line.text) ? { ...line, say: line.text.replace(/\bS0\b/g, "S zero") } : line)),
        record: ({ shot, ...tools }) => record({ ...tools, shot: (page, name) => withoutAmounts(page, () => shot(page, name)) }),
      },
    ]),
  )

/**
 * The evaluation of Sample Harbor, with everyone named and every figure in: Cara is the decider and Ivy approves the
 * specs. `specs: false` leaves the specs waiting, `verdict` is a decision that was taken, `change` is more SQL on the
 * matrix ($1).
 */
export async function sheet({ specs = true, marketing = 4000, verdict, reason = "The price is good.", stage = "cost", change = [], key = "harbor", client: name = "Sample Harbor", start = sales } = {}) {
  const deal = await start()
  const matrix = await cost(name)
  await db(async (client) => {
    const id = await people(client)
    await client.query("begin")
    await client.query("set local session_replication_role = replica")
    const run = (sql, ...values) => client.query(sql, values)
    await run("delete from costing_signer_lists")
    for (const [list, who] of [["final_acquire", "cara"], ["evaluation", "ivy"]]) await run("insert into costing_signer_lists (list_key, employee_id) values ($1, $2)", list, id[who])
    await run("update costing_matrices set technical_incharge_id = $2, compliance_officer_id = $3, compliance = 'complies' where id = $1", matrix, id.leo, id.gina)
    await run("insert into costing_matrix_money (matrix_id) values ($1) on conflict do nothing", matrix)
    await run("update costing_matrix_money set marketing = $2, default_factor = 1.5, final_acquire_percent = -30 where matrix_id = $1", matrix, marketing)
    await run("update costing_components set compliance = 'complies', status = 'source_out', source = 'local' where tender_line_id in (select id from costing_tender_lines where matrix_id = $1)", matrix)
    await run("update costing_component_costs set odoo_unit = round(acquire_unit * 2, -2), final_acquire_typed = false where component_id in (select c.id from costing_components c join costing_tender_lines l on l.id = c.tender_line_id where l.matrix_id = $1)", matrix)
    await run("update costing_tender_lines set source = 'sor_line' where matrix_id = $1", matrix)
    if (specs) await run("insert into costing_signoffs (matrix_id, role, signed_by, signed_at) values ($1, 'evaluation_approved', $2, $3)", matrix, id.ivy, at(-2, 14))
    await run("update sales_opportunities set flow_stage_id = $2 where id = $1", deal[key], deal.stage[stage])
    for (const sql of change) await run(sql, matrix)
    await client.query("commit")
  })
  if (verdict) {
    await rpc("cara", "costing_decide_bid", { p_matrix_id: matrix, p_verdict: verdict, p_reason: reason })
    await put("costing_bid_decisions set decided_at = $2 where matrix_id = $1", [matrix, at(-1, 10)])
    await remove("notifications")
  }
  return { ...deal, matrix }
}
/** Sample Tower after it was won: two of its three items were ordered, so their real cost is known. */
export const bought = async () =>
  sheet({
    key: "tower",
    client: "Sample Tower",
    start: buying,
    stage: "won",
    verdict: "go",
    change: ["Full body harness", "Anchor point"].map(
      (item, i) => `update purchase_request_items p set status = 'purchased', po_number = 'P90501', odoo_po_line_ids = array[${9100 + i}],
         component_id = (select c.id from costing_components c join costing_tender_lines l on l.id = c.tender_line_id where l.matrix_id = $1 and c.name = '${item}') where p.name = '${item}'`,
    ),
  })
/** The evaluation on one person's phone. */
export const openSheet = async (open, who, id) => {
  const page = await open(who, `/costing-matrix/${id}`, /^The deal$|^Lines (come|were)/)
  await page.waitForTimeout(1500)
  return page
}
/** The button of one step: Costs, Final Acquire, Other costs, Offers or Specs. */
const step = (page, name) => page.locator("ol[aria-label=Steps] button").filter({ has: page.getByText(name, { exact: true }) })
/** The films are made at any hour: a time in the night reads as ten in the morning. */
const daytime = (page) =>
  page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      const next = node.nodeValue.replace(/\b\d{1,2}(:\d\d) ?(AM|PM)/g, "10$1 AM")
      if (next !== node.nodeValue) node.nodeValue = next
    }
  })
const card = (page) => page.getByTestId("corridor-decision")
/** Names on the Bid decision card, for the rings and the finger. */
const nameTheCard = (page) =>
  card(page).evaluate((el) => {
    el.classList.add("the-card")
    const names = {
      "the-figures": "[data-testid=corridor-decision-figures]", "the-live": "[data-testid=corridor-decision-live]", "the-lock": "[data-testid=corridor-decision-locked]",
      "the-cleared": "[data-testid=corridor-decision-cleared]", "the-why": "[data-testid=corridor-decision-why]", "the-reason": "textarea", choices: "[aria-label=Decide]",
    }
    for (const [name, where] of Object.entries(names)) el.querySelector(where)?.classList.add(name)
    const checks = el.querySelector("ul:has(li button svg)")
    checks?.parentElement.classList.add("the-checks")
    checks?.querySelector("li:last-child")?.classList.add("the-specs")
    for (const [i, button] of [...el.querySelectorAll("[aria-label=Decide] button")].entries()) button.classList.add(["pick-go", "pick-revise", "pick-no"][i])
  })
/** The Bid decision card, on the screen. */
const toCard = async (page, place = 0.04) => {
  await scrollTo(card(page), place)
  await page.waitForTimeout(300)
}
/** Types into one of the sheet's boxes, which saves when it is left. */
const type = async (page, label, value) => {
  const box = page.getByLabel(label, { exact: true }).first()
  await box.click()
  await page.waitForTimeout(200)
  await box.press("ControlOrMeta+a")
  await box.pressSequentially(value)
  await box.blur()
  await page.waitForTimeout(1400)
}
/** Names the first box called so, for the finger. */
const box = async (page, label, name) => mark(page.getByLabel(label, { exact: true }).first(), name)
/** Gives a thing a name of its own for the finger. */
export const mark = (locator, name) => locator.evaluate((el, as) => el.classList.add(as), name)
/** Names on the deal's bar, for the rings: the bar itself and the two amounts under it. */
const nameTheBar = (page) =>
  page.getByTestId("corridor-deal").evaluate((el) => {
    el.classList.add("the-deal")
    el.querySelector(".rounded-full").classList.add("the-bar")
    for (const box of el.querySelectorAll(".whitespace-nowrap")) box.classList.add(/^ABC/.test(box.textContent) ? "the-abc" : "the-floor")
  })
/** Moves a row of tabs sideways until this one is in the middle, in a way that a recording keeps. */
const aside = (tab) =>
  tab.evaluate((el) => {
    let row = el.parentElement
    while (row && row.scrollWidth <= row.clientWidth + 4) row = row.parentElement
    if (!row) return
    row.scrollLeft = 0
    const inner = row.firstElementChild
    inner.style.marginLeft = "0px"
    const { left, width } = el.getBoundingClientRect()
    inner.style.marginLeft = `${-Math.max(0, left + width / 2 - row.getBoundingClientRect().left - row.clientWidth * 0.55)}px`
  })
/** The open window at its top. */
const toTop = async (page) => {
  await scrollTo(inWindow(page).getByRole("button", { name: "People" }), 0.5)
  await page.waitForTimeout(300)
}
/** Removes the evaluations that were started from an S0 alone. */
const forget = () => remove("costing_matrices where opportunity_id is null")
/** An evaluation started from an S0 alone, with Ana and Dan in charge, and its figures in. Gives its id. */
export async function alone(by = "ana") {
  await forget()
  const id = await db(people)
  const made = await rpc(by, "costing_standalone_open", { p_s0_number: "S090205", p_sales_incharge: id.ana, p_pms_incharge: id.dan, p_lines: [{ name: "Life jacket", quantity: 20, unit: "pc" }, { name: "Throw bag 20 m", quantity: 8, unit: "pc" }] })
  const matrix = (made.data ?? made).matrix_id
  await db(async (client) => {
    await client.query("begin")
    await client.query("set local session_replication_role = replica")
    await client.query("update costing_components set status = 'source_out', source = 'local' where tender_line_id in (select id from costing_tender_lines where matrix_id = $1)", [matrix])
    await client.query("insert into costing_tender_line_prices (tender_line_id, abc_unit, final_offer_unit) select id, 4400 + position * 100, 4000 + position * 100 from costing_tender_lines where matrix_id = $1 on conflict (tender_line_id) do update set abc_unit = excluded.abc_unit, final_offer_unit = excluded.final_offer_unit", [matrix])
    await client.query("insert into costing_component_costs (component_id, acquire_unit, final_acquire_unit, odoo_unit) select c.id, 1700, 1700, 3400 from costing_components c join costing_tender_lines l on l.id = c.tender_line_id where l.matrix_id = $1 on conflict (component_id) do update set acquire_unit = 1700, final_acquire_unit = 1700, odoo_unit = 3400", [matrix])
    await client.query("commit")
  })
  return matrix
}
/** Fills "New evaluation from an S0" as Ana, with Odoo's made-up order. `before` runs on the empty form. */
export async function startNew(page, before) {
  functions["odoo-sor-lookup"] = () => ({ success: true, found: true, items: [{ product_name: "Life jacket", quantity: 20, unit: "pc", odoo_line_id: 9001 }, { product_name: "Throw bag 20 m", quantity: 8, unit: "pc", odoo_line_id: 9002 }] })
  await page.getByTestId("new-standalone").click()
  const box = inWindow(page).getByLabel("S0 number")
  await box.waitFor()
  await page.waitForTimeout(700)
  await mark(box, "number-box")
  await before?.()
  await box.fill("S090205")
  const buyer = inWindow(page).getByLabel("Purchasing in-charge")
  await mark(buyer, "people-box")
  await buyer.click()
  await page.getByRole("option", { name: /Dan Demo/ }).first().click()
  await page.waitForTimeout(500)
}

export default {
  seed,
  tutorials: finished({
    "help-evaluation-what": {
      number: "14.1",
      title: "What is the S0 Evaluation for?",
      level: "basic",
      action,
      steps: [
        "It answers one question about a deal: should we bid, and at what price?",
        "ABC is the client's budget. Our offer should not go over it.",
        "Go floor is the lowest offer that still earns what the company wants.",
        "Sales, Purchasing and Technical fill it in. Then a decider picks Go, Revise or No-go, with a reason.",
        "S0 is the start of a sale order's number in Odoo, like S01237.",
      ],
      lines: [
        { text: "A client asks for a price. Should we bid, and for how much? That's what the S0 Evaluation is for.", do: [{ show: "top" }, { ring: "css:.the-deal", on: "much" }] },
        { text: "ABC is the client's budget. The client can't accept an offer above it.", do: [{ ring: "css:.the-abc", on: "ABC", pad: 10 }] },
        { text: "The Go floor is the lowest offer that still earns enough.", do: [{ ring: "css:.the-floor", on: "floor", pad: 10 }] },
        { text: "The dot is our offer. Keep it between the two.", do: [{ ring: "css:.the-bar", on: "dot", pad: 10 }] },
        { text: "When everything is filled in, a decider picks Go, Revise, or No-go.", pause: 1, do: [{ show: "decide", how: "up", on: "decider" }, { person: "Cara, a decider", on: "decider" }, { ring: "css:.choices", on: "Go", pad: 8 }] },
      ],
      async record({ open, shot }) {
        const { harbor } = await sheet()
        const page = await openSheet(open, "ana", harbor)
        const deal = page.getByTestId("corridor-deal")
        await scrollTo(deal, 0.12)
        await nameTheBar(page)
        await shot(page, "top")
        const cara = await openSheet(open, "cara", harbor)
        await cara.getByLabel("Reason for the decision").fill("The price is good.")
        await nameTheCard(cara)
        await toCard(cara)
        await shot(cara, "decide")
      },
    },
    "help-evaluation-who": {
      number: "14.2",
      title: "Who fills in what?",
      level: "basic",
      action,
      steps: [
        "Costs: Purchasing types what each item costs us.",
        "Final Acquire: the planned cost. The ERP works it out, and a decider can change it.",
        "Other costs: Purchasing types the amounts. Sales can type a percent.",
        "Offers: Sales types the client's budget and our Final Offer.",
        "Specs: Technical checks each product, then the evaluation is approved.",
        "Press People to see or change who is in charge of each part.",
      ],
      lines: [
        { text: "Many people fill in one S0 Evaluation. The steps show whose turn it is.", do: [{ show: "steps" }, { ring: "css:.steps", on: "steps", pad: 6 }] },
        { text: "Purchasing types what the items cost us, and the other costs.", do: [{ ring: "css:.step-costs", on: "Purchasing", pad: 3 }, { ring: "css:.step-other", on: "other", pad: 3 }] },
        { text: "Sales types the client's budget, and our offer.", do: [{ ring: "css:.step-offers", on: "Sales", pad: 3 }] },
        { text: "Technical checks that the products fit what the client asked for.", do: [{ ring: "css:.step-specs", on: "Technical", pad: 3 }] },
        { text: "Final Acquire is our planned cost. The ERP works it out, and a decider can change it.", do: [{ ring: "css:.step-final", on: "Final", pad: 3 }] },
        { text: "To see who is in charge of each part, go up and tap People.", pause: 1.2, do: [{ show: "top", on: "go" }, { tap: "People", then: "people", on: "tap" }] },
      ],
      async record({ open, shot }) {
        const { harbor } = await sheet({ specs: false, change: ["update costing_component_costs set acquire_unit = null, final_acquire_unit = null where component_id = (select c.id from costing_components c join costing_tender_lines l on l.id = c.tender_line_id where l.matrix_id = $1 and l.position = 2)"] })
        const page = await openSheet(open, "ana", harbor)
        const steps = page.locator("ol[aria-label=Steps]")
        for (const [i, name] of ["costs", "final", "other", "offers", "specs"].entries()) await mark(steps.locator("li").nth(i), `step-${name}`)
        await mark(steps, "steps")
        await scrollTo(steps, 0.2)
        await shot(page, "steps")
        await toTop(page)
        await shot(page, "top")
        await page.getByRole("button", { name: "People" }).click()
        await page.waitForTimeout(600)
        await shot(page, "people")
      },
    },
    "help-evaluation-open": {
      number: "14.3",
      title: "How do I open an S0 Evaluation, or start one?",
      level: "basic",
      action,
      steps: [
        "From a deal: open its SOR, press PMS, then Open S0 Evaluation.",
        "If it says No S0 Evaluation yet, the deal's flow has not opened it.",
        "From the menu: open Sales, then S0 Evaluation. The list shows the ones you can see.",
        "With no SOR: press New evaluation from an S0. Type the S0 number, pick the Sales in-charge and the Purchasing in-charge, then press Start evaluation.",
        "If that S0 already has an evaluation, that one opens.",
      ],
      lines: [
        { text: "Does your deal have an SOR? Open it, and tap PMS.", do: [{ show: "sor" }, { tap: "css:.pms-tab", then: "pms", on: "tap" }] },
        { text: "Tap Open S0 Evaluation.", do: [{ tap: "Open S0 Evaluation", then: "sheet", how: "up", on: "Open" }] },
        { text: "No SOR yet, only an S0 number? Go to the S0 Evaluation page, and tap New evaluation from an S0.", do: [{ show: "list", how: "side", on: "Go" }, { tap: "New evaluation from an S0", then: "blank", how: "up", on: "New", look: "css:.number-box" }] },
        { text: "Type the number, and pick who is in charge for Sales and for Purchasing.", do: [{ show: "filled", on: "number", look: "css:.number-box" }, { look: "css:.people-box", on: "pick" }] },
        { text: "Tap Start evaluation. The items come from Odoo.", pause: 1.2, do: [{ tap: "Start evaluation", then: "started", how: "side", on: "Start", look: "Lines were pulled*" }] },
      ],
      async record({ open, shot }) {
        const { harbor } = await sheet()
        await forget()
        const page = await open("ana", `/sors?open=sor:${harbor}`, "This stage")
        await page.waitForTimeout(1800)
        const tab = page.getByText("PMS", { exact: true }).last()
        await mark(tab, "pms-tab")
        await aside(tab)
        await shot(page, "sor")
        await tab.click()
        await page.getByRole("button", { name: "Open S0 Evaluation" }).waitFor()
        await page.waitForTimeout(900)
        await aside(tab)
        await shot(page, "pms")
        await page.getByRole("button", { name: "Open S0 Evaluation" }).click()
        await page.getByText("The deal", { exact: true }).waitFor()
        await page.waitForTimeout(1500)
        await shot(page, "sheet")
        const list = await open("ana", "/costing-matrix", "New evaluation from an S0")
        await list.waitForTimeout(1200)
        await shot(list, "list")
        await startNew(list, async () => shot(list, "blank"))
        await shot(list, "filled")
        await list.getByTestId("standalone-start").click()
        await list.getByText(/Lines were pulled/).waitFor()
        await list.waitForTimeout(2500)
        await shot(list, "started")
        delete functions["odoo-sor-lookup"]
        await forget()
      },
    },
    "help-evaluation-offer": {
      number: "14.4",
      title: "How do I type the client's budget and our offer?",
      level: "everyday",
      action,
      steps: [
        "Open the evaluation and press the Offers step. Only Sales, meaning the deal's team, can type here.",
        "ABC / unit is the client's budget for one piece. Offer / unit is our price for one piece.",
        "If the client gave one total only, press One total beside Client ABC and type it once. Final Offer has the same choice.",
        "It saves when you leave the box.",
        "Look at The deal. The dot, our offer, should stay under the ABC.",
      ],
      lines: [
        { text: "You're in Sales, and the costs are ready. Tap the Offers step.", do: [{ show: "top" }, { person: "Ana, sales", on: "Sales" }, { tap: "css:.step-offers", then: "blank", on: "Offers", look: "css:.abc-box" }] },
        { text: "Under ABC per unit, type the client's budget for one piece.", do: [{ ring: "css:.abc-box", on: "ABC", pad: 8 }, { show: "abc", on: "type" }] },
        { text: "Under Offer per unit, type our price for one piece.", do: [{ ring: "css:.offer-box", on: "Offer", pad: 8 }, { show: "offer", on: "type" }] },
        { text: "Did the client give only one total? Tap One total, and type it once.", do: [{ show: "modes", on: "client", look: "css:.abc-total" }, { ring: "css:.abc-total", on: "One", pad: 8 }] },
        { text: "It saves by itself. Then check the deal. Our dot should stay under the client's budget.", pause: 1, do: [{ show: "deal", how: "up", on: "check" }, { ring: "css:.the-bar", on: "dot", pad: 12 }] },
      ],
      async record({ open, shot }) {
        const { harbor } = await sheet({ change: ["update costing_tender_line_prices set abc_unit = null, final_offer_unit = null where tender_line_id in (select id from costing_tender_lines where matrix_id = $1)"] })
        const page = await openSheet(open, "ana", harbor)
        const offers = step(page, "Offers")
        await mark(offers, "step-offers")
        await step(page, "Costs").click()
        await scrollTo(offers, 0.5)
        await shot(page, "top")
        await offers.click()
        await page.waitForTimeout(500)
        const near = async () => {
          await box(page, "ABC / unit 1", "abc-box")
          await box(page, "Final Offer / unit 1", "offer-box")
          await scrollTo(page.getByTestId("corridor-line").first(), 0.25)
          await page.waitForTimeout(300)
        }
        await near()
        await shot(page, "blank")
        await type(page, "ABC / unit 1", "10450")
        await near()
        await shot(page, "abc")
        await type(page, "Final Offer / unit 1", "9500")
        await near()
        await shot(page, "offer")
        await type(page, "ABC / unit 2", "23100")
        await type(page, "Final Offer / unit 2", "21000")
        await mark(page.getByRole("group", { name: "How the ABC is typed" }).getByRole("button", { name: "One total" }), "abc-total")
        await scrollTo(page.getByTestId("corridor-abc-mode"), 0.2)
        await shot(page, "modes")
        await scrollTo(page.getByTestId("corridor-deal"), 0.1)
        await nameTheBar(page)
        await shot(page, "deal")
      },
    },
    "help-evaluation-costs": {
      number: "14.5",
      title: "How do I add each item's cost and source?",
      level: "everyday",
      action,
      steps: [
        "Open the evaluation and press the Costs step. This part is Purchasing's.",
        "In the Supplier price box, type the cost of one piece. It saves when you leave the box.",
        "Press the item's name to open it. Under Purchasing, set Source to Local or Import.",
        "Under Product, you can also type the Offer Specification, which is what we will supply.",
        "If the item has a Canvass, the winning price fills the cost by itself.",
      ],
      lines: [
        { text: "Purchasing types what each item costs. Tap the Costs step.", do: [{ show: "top" }, { person: "Dan, purchasing", on: "Purchasing" }, { tap: "css:.step-costs", then: "blank", on: "Costs", look: "css:.cost-box" }] },
        { text: "Type the supplier's price for one piece. It saves when you leave the box.", do: [{ ring: "css:.cost-box", on: "price", pad: 8 }, { show: "typed", on: "saves" }] },
        { text: "Where does the item come from? Tap its name.", do: [{ tap: "css:.line-name", then: "line", how: "side", on: "Tap" }] },
        { text: "Go down to Purchasing. Under Source, pick Local or Import.", do: [{ show: "source", on: "down", look: "css:.source-box" }, { tap: "css:.source-box", then: "choices", on: "Source" }, { show: "picked", on: "Import" }] },
        { text: "And if you made a canvass, the winner's price fills in the cost by itself.", pause: 1, do: [{ ring: "css:.acquire-box", on: "price", pad: 10 }] },
      ],
      async record({ open, shot }) {
        const { harbor } = await sheet({ change: ["update costing_component_costs set acquire_unit = null, final_acquire_unit = null where component_id in (select c.id from costing_components c join costing_tender_lines l on l.id = c.tender_line_id where l.matrix_id = $1)", "update costing_components set source = null where tender_line_id in (select id from costing_tender_lines where matrix_id = $1)"] })
        const page = await openSheet(open, "dan", harbor)
        const costs = step(page, "Costs")
        await step(page, "Offers").click()
        // marked after the page has moved: drawing the step again would take the mark away
        await page.waitForTimeout(800)
        await mark(costs, "step-costs")
        await scrollTo(costs, 0.3)
        await shot(page, "top")
        await costs.click()
        await page.waitForTimeout(500)
        const near = async () => {
          await box(page, "Acquire / unit Sample Full body harness", "cost-box")
          await mark(page.getByRole("button", { name: /^Open line 1/ }), "line-name")
          await scrollTo(page.getByTestId("corridor-line").first(), 0.25)
          await page.waitForTimeout(300)
        }
        await near()
        await shot(page, "blank")
        await type(page, "Acquire / unit Sample Full body harness", "3990")
        await near()
        await shot(page, "typed")
        await page.getByRole("button", { name: /^Open line 1/ }).click()
        await page.getByTestId("line-detail").waitFor()
        await page.waitForTimeout(1200)
        await shot(page, "line")
        const source = page.getByLabel("Source 1.1", { exact: true })
        const there = async () => {
          await mark(source, "source-box")
          await box(page, "Acquire 1.1", "acquire-box")
          await scrollTo(source, 0.4)
          await page.waitForTimeout(300)
        }
        await there()
        await shot(page, "source")
        await source.click()
        await page.getByRole("option", { name: "Local" }).waitFor()
        await page.waitForTimeout(400)
        await shot(page, "choices")
        await page.getByRole("option", { name: "Local" }).click()
        await page.waitForTimeout(1500)
        await there()
        await shot(page, "picked")
      },
    },
    "help-evaluation-other-costs": {
      number: "14.6",
      title: "How do I add labor, delivery and other costs?",
      level: "everyday",
      action,
      steps: [
        "Open the evaluation and press the Other costs step.",
        "Type the amount, or type the percent of the ABC, which is the client's budget. The ERP fills in the other one.",
        "An amount from a percent changes by itself when the ABC changes.",
        "Purchasing can type both. Sales can type only the percent.",
        "The Range shows what is usual. It turns orange when your cost is below or above it.",
        "For one more cost, press Add a cost under, then pick the kind.",
      ],
      lines: [
        { text: "Labor, delivery and permits cost money too. They go in the Other costs step.", do: [{ show: "blank" }, { person: "Dan, purchasing", on: "Labor" }, { ring: "css:.step-other", on: "Other", pad: 3 }] },
        { text: "Do you know the amount? Type it, and the ERP works out the percent.", do: [{ ring: "css:.amount-box", on: "amount", pad: 8 }, { show: "amount", on: "works" }, { ring: "css:.amount-percent", on: "percent", pad: 8 }] },
        { text: "Or type a percent of the client's budget, and the ERP works out the amount.", do: [{ ring: "css:.percent-box", on: "percent", pad: 8 }, { show: "percent", on: "works" }, { ring: "css:.percent-amount", on: "amount", pad: 8 }] },
        { text: "The range shows what's usual. It turns orange when your cost is outside it.", do: [{ show: "above", on: "orange" }, { ring: "css:.range-off", on: "orange", pad: 8 }] },
        { text: "Need one more? Go to the bottom, and tap Add a cost under.", pause: 1, do: [{ show: "bottom", on: "bottom" }, { ring: "css:.add-cost", on: "tap", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const { harbor } = await sheet({ change: ["update costing_cost_rows set abc_pct = null, acquire_unit = null where matrix_id = $1 and category_key in ('labor', 'logistics')"] })
        const page = await openSheet(open, "dan", harbor)
        const other = step(page, "Other costs")
        await other.click()
        await page.waitForTimeout(600)
        const near = async () => {
          await mark(other, "step-other")
          await box(page, "Amount of Labor", "amount-box")
          await box(page, "Percent of the ABC for Labor", "amount-percent")
          await box(page, "Percent of the ABC for Logistics & Transportation", "percent-box")
          await box(page, "Amount of Logistics & Transportation", "percent-amount")
          await scrollTo(other, 0.06)
          await page.waitForTimeout(300)
        }
        await near()
        await shot(page, "blank")
        await type(page, "Amount of Labor", "20000")
        await near()
        await shot(page, "amount")
        await type(page, "Percent of the ABC for Logistics & Transportation", "6")
        await near()
        await shot(page, "percent")
        await type(page, "Percent of the ABC for Equipment & Tools", "6")
        await near()
        await mark(page.getByTestId("corridor-other-cost").nth(2).getByText(/^Range/).first(), "range-off")
        await shot(page, "above")
        const add = page.getByLabel("Add a cost under a category")
        await mark(add, "add-cost")
        await scrollTo(add, 0.6)
        await shot(page, "bottom")
      },
    },
    "help-evaluation-compliance": {
      number: "14.7",
      title: "What are Compliance Requirements, and who answers them?",
      level: "everyday",
      action,
      steps: [
        "They say which government clearances a product needs, like FDA or NTC.",
        "Sales or Purchasing names the Compliance Officer: open the evaluation and press People.",
        "The Compliance Officer opens the deal on the Technical page, presses a product, then Answer.",
        "Choose None needed, or Needs kinds and tick each one. Press Save.",
        "For a product that needs one, Purchasing opens the item in the S0 Evaluation and answers for the supplier: Checking, Supplier has it, or Supplier doesn't have it.",
      ],
      lines: [
        { text: "Some products need a government clearance, like FDA or NTC. The Compliance Officer says which ones.", do: [{ show: "products" }, { person: "Gina, compliance officer", on: "Officer" }] },
        { text: "On the Technical page, tap the product, then tap Answer.", do: [{ tap: "css:.product-row", then: "opened", on: "tap" }, { tap: "css:.answer", then: "editor", on: "Answer", look: "css:.requirements" }] },
        { text: "Pick None needed. Or pick Needs kinds, and tick the ones it needs.", do: [{ ring: "None needed", on: "None", pad: 6 }, { show: "ticked", on: "Needs", look: "css:.requirements" }, { ring: "Needs kinds", on: "kinds", pad: 6 }, { ring: "css:.the-kind", on: "tick", pad: 8 }] },
        { text: "Tap Save.", do: [{ tap: "Save", then: "saved", on: "Save", look: "css:.requirements" }] },
        { text: "Then Purchasing opens the item in the S0 Evaluation, and says if the supplier has the paper.", pause: 1.2, do: [{ show: "buyer", how: "side", on: "Purchasing", look: "css:.supplier" }, { person: "Dan, purchasing", on: "Purchasing" }, { ring: "css:.supplier", on: "says", pad: 8 }] },
      ],
      async record({ open, shot }) {
        const { harbor } = await sheet()
        const page = await open("gina", `/technical/${harbor}`, /^1\.1/)
        await page.waitForTimeout(1500)
        const product = page.getByText(/^1\.1/).last()
        await mark(product, "product-row")
        await shot(page, "products")
        await product.click()
        await page.getByRole("button", { name: /^Answer Compliance Requirements for 1\.1/ }).waitFor()
        await page.waitForTimeout(700)
        const cell = page.getByTestId("compliance-requirements").first()
        await mark(page.getByRole("button", { name: /^Answer Compliance Requirements for 1\.1/ }), "answer")
        await scrollTo(product, 0.2)
        await shot(page, "opened")
        await page.getByRole("button", { name: /^Answer Compliance Requirements for 1\.1/ }).click()
        await page.waitForTimeout(500)
        const editor = page.getByTestId("compliance-requirements-editor")
        await mark(editor, "requirements")
        await scrollTo(product, 0.1)
        await shot(page, "editor")
        await editor.getByRole("button", { name: "Needs kinds" }).click()
        await editor.getByText("NTC", { exact: true }).click()
        await mark(editor.getByText("NTC", { exact: true }).locator(".."), "the-kind")
        await page.waitForTimeout(300)
        await shot(page, "ticked")
        await editor.getByRole("button", { name: "Save" }).click()
        await editor.waitFor({ state: "hidden" })
        await page.waitForTimeout(900)
        await mark(cell, "requirements")
        await scrollTo(product, 0.2)
        await shot(page, "saved")
        const dan = await openSheet(open, "dan", harbor)
        await step(dan, "Costs").click()
        await dan.getByRole("button", { name: /^Open line 1/ }).click()
        const supplier = dan.getByTestId("supplier-answer").first()
        await supplier.waitFor()
        await dan.waitForTimeout(900)
        await supplier.getByRole("button", { name: /Answer for the supplier/ }).click()
        await supplier.getByRole("button", { name: "Supplier has it" }).click()
        await mark(supplier, "supplier")
        await scrollTo(supplier, 0.3)
        await dan.waitForTimeout(300)
        await shot(dan, "buyer")
      },
    },
    "help-evaluation-actual": {
      number: "14.8",
      title: "How do I read planned and actual revenue?",
      level: "everyday",
      action,
      steps: [
        "On the S0 Evaluation page, each deal shows Planned and Actual revenue.",
        "Planned is what we expected to earn. Actual uses the real cost of the items that were bought.",
        "A red row means Actual is lower than Planned. To see only those, press Filters, then Margin.",
        "Draft means an IPAS of the deal is not finished, so Actual can still change.",
        "For the details, open the deal, press Overview, and go down to Planned vs Actual.",
      ],
      lines: [
        { text: "Did a deal earn what we planned? The S0 Evaluation page tells you.", do: [{ show: "list" }, { person: "Cara, a decider", on: "planned" }] },
        { text: "Planned is what we expected to earn. Actual uses the real cost of what we bought.", do: [{ ring: "css:.planned", on: "Planned", pad: 8 }, { ring: "css:.actual", on: "Actual", pad: 8 }] },
        { text: "A red row means we're earning less than planned.", do: [{ ring: "css:.the-row", on: "red", pad: 6 }] },
        { text: "For the details, open the deal and tap Overview. Then go down to Planned vs Actual.", do: [{ tap: "css:.the-row", then: "sheet", how: "up", on: "open" }, { tap: "Overview", then: "overview", on: "Overview", look: "css:.compare" }] },
        { text: "The difference is in red. Draft means the order's papers aren't finished, so this can still change.", pause: 1, do: [{ ring: "css:.difference", on: "difference", pad: 6 }, { ring: "css:.draft", on: "Draft", pad: 8 }] },
      ],
      async record({ open, shot }) {
        const { tower } = await bought()
        const list = await open("cara", "/costing-matrix", "New evaluation from an S0")
        const row = list.getByTestId("costing-matrix-row").first()
        await row.waitFor()
        await list.waitForTimeout(1200)
        await mark(row, "the-row")
        await mark(list.getByTestId("costing-matrix-planned").first(), "planned")
        await mark(list.getByTestId("costing-matrix-actual").first(), "actual")
        await shot(list, "list")
        const page = await openSheet(open, "cara", tower)
        await shot(page, "sheet")
        await page.getByTestId("corridor-overview").click()
        await page.waitForTimeout(1500)
        const compare = page.getByTestId("summary-planned-actual")
        await mark(compare, "compare")
        await mark(compare.getByText(/^Difference/).locator(".."), "difference")
        await mark(page.getByTestId("summary-actual-draft"), "draft")
        await scrollTo(compare, 0.35)
        await page.waitForTimeout(300)
        await shot(page, "overview")
      },
    },
    "help-evaluation-decide": {
      number: "14.9",
      title: "How do I choose Go, Revise or No-go?",
      level: "everyday",
      action,
      steps: [
        "Only the people on the deciders' list, or a Super Admin, can decide.",
        "Open the evaluation and go down to Bid decision. Check what is still not done.",
        "Type your reason. The buttons stay gray without one.",
        "Go: we bid, and the sheet is locked. Revise: send it back for a new price. No-go: we don't bid.",
        "A Go asks you to confirm. Revise and No-go are saved at once, and the deal's team is told.",
      ],
      lines: [
        { text: "You're a decider, and the evaluation is ready. Go down to Bid decision.", do: [{ show: "ready" }, { person: "Cara, a decider", on: "decider" }, { ring: "css:.the-checks", on: "ready", pad: 4 }] },
        { text: "Look at the offer, the budget and the revenue. Then type your reason.", do: [{ ring: "css:.the-figures", on: "offer", pad: 8 }, { show: "reason", on: "type", look: "css:.the-reason" }] },
        { text: "Go means we bid. Revise sends it back for a new price. No-go means we don't bid.", do: [{ ring: "css:.pick-go", on: "Go", pad: 5 }, { ring: "css:.pick-revise", on: "Revise", pad: 5 }, { ring: "css:.pick-no", on: "Nogo", pad: 5 }] },
        { text: "If you tap Go, check the numbers, then tap Go again.", do: [{ tap: "css:.pick-go", then: "confirm", how: "up", on: "Go" }, { tap: "css:.sure", then: "gone", how: "down", on: "again", look: "css:.the-card" }] },
        { text: "Your decision and your reason are saved, and the sheet is now locked.", pause: 1, do: [{ ring: "css:.the-live", on: "decision", pad: 8 }] },
      ],
      async record({ open, shot }) {
        const { harbor } = await sheet()
        const page = await openSheet(open, "cara", harbor)
        await nameTheCard(page)
        await toCard(page, 0.12)
        await shot(page, "ready")
        await page.getByLabel("Reason for the decision").fill("The price is good, and the client is ready.")
        await nameTheCard(page)
        await toCard(page, 0.12)
        await shot(page, "reason")
        await card(page).getByRole("button", { name: /^Go:/ }).click()
        await page.getByText("Go on this bid?").waitFor()
        await page.waitForTimeout(600)
        const sure = page.getByRole("button", { name: "Go", exact: true }).last()
        await mark(sure, "sure")
        await shot(page, "confirm")
        await sure.click()
        await page.getByTestId("corridor-decision-live").waitFor()
        await page.waitForTimeout(1500)
        await daytime(page)
        await nameTheCard(page)
        await toCard(page, 0.25)
        await shot(page, "gone")
      },
    },
    "help-evaluation-print": {
      number: "14.10",
      title: "How do I print the S0 Evaluation?",
      level: "everyday",
      action,
      steps: [
        "Open the evaluation and press Print at the top. On a phone it is a small printer.",
        "It opens in a new window. Pick your printer, or choose Save as PDF.",
        "Page 1 has the items, the numbers, the decision and who approved the specs. The next page has the full specifications.",
        "Someone who can't see all the figures gets only the specifications.",
        "Nothing opens? Allow pop-ups for the ERP in your browser, then press Print again.",
      ],
      lines: [
        { text: "Need the S0 Evaluation on paper? Open it, and tap the printer at the top.", do: [{ show: "sheet" }, { tap: "css:.printer", then: "paper", how: "up", on: "printer", look: "css:.items" }] },
        { text: "It opens in a new window, with the client's items.", do: [{ ring: "css:.items", on: "items", pad: 2 }] },
        { text: "Below are the decision, the reason, and who approved the specs.", do: [{ show: "decision", how: "up", on: "decision", look: "css:.verdict" }, { ring: "css:.verdict", on: "reason", pad: 2 }, { ring: "css:.approved", on: "approved", pad: 2 }] },
        { text: "Pick your printer, or save it as a PDF.", do: [{ look: "css:.verdict", on: "printer" }] },
        { text: "Nothing opened? Let the browser open pop-ups for the ERP, and tap the printer again.", pause: 1, do: [{ show: "sheet", how: "down", on: "popups" }, { ring: "css:.printer", on: "printer", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const { harbor } = await sheet({ verdict: "go" })
        const page = await openSheet(open, "cara", harbor)
        const print = page.locator("[role=dialog] button").filter({ hasText: /^Print$/ }).first()
        await mark(print, "printer")
        await shot(page, "sheet")
        const [printed] = await Promise.all([page.waitForEvent("popup"), print.click()])
        await printed.waitForTimeout(4000)
        let html
        await withoutAmounts(printed, async () => (html = await printed.content()))
        await printed.close()
        await shot(await paper(page, html, { x: 40, y: 20, width: 470, height: 480 }, { items: [48, 165, 455, 90] }), "paper")
        await shot(await paper(page, html, { x: 40, y: 290, width: 420, height: 460 }, { verdict: [48, 500, 405, 68], approved: [48, 605, 260, 105] }), "decision")
      },
    },
    "help-evaluation-go-gray": {
      number: "14.12",
      title: "Why is the Go button gray?",
      level: "tricky",
      action,
      steps: [
        "The line under the buttons says why Go is off.",
        "Every line needs a Final Offer first: Sales types the offer in the Offers step.",
        "A Go waits for the specs to be approved: Technical checks each product, then someone on the evaluation list approves it.",
        "Write a reason to decide: type your reason. All three buttons need one.",
        "Revise and No-go don't wait for the specs.",
      ],
      lines: [
        { text: "You're a decider, and Go is gray. The reason is written right under the buttons.", do: [{ show: "specs" }, { person: "Cara, a decider", on: "decider" }, { ring: "css:.pick-go", on: "gray", pad: 5 }, { ring: "css:.the-why", on: "under", pad: 8 }] },
        { text: "This one waits for the specs. Technical checks the products, then the evaluation gets approved.", do: [{ ring: "css:.the-specs", on: "waits", pad: 2 }] },
        { text: "It may also wait for Sales, if an item has no Final Offer yet.", do: [{ show: "offers", on: "Sales" }, { ring: "css:.the-why", on: "Final", pad: 8 }] },
        { text: "Or you just need to type your reason. Without one, all three buttons stay gray.", do: [{ show: "words", on: "Or" }, { ring: "css:.the-reason", on: "type", pad: 6 }] },
        { text: "Revise and No-go don't wait for the specs. A reason is enough.", pause: 1, do: [{ show: "specs", on: "Revise" }, { ring: ["css:.pick-revise", "css:.pick-no"], on: "wait", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const reason = "The price is good, and the client is ready."
        const look = async (page, name, words) => {
          if (words) await page.getByLabel("Reason for the decision").fill(words)
          await nameTheCard(page)
          await scrollTo(page.getByTestId("corridor-decision-why"), 0.75)
          await page.waitForTimeout(300)
          await shot(page, name)
        }
        const waiting = await sheet({ specs: false })
        await look(await openSheet(open, "cara", waiting.harbor), "specs", reason)
        const noOffer = await sheet({ change: ["update costing_tender_line_prices set final_offer_unit = null where tender_line_id = (select id from costing_tender_lines where matrix_id = $1 and position = 2)"] })
        await look(await openSheet(open, "cara", noOffer.harbor), "offers")
        const ready = await sheet()
        await look(await openSheet(open, "cara", ready.harbor), "words")
      },
    },
    "help-evaluation-locked": {
      number: "14.13",
      title: "The sheet is locked. Who can unlock it?",
      level: "tricky",
      action,
      steps: [
        "A Go locks the sheet, so the numbers stay as they were decided.",
        "A decider or a Super Admin can unlock it. Ask one of them, and say what must change.",
        "The decider goes to Bid decision, types the reason, and presses Unlock the sheet, then Unlock.",
        "Unlocking clears the Go. After the change, a decider has to decide again.",
      ],
      lines: [
        { text: "You need to fix a price, but you can't type in the boxes. The bid got a Go, so the sheet is locked.", do: [{ show: "boxes" }, { person: "Ana, sales", on: "price" }, { show: "locked", on: "Go", look: "css:.the-live" }, { ring: "css:.the-lock", on: "locked", pad: 8 }] },
        { text: "Only a decider or a Super Admin can unlock it. Tell them what must change.", do: [{ show: "decider", how: "side", on: "decider" }, { person: "Cara, a decider", on: "decider" }] },
        { text: "The decider types why, and taps Unlock the sheet. Then Unlock, to confirm.", do: [{ show: "why", on: "types", look: "css:.the-reason" }, { tap: "Unlock the sheet", then: "sure", how: "up", on: "taps" }, { tap: "css:.sure", then: "open", how: "down", on: "confirm", look: "css:.the-card" }] },
        { text: "The numbers can change again. But the Go is gone, so someone must decide again.", pause: 1, do: [{ ring: "css:.the-cleared", on: "gone", pad: 8 }] },
      ],
      async record({ open, shot }) {
        const { harbor } = await sheet({ verdict: "go" })
        const ana = await openSheet(open, "ana", harbor)
        await step(ana, "Offers").click()
        await ana.waitForTimeout(400)
        await scrollTo(ana.getByTestId("corridor-line").first(), 0.2)
        await shot(ana, "boxes")
        await nameTheCard(ana)
        await toCard(ana, 0.25)
        await shot(ana, "locked")
        const cara = await openSheet(open, "cara", harbor)
        await nameTheCard(cara)
        await toCard(cara, 0.2)
        await shot(cara, "decider")
        await cara.getByLabel("Reason for unlocking").fill("The client asked for a lower price.")
        await nameTheCard(cara)
        await shot(cara, "why")
        await cara.getByRole("button", { name: "Unlock the sheet" }).click()
        await cara.getByText("Unlock this bid?").waitFor()
        await cara.waitForTimeout(600)
        const sure = cara.getByRole("button", { name: "Unlock", exact: true }).last()
        await mark(sure, "sure")
        await shot(cara, "sure")
        await sure.click()
        await cara.getByTestId("corridor-decision-cleared").waitFor()
        await cara.waitForTimeout(1500)
        await nameTheCard(cara)
        await scrollTo(cara.getByTestId("corridor-decision-cleared"), 0.5)
        await cara.waitForTimeout(300)
        await shot(cara, "open")
      },
    },
    "help-evaluation-cleared": {
      number: "14.14",
      title: "Why did the bid decision disappear?",
      level: "tricky",
      action,
      steps: [
        "A decision is for the numbers it was made on.",
        "When a line's Final Offer, its quantity or a Final Acquire changes after a Revise or No-go, the decision is cleared.",
        "Bid decision then says No decision yet, and names what changed.",
        "A decider looks at the new numbers and decides again.",
        "A Go can't be cleared like this: the sheet is locked until a decider unlocks it.",
      ],
      lines: [
        { text: "This bid was sent back with a Revise. Now it says No decision yet. What happened?", do: [{ show: "before" }, { person: "Ana, sales", on: "bid" }, { ring: "css:.the-live", on: "Revise", pad: 8 }, { show: "after", on: "Now" }, { ring: "No decision yet", on: "yet", pad: 8 }] },
        { text: "A decision is only for the price it was made on. Sales typed a new offer, so the ERP cleared it.", do: [{ show: "typed", how: "side", on: "typed", look: "css:.offer-box" }, { ring: "css:.offer-box", on: "offer", pad: 8 }] },
        { text: "The card says what changed. It can also be a quantity, or a Final Acquire.", do: [{ show: "after", how: "side", on: "card", look: "css:.the-cleared" }, { ring: "css:.the-cleared", on: "changed", pad: 8 }] },
        { text: "Nothing is wrong. A decider just looks at the new numbers, and decides again.", pause: 1, do: [{ show: "again", how: "side", on: "decider" }, { person: "Cara, a decider", on: "decider" }, { ring: "css:.choices", on: "decides", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const { harbor } = await sheet({ verdict: "revise", reason: "Please lower the price a little." })
        const page = await openSheet(open, "ana", harbor)
        await nameTheCard(page)
        await toCard(page, 0.08)
        await shot(page, "before")
        await step(page, "Offers").click()
        await type(page, "Final Offer / unit 1", "9300")
        await box(page, "Final Offer / unit 1", "offer-box")
        await scrollTo(page.getByTestId("corridor-line").first(), 0.25)
        await page.waitForTimeout(300)
        await shot(page, "typed")
        await page.getByTestId("corridor-decision-cleared").waitFor()
        await nameTheCard(page)
        await toCard(page, 0.08)
        await shot(page, "after")
        const cara = await openSheet(open, "cara", harbor)
        await cara.getByLabel("Reason for the decision").fill("The new price is good.")
        await nameTheCard(cara)
        await scrollTo(cara.getByTestId("corridor-decision-why"), 0.75)
        await cara.waitForTimeout(300)
        await shot(cara, "again")
      },
    },
    "help-evaluation-hidden-money": {
      number: "14.11",
      title: "Why can't I see the price, or the cost?",
      level: "tricky",
      action,
      steps: [
        "What you see depends on your part in the deal. It is not an error.",
        "With no SOR, Sales sees the client's budget and our offer. Purchasing sees the budget and the costs.",
        "On an SOR, the deal's sales team and Purchasing see both. Purchasing doesn't see the bid decision.",
        "Technical and the Compliance Officer see the products, with no money.",
        "Deciders and Super Admins see everything.",
      ],
      lines: [
        { text: "Is a price or a cost missing on your screen? That's on purpose. It depends on your part in the deal.", do: [{ show: "sales" }, { person: "Ana, sales", on: "price" }] },
        { text: "When there's no SOR yet, Sales sees the client's budget and our offer, but no costs.", do: [{ ring: "css:.budget", on: "budget", pad: 8 }, { ring: "css:.our-offer", on: "offer", pad: 8 }] },
        { text: "Purchasing sees the costs and the budget, but not our offer.", do: [{ show: "buyer", how: "side", on: "Purchasing" }, { person: "Dan, purchasing", on: "Purchasing" }, { ring: "css:.item-cost", on: "costs", pad: 6 }] },
        { text: "Once it's on an SOR, the deal's sales team and Purchasing see both.", do: [{ show: "both", how: "side", on: "SOR" }, { ring: "css:.our-cost", on: "team", pad: 8 }, { ring: "css:.our-offer", on: "both", pad: 8 }] },
        { text: "Technical checks only the products, so there's no money on that screen.", pause: 1, do: [{ show: "technical", how: "side", on: "Technical" }, { person: "Leo, technical", on: "Technical" }] },
      ],
      async record({ open, shot }) {
        const { harbor } = await sheet()
        const matrix = await alone()
        const lines = async (page, where) => {
          if (where) await step(page, where).click()
          await page.waitForTimeout(500)
          await page.getByTestId("corridor-line").first().evaluate((el) => {
            for (const box of el.querySelectorAll(".min-w-0")) {
              const label = box.firstElementChild?.textContent ?? ""
              const name = /^ABC/.test(label) ? "budget" : /^Offer/.test(label) ? "our-offer" : /^(Our cost|Final Acquire)/.test(label) ? "our-cost" : null
              if (name) box.classList.add(name)
            }
          })
          await scrollTo(page.getByTestId("corridor-line").first(), 0.2)
          await page.waitForTimeout(300)
        }
        const ana = await openSheet(open, "ana", matrix)
        await lines(ana, "Offers")
        await shot(ana, "sales")
        const dan = await openSheet(open, "dan", matrix)
        await lines(dan, "Costs")
        await mark(dan.getByTestId("corridor-part").first(), "item-cost")
        await scrollTo(dan.getByTestId("corridor-line").first(), 0.09)
        await dan.waitForTimeout(300)
        await shot(dan, "buyer")
        const both = await openSheet(open, "dan", harbor)
        await lines(both, "Offers")
        await shot(both, "both")
        const leo = await openSheet(open, "leo", harbor)
        await step(leo, "Lines").click()
        await leo.waitForTimeout(500)
        await shot(leo, "technical")
        await forget()
      },
    },
    "help-evaluation-no-go": {
      number: "14.15",
      title: "It's a No-go. How do I close the deal?",
      level: "tricky",
      action,
      steps: [
        "A No-go tells the deal's sales team, but the deal itself does not move.",
        "The Deal Owner opens the evaluation, goes to Bid decision, and presses Move to Closed Lost.",
        "Check the reason. The decider's own words are already in the note.",
        "Press Mark as Lost. The deal moves to its Lost stage.",
        "If you're not the Deal Owner, the card says who is.",
      ],
      lines: [
        { text: "The decider said No-go. The deal's sales team is told, but the deal stays open until someone closes it.", do: [{ show: "nogo" }, { person: "Ana, deal owner", on: "team" }, { ring: "css:.the-live", on: "stays", pad: 8 }] },
        { text: "Only the Deal Owner can close it. Tap Move to Closed Lost.", do: [{ tap: "Move to Closed Lost", then: "why", how: "up", on: "Tap" }] },
        { text: "Pick the reason. The decider's words are already in the note, and you can change them.", do: [{ ring: "css:.reasons", on: "reason", pad: 6 }, { ring: "css:.the-note", on: "note", pad: 6 }] },
        { text: "Tap Mark as Lost. The deal moves to Lost.", pause: 1.2, do: [{ tap: "css:.lose", then: "lost", how: "down", on: "Mark" }, { ring: "css:.the-stage", on: "Lost", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const { harbor } = await sheet({ verdict: "no_go", reason: "The price is too low for us." })
        const page = await openSheet(open, "ana", harbor)
        await nameTheCard(page)
        await scrollTo(page.getByTestId("corridor-decision-live"), 0.4)
        await page.waitForTimeout(300)
        await shot(page, "nogo")
        await page.getByTestId("bid-decision-move-closed-lost").click()
        const lose = page.getByRole("button", { name: "Mark as Lost" })
        await lose.waitFor()
        await page.waitForTimeout(800)
        const names = async () => {
          await mark(lose, "lose")
          await mark(page.getByRole("radiogroup"), "reasons")
          await mark(inWindow(page).locator("textarea"), "the-note")
        }
        await names()
        await shot(page, "why")
        await lose.click()
        await lose.waitFor({ state: "hidden" })
        const sor = await open("ana", `/sors?open=sor:${harbor}`, "This stage")
        await sor.waitForTimeout(1800)
        await mark(sor.getByText(/^Stage:/).last().locator(".."), "the-stage")
        await shot(sor, "lost")
      },
    },
    "help-evaluation-link": {
      number: "14.16",
      title: "How do I link an evaluation to its SOR?",
      level: "tricky",
      action,
      steps: [
        "This is for an evaluation marked No SOR, started from an S0 alone.",
        "Open it and press Link to a SOR. The person who started it, its Sales in-charge or a decider can do this.",
        "Search by SOR number, SO number or project, then press Add beside the SOR.",
        "The SOR must have no evaluation yet, and it must be on the same S0, or have no S0 number.",
        "It says SORs couldn't be searched? For now, the search works only for people with Purchasing access, so ask IT for help.",
        "Press Link to this SOR. From then on, the SOR's own team can open it. The two people named before no longer get in just by being named.",
      ],
      lines: [
        { text: "You started this evaluation from an S0 alone. Now the deal has its own SOR, so link the two.", do: [{ show: "alone" }, { person: "Dan, purchasing", on: "started" }, { ring: "css:.no-sor", on: "alone", pad: 8 }] },
        { text: "Tap Link to a SOR.", do: [{ tap: "Link to a SOR", then: "blank", how: "up", on: "Link", look: "css:.find" }] },
        { text: "Look for the SOR by its number or project, and tap Add beside it.", do: [{ show: "found", on: "project", look: "css:.find" }, { tap: "css:.add", then: "picked", on: "Add" }] },
        { text: "It must be for the same S0, and have no evaluation of its own.", do: [] },
        { text: "Tap Link to this SOR. From now on, the SOR's own team can open it.", pause: 1.2, do: [{ tap: "Link to this SOR", then: "linked", how: "down", on: "Link" }] },
      ],
      async record({ open, shot }) {
        const { resort } = await sheet()
        await remove("sales_opportunity_items where opportunity_id = $1", [resort])
        const matrix = await alone("dan")
        const page = await openSheet(open, "dan", matrix)
        await mark(page.getByTestId("standalone-bar").getByText("No SOR", { exact: true }), "no-sor")
        await shot(page, "alone")
        await page.getByTestId("standalone-link-open").click()
        const find = page.getByPlaceholder("SOR number, SO number or project")
        await find.waitFor()
        await page.waitForTimeout(700)
        await mark(find, "find")
        await shot(page, "blank")
        await find.fill("Pool")
        const hit = page.getByRole("button", { name: "Add", exact: true }).first()
        await hit.waitFor()
        await mark(hit, "add")
        await page.waitForTimeout(700)
        await shot(page, "found")
        await hit.click()
        await page.waitForTimeout(700)
        await shot(page, "picked")
        await page.getByTestId("standalone-link").click()
        await page.getByText(/Pool rescue tubes/).last().waitFor()
        await page.waitForTimeout(3000)
        await toTop(page)
        await shot(page, "linked")
        await forget()
      },
    },
  }),
}
