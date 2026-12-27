import { functions } from "../../release-reels/recorder.mjs"
import { cost, sales } from "../business.mjs"
import { inWindow, scrollTo } from "../screen.mjs"
import { db, people, remove, seed } from "../seed.mjs"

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
    for (const el of document.querySelectorAll("[title]")) if (dots(el.title) !== el.title) back.push([el, "title", el.title]) && (el.title = dots(el.title))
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
export async function sheet({ specs = true, marketing = 4000, verdict, reason = "The price is good.", stage = "cost", change = [] } = {}) {
  const deal = await sales()
  const matrix = await cost("Sample Harbor")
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
    await run("update costing_component_costs set odoo_unit = round(acquire_unit * 2, -2) where component_id in (select c.id from costing_components c join costing_tender_lines l on l.id = c.tender_line_id where l.matrix_id = $1)", matrix)
    if (specs) await run("insert into costing_signoffs (matrix_id, role, signed_by) values ($1, 'evaluation_approved', $2)", matrix, id.ivy)
    await run("update sales_opportunities set flow_stage_id = $2 where id = $1", deal.harbor, deal.stage[stage])
    if (verdict)
      await run("insert into costing_bid_decisions (matrix_id, verdict, reason, decided_by, final_offer_total, abc_total, planned_cost_total) values ($1, $2, $3, $4, 240000, 264000, 100800)", matrix, verdict, reason, id.cara)
    for (const sql of change) await run(sql, matrix)
    await client.query("commit")
  })
  return { ...deal, matrix }
}
/** The evaluation on one person's phone. */
export const openSheet = async (open, who, id) => {
  const page = await open(who, `/costing-matrix/${id}`, /^The deal$|^Technical verdict$/)
  await page.waitForTimeout(1500)
  return page
}
/** Opens one of the steps and brings it near the top. */
const step = async (page, name, place = 0.08) => {
  const button = page.locator("ol[aria-label=Steps] button").filter({ hasText: name }).first()
  await button.click()
  await page.waitForTimeout(500)
  await scrollTo(button, place)
  await page.waitForTimeout(300)
  return button
}
const card = (page) => page.getByTestId("corridor-decision")
/** The Bid decision card, on the screen. */
const toCard = async (page, place = 0.04) => {
  await scrollTo(card(page), place)
  const choices = page.locator("[aria-label=Decide]")
  if (await choices.count()) await mark(choices, "choices")
  await page.waitForTimeout(300)
}
/** Gives a thing a name of its own for the finger. */
const mark = (locator, name) => locator.evaluate((el, as) => el.classList.add(as), name)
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
  }),
}
