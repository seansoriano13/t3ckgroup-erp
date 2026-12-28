import { functions } from "../../release-reels/recorder.mjs"
import { button, inWindow, scrollTo } from "../screen.mjs"
import { at, db, seed } from "../seed.mjs"

const action = { label: "Open OPEX Report", to: "/finance/opex" }
const S0 = "S09051"
const day = (days) => at(days).slice(0, 10)
const mark = (locator, name) => locator.evaluate((el, as) => el.classList.add(as), name)

/** One line of a made-up P0, as the ERP gets it from Odoo. */
const line = (lineId, p0, supplier, product, quantity, price, { marks = [], state = "purchase", contracts = 100 } = {}) => {
  const pesos = quantity * price
  return { lineId, p0, supplier, p0State: state, product, quantity, sharePercent: contracts, pesos, countedPesos: ["purchase", "done"].includes(state) ? (pesos * contracts) / 100 : 0, marks }
}
const ROPE = [line(1, "P09051", "Sample Rope Supply", "Safety rope 50 m", 20, 6400), line(2, "P09051", "Sample Rope Supply", "Full body harness", 12, 9500)]
const ANCHORS = (price) => line(3, "P09052", "Sample Metal Works", "Roof anchor", 16, price, { marks: price ? [] : ["zero price"] })
const HELMETS = line(4, "P09053", "Sample Safety Store", "Safety helmet", 25, 1200, { marks: ["no tag"] })
const expense = (analyticLineId, ago, description, amount, marketing) => ({
  analyticLineId, date: day(-ago), description, account: marketing ? "Marketing" : "Travel", accountCode: marketing ? "602" : "601", amount, group: marketing ? "marketing" : "operation_admin",
})
const EXPENSES = [expense(11, 20, "Van rental for the site visit", 7200), expense(12, 18, "Hotel for the install team", 11600), expense(13, 12, "Snacks for the office party", 3900), expense(14, 25, "Printed banner for the opening", 5200, true)]

/** What Odoo says of the made-up S0. A P0 that Finance added by hand is in it once it was asked for. */
const odoo = ({ price = 6900, lines, contract = 640000, down } = {}) => {
  functions["odoo-opex-report"] = (body) => {
    if (body.checkP0) return { success: true, p0: body.checkP0, exists: true }
    if (down?.()) return { success: false, message: "Odoo could not be read: Odoo is rate-limiting requests — try again in a minute." }
    const all = lines ? lines() : [...ROPE, ANCHORS(price), ...(body.handP0s?.includes("P09053") ? [HELMETS] : [])]
    return { success: true, readAt: at(0, 10, 5), vatDivisor: 1.12, s0: S0, tags: [{ id: 1, name: `${S0} Sample Harbor safety lines` }], noProjectTag: false, projectName: "Sample Harbor safety lines", odooContractPrice: contract, saleOrderFound: true, lines: all, expenses: EXPENSES }
  }
}
/** Two older reports on the list and, unless told otherwise, the one of Sample Harbor. */
const reports = ({ harbor = true, typed = [], saved = true } = {}) =>
  db(async (client) => {
    await client.query("begin")
    await client.query("set local session_replication_role = replica")
    for (const table of ["opex_report_p0s", "opex_typed_costs", "opex_line_prices", "opex_left_out_expenses", "opex_report_snapshots", "opex_reports"]) await client.query(`delete from public.${table}`)
    await client.query("update costing_settings set tax_rate = .05, retention_rate = .02, itr_rate = .05, itr_allowance = 100000, go_line_percent = 15")
    for (const [s0, project, contract, product, admin, marketing, opex, revenue, ago] of [
      ["S09031", "Sample Clinic rescue kit", 280000, 190000, 14000, 0, 209600, 31400, 9],
      ["S09044", "Sample Tower roof anchors", 910000, 430000, 52000, 8000, 508200, 263800, 3],
      ...(harbor ? [[S0, "Sample Harbor safety lines", 640000, 352400, 22700, 5200, 393100, 151328.57, 1]] : []),
    ]) {
      const id = (await client.query("insert into opex_reports (s0_number, created_at) values ($1, $2) returning id", [s0, at(-ago - 20)])).rows[0].id
      if (saved || s0 !== S0)
        await client.query(
          "insert into opex_report_snapshots (report_id, read_at, project_name, contract_price, product_cost, operation_admin, marketing, actual_opex, revenue, revenue_percent) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
          [id, at(-ago, 14, 20), project, contract, product, admin, marketing, opex, revenue, ((revenue / contract) * 100).toFixed(2)],
        )
      for (const [description, amount] of s0 === S0 ? typed : []) await client.query("insert into opex_typed_costs (report_id, cost_date, description, amount, cost_group) values ($1, $2, $3, $4, 'product')", [id, day(-8), description, amount])
    }
    await client.query("commit")
  })

/**
 * Hides the pesos of every amount while `work` runs, even made-up ones: a recording is public, so none may be in it. The
 * centavos and a zero stay. Windows and boxes sized by the screen keep the size that they have now.
 */
async function withoutAmounts(page, work) {
  await page.evaluate(() => {
    const amount = /-?₱\s?\d[\d,]*(?:\.\d+)?|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g
    const dots = (text) => text.replace(amount, (found) => (/[1-9]/.test(found) ? found.replace(/^[^.]*/, (pesos) => pesos.replace(/\d/g, "•")) : found))
    const back = []
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      const next = dots(node.nodeValue)
      if (next !== node.nodeValue) back.push([node, "nodeValue", node.nodeValue]) && (node.nodeValue = next)
    }
    for (const el of document.querySelectorAll("[title]")) if (dots(el.title) !== el.title) back.push([el, "title", el.title]) && (el.title = dots(el.title))
    for (const box of document.querySelectorAll("input[inputmode=decimal]")) if (/[1-9]/.test(box.value)) back.push([box, "value", box.value]) && (box.value = box.value.replace(/^[^.]*/, (pesos) => pesos.replace(/\d/g, "•")))
    for (const el of document.querySelectorAll("[class*='vh']")) {
      const { maxHeight } = getComputedStyle(el)
      if (/max-h-\S*vh/.test(el.className) && maxHeight.endsWith("px")) el.style.maxHeight = maxHeight
      if (/(^|[\s:])h-\S*vh/.test(el.className)) el.style.height = `${el.offsetHeight}px`
    }
    for (const menu of document.querySelectorAll(".popover-enter")) menu.style.boxShadow = "0 0 0 1px rgba(0,0,0,.14), 0 14px 34px rgba(0,0,0,.28)"
    window.amountsBack = () => back.reverse().forEach(([thing, key, words]) => (thing[key] = words))
  })
  await work()
  await page.evaluate(() => window.amountsBack())
}
/** Every tutorial with its amounts hidden, and "S0", "P0" and "OPEX" as people say them; the caption keeps them as written. */
const spoken = (text) => text.replace(/\bS0\b/g, "S zero").replace(/\bP0(s?)\b/g, "P zero$1").replace(/\bOPEX\b/g, "Opex")
const finished = (tutorials) =>
  Object.fromEntries(
    Object.entries(tutorials).map(([key, { record, lines, ...rest }]) => [
      key,
      {
        ...rest,
        lines: lines.map((said) => (spoken(said.text) === said.text ? said : { ...said, say: spoken(said.text) })),
        async record({ shot, ...tools }) {
          try {
            await record({ ...tools, shot: (page, name) => withoutAmounts(page, () => shot(page, name)) })
          } finally {
            delete functions["odoo-opex-report"]
          }
        },
      },
    ]),
  )

/** The report's window, read from Odoo, with only the parts named here open. */
const report = async (open, { parts = [], who = "ella" } = {}) => {
  const page = await open(who, `/finance/opex/${S0}`, "Needs a look")
  await page.getByText(/^Read from Odoo/).waitFor()
  await page.waitForTimeout(900)
  await only(page, parts)
  return page
}
const part = (page, name) => inWindow(page).getByRole("button", { name: new RegExp(`^${name}`) }).first()
/** Opens these parts and closes the others. */
const only = async (page, parts) => {
  for (const name of ["P0 lines", "Expenses", "Typed costs", "Summary"]) {
    const head = part(page, name)
    if (((await head.getAttribute("aria-expanded")) === "true") !== parts.includes(name)) await head.click()
  }
  await page.waitForTimeout(700)
}
const to = async (page, target, place = 0.05) => {
  await scrollTo(target, place)
  await page.waitForTimeout(400)
}
/** The report's window at its top, with names for its figures. */
const top = async (page) => {
  const strip = inWindow(page).getByRole("button", { name: /^Contract price/ }).first()
  await to(page, strip, 0.9)
  for (const [name, words] of Object.entries({ contract: /^Contract price/, spent: /^Actual OPEX/, revenue: /^Revenue/, look: /^Needs a look/ })) await mark(inWindow(page).getByRole("button", { name: words }).first(), `the-${name}`)
}
const more = async (page) => {
  await inWindow(page).getByRole("button", { name: "More", exact: true }).click()
  await page.waitForTimeout(500)
}
export default {
  async seed() {
    await seed()
    await reports()
  },
  tutorials: finished({
    "help-opex-start": {
      number: "24.1",
      title: "How do I see what a project really spent?",
      level: "basic",
      action,
      steps: [
        "Open OPEX Report. People with Finance access and Super Admins see it.",
        "Press New OPEX Report.",
        "Type the S0 number of the project and press Start OPEX Report.",
        "The ERP reads the contract price, the P0s and the expenses from Odoo.",
        "One S0 has one report. If there's one already, it opens.",
      ],
      lines: [
        { text: "What did a project really spend? An OPEX Report reads it from Odoo.", do: [{ show: "list" }] },
        { text: "Tap New OPEX Report, and type the S0 number of the project.", do: [{ tap: "New OPEX Report", then: "form", how: "up", on: "Tap" }, { show: "typed", on: "type", look: "css:.number-box" }] },
        { text: "Then tap Start OPEX Report.", do: [{ tap: "Start OPEX Report", then: "report", how: "up", on: "Start" }] },
        { text: "The ERP gets the contract price, the P0s and the expenses for you.", do: [{ ring: "css:.the-contract", on: "contract", pad: 6 }, { ring: "css:.the-spent", on: "P0s", pad: 6 }] },
        { text: "The report stays on the list, so you can open it again any time.", pause: 1, do: [{ show: "after", how: "down", on: "list", look: "S09051" }, { ring: "Sample Harbor safety lines", on: "open", up: 2, pad: 4 }] },
      ],
      async record({ open, shot }) {
        await reports({ harbor: false })
        odoo()
        const page = await open("ella", "/finance/opex", "Sample Tower")
        await shot(page, "list")
        await button(page, "New OPEX Report").click()
        const box = inWindow(page).getByLabel("S0 number")
        await box.waitFor()
        await page.waitForTimeout(700)
        await mark(box, "number-box")
        await shot(page, "form")
        await box.fill(S0)
        await shot(page, "typed")
        await button(page, "Start OPEX Report").click()
        await page.getByText(/^Read from Odoo/).waitFor()
        await page.waitForTimeout(1500)
        await only(page, [])
        await top(page)
        await shot(page, "report")
        await page.goto(page.url().replace(/\/S\d+$/, ""))
        await page.getByText("Sample Harbor safety lines").first().waitFor()
        await page.waitForTimeout(1000)
        await shot(page, "after")
      },
    },
    "help-opex-read": {
      number: "24.2",
      title: "How do I read an OPEX Report?",
      level: "basic",
      action,
      steps: [
        "Contract price is the price of the S0 in Odoo, with VAT.",
        "Actual OPEX is the P0s, the expenses, and the retention that the client keeps.",
        "Revenue is what's left of the contract price after VAT, Actual OPEX and ITR.",
        "The badge says On target when the revenue reaches the go line, and Below go line or Loss when it doesn't.",
        "Open Summary to see how each figure is worked out.",
      ],
      lines: [
        { text: "An OPEX Report has three figures to read first.", do: [{ show: "top" }] },
        { text: "Contract price is what the client pays, with VAT.", do: [{ ring: "css:.the-contract", on: "Contract", pad: 6 }] },
        { text: "Actual OPEX is what was spent: the P0s, the expenses, and what the client keeps as retention.", do: [{ ring: "css:.the-spent", on: "OPEX", pad: 6 }] },
        { text: "Revenue is what's left after that, the VAT, and the ITR.", do: [{ ring: "css:.the-revenue", on: "Revenue", pad: 6 }] },
        { text: "The badge tells you if that's enough. On target means it reached the go line.", do: [{ ring: "On target", on: "badge", pad: 6 }] },
        { text: "To see how each figure is worked out, open Summary.", pause: 1, do: [{ show: "summary", how: "up", on: "Summary" }] },
      ],
      async record({ open, shot }) {
        await reports()
        odoo()
        const page = await report(open)
        await top(page)
        await shot(page, "top")
        await only(page, ["Summary"])
        await to(page, part(page, "Summary"), 0.02)
        await shot(page, "summary")
      },
    },
    "help-opex-zero-price": {
      number: "24.3",
      title: "An item has no price in Odoo. Can I type it?",
      level: "everyday",
      action,
      steps: [
        "Open the report. Needs a look counts the items with no price.",
        "In P0 lines, press the item marked Zero price.",
        "Type the price of one piece, in pesos, and press Save price.",
        "The item now says Typed price, and the figures change with it.",
        "To take your price away, press Back to Odoo's zero.",
      ],
      lines: [
        { text: "Needs a look says that one item has no price. So the report counts it as zero.", do: [{ show: "top" }, { ring: "css:.the-look", on: "look", pad: 6 }] },
        { text: "In P0 lines, tap the item marked Zero price.", do: [{ show: "lines", how: "up", on: "lines", look: "css:.zero" }, { tap: "css:.zero", then: "form", on: "Zero", look: "css:.price-form" }] },
        { text: "Type the price of one piece, in pesos. Then tap Save price.", do: [{ show: "typed", on: "Type", look: "css:.price-form" }, { tap: "Save price", then: "saved", on: "Save", look: "css:.zero" }] },
        { text: "Now it says Typed price, and it counts.", do: [{ ring: "Typed price", on: "Typed", pad: 6 }] },
        { text: "The revenue went down with it. Only this report changed, not Odoo.", pause: 1, do: [{ show: "after", how: "down", on: "revenue" }, { ring: "css:.the-revenue", on: "down", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await reports()
        odoo({ price: 0 })
        const page = await report(open)
        await top(page)
        await shot(page, "top")
        await only(page, ["P0 lines"])
        await to(page, part(page, "P0 lines"), 0.02)
        const row = inWindow(page).getByRole("button", { name: /^Roof anchor/ })
        await mark(row, "zero")
        await shot(page, "lines")
        await row.click()
        await page.waitForTimeout(700)
        const box = inWindow(page).getByLabel("Unit price (pesos)")
        await box.evaluate((el) => el.closest("form").classList.add("price-form"))
        await shot(page, "form")
        await box.fill("6900")
        await shot(page, "typed")
        await inWindow(page).getByRole("button", { name: "Save price" }).click()
        await inWindow(page).getByText("Typed price", { exact: true }).waitFor()
        await page.waitForTimeout(900)
        await mark(inWindow(page).getByRole("button", { name: /^Roof anchor/ }), "zero")
        await shot(page, "saved")
        await only(page, [])
        await top(page)
        await shot(page, "after")
      },
    },
    "help-opex-add-cost": {
      number: "24.4",
      title: "How do I add a cost that Odoo doesn't have?",
      level: "everyday",
      action,
      steps: [
        "Open the report. Press More, then Add Typed cost.",
        "Type what it was and the amount, and pick what it counts as: Product cost, Operation & Admin or Marketing.",
        "Press Save Typed cost. It counts right away, and only in this report.",
        "To change it or delete it, open Typed costs and press Edit.",
        "For a P0 that the report didn't find, press More, then Add P0, and type its number.",
      ],
      lines: [
        { text: "Was something paid in cash, so it isn't in Odoo? Tap More, then Add Typed cost.", do: [{ show: "top" }, { tap: "More", then: "menu", on: "More" }, { tap: "css:.pick-cost", then: "form", how: "up", on: "Add" }] },
        { text: "Type what it was, and how much. Then pick what it counts as.", do: [{ show: "typed", on: "Type", look: "css:.cost-what" }, { ring: "css:.cost-group", on: "pick", pad: 6 }] },
        { text: "Save it, and it counts right away. It's marked as typed.", do: [{ tap: "Save Typed cost", then: "saved", how: "down", on: "Save", look: "css:.new-cost" }, { ring: "css:.new-cost", on: "marked", pad: 4 }] },
        { text: "Is it a P0 that's missing? Tap Add P0, and type its number.", do: [{ show: "again", how: "side", on: "P0" }, { tap: "css:.pick-p0", then: "number", how: "up", on: "Add" }] },
        { text: "The ERP asks Odoo first if that P0 exists. If it does, its items come in.", pause: 1, do: [{ tap: "Add P0", then: "added", how: "down", on: "asks", look: "css:.new-p0" }, { ring: "css:.new-p0", on: "items", pad: 4 }] },
      ],
      async record({ open, shot }) {
        await reports()
        odoo()
        const page = await report(open)
        await top(page)
        await shot(page, "top")
        await more(page)
        await mark(page.getByRole("button", { name: "Add Typed cost" }).last(), "pick-cost")
        await shot(page, "menu")
        await page.locator(".pick-cost").click()
        const what = inWindow(page).getByLabel("Description")
        await what.waitFor()
        await page.waitForTimeout(700)
        await mark(what, "cost-what")
        await shot(page, "form")
        await what.fill("Barangay permit, paid in cash")
        await inWindow(page).getByLabel("Amount (pesos)").fill("1500")
        await inWindow(page).getByLabel("Date").fill(day(-6))
        const group = inWindow(page).getByLabel("Counts as")
        await group.click()
        await page.getByRole("option", { name: "Operation & Admin" }).click()
        await page.waitForTimeout(500)
        await mark(group, "cost-group")
        await shot(page, "typed")
        await inWindow(page).getByRole("button", { name: "Save Typed cost" }).click()
        await page.waitForTimeout(1500)
        await only(page, ["Typed costs"])
        await to(page, part(page, "Typed costs"), 0.1)
        await mark(inWindow(page).locator("li", { has: page.getByText("Barangay permit, paid in cash") }).last(), "new-cost")
        await shot(page, "saved")
        await only(page, [])
        await top(page)
        await more(page)
        await mark(page.getByRole("button", { name: "Add P0" }).last(), "pick-p0")
        await shot(page, "again")
        await page.locator(".pick-p0").click()
        const number = inWindow(page).getByLabel("P0 number")
        await number.waitFor()
        await number.fill("P09053")
        await page.waitForTimeout(700)
        await shot(page, "number")
        await inWindow(page).getByRole("button", { name: "Add P0" }).click()
        await page.waitForTimeout(2000)
        await only(page, ["P0 lines"])
        const helmet = inWindow(page).locator("li", { has: page.getByText("Safety helmet") }).last()
        await helmet.waitFor()
        await to(page, helmet, 0.6)
        await mark(helmet, "new-p0")
        await shot(page, "added")
      },
    },
    "help-opex-leave-out": {
      number: "24.5",
      title: "An expense isn't part of the project. How do I leave it out?",
      level: "everyday",
      action,
      steps: [
        "Open the report, then Expenses.",
        "Press Leave out beside the expense.",
        "Add a note if you like, and press Leave out again.",
        "It stays on the list, crossed out, and stops counting. Nothing changes in Odoo.",
        "Changed your mind? Press Put back.",
      ],
      lines: [
        { text: "Is there an expense here that has nothing to do with the project?", do: [{ show: "top" }, { show: "expenses", how: "up", on: "expense" }] },
        { text: "Tap Leave out beside it.", do: [{ tap: "css:.out", then: "ask", on: "Leave", look: "css:.the-ask" }] },
        { text: "You can write why. Then tap Leave out to confirm.", do: [{ show: "note", on: "why", look: "css:.the-ask" }, { tap: "css:.confirm", then: "left", on: "Leave", look: "css:.snacks" }] },
        { text: "It's crossed out now, and it doesn't count anymore. In Odoo, nothing changed.", do: [{ ring: "css:.snacks", on: "crossed", pad: 2 }] },
        { text: "Was it part of the project after all? Tap Put back.", pause: 1, do: [{ ring: "Put back", on: "Put", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await reports()
        odoo()
        const page = await report(open)
        await top(page)
        await shot(page, "top")
        await only(page, ["Expenses"])
        await to(page, part(page, "Expenses"), 0.02)
        const row = () => inWindow(page).locator("li", { has: page.getByText("Snacks for the office party") }).last()
        const out = row().getByRole("button", { name: /^Leave out/ })
        await mark(out, "out")
        await mark(row(), "snacks")
        await shot(page, "expenses")
        await out.click()
        await page.waitForTimeout(700)
        const ask = page.locator("[role=alertdialog], [role=dialog]").last()
        await mark(ask, "the-ask")
        await mark(ask.getByRole("button", { name: "Leave out" }), "confirm")
        await shot(page, "ask")
        await ask.getByLabel("Note (optional)").fill("Not ours")
        await shot(page, "note")
        await ask.getByRole("button", { name: "Leave out" }).click()
        await page.getByText("Put back").waitFor()
        await page.waitForTimeout(900)
        await mark(row(), "snacks")
        await shot(page, "left")
      },
    },
    "help-opex-missing-p0": {
      number: "24.6",
      title: "Why is a P0 missing from my OPEX Report?",
      level: "tricky",
      action,
      steps: [
        "The report finds a P0 by the Project tag of the S0, or by its Source Document when that names the S0.",
        "With neither one, the P0 doesn't show. Put the Project tag on its items in Odoo.",
        "Then press Read again on the report.",
        "Can't tag it? Press More, then Add P0, and type its number.",
        "A P0 that's still a draft shows, but it doesn't count until it's confirmed.",
      ],
      lines: [
        { text: "You know that there's one more P0 for this project, but the report doesn't show it.", do: [{ show: "before" }] },
        { text: "The report finds a P0 in two ways: by its Project tag, or by its Source Document.", do: [{ rows: [["Project tag", "The tag of the S0, on the items of the P0"], ["Source Document", "It names the S0"]], says: ["Project", "Source"], on: "two" }] },
        { text: "If the P0 has neither one, add the Project tag to it in Odoo.", do: [{ show: "before", on: "neither" }] },
        { text: "Then come back here, and tap Read again.", do: [{ tap: "Read again", then: "after", on: "Read", look: "css:.new-p0" }] },
        { text: "There it is, and it counts.", pause: 1, do: [{ ring: "css:.new-p0", on: "There", pad: 4 }] },
      ],
      async record({ open, shot }) {
        await reports()
        let tagged = false
        odoo({ lines: () => [...ROPE, ANCHORS(6900), ...(tagged ? [{ ...HELMETS, marks: [] }] : [])] })
        const page = await report(open, { parts: ["P0 lines"] })
        await to(page, part(page, "P0 lines"), 0.02)
        await shot(page, "before")
        tagged = true
        await inWindow(page).getByRole("button", { name: "Read again" }).click()
        const helmet = inWindow(page).locator("li", { has: page.getByText("Safety helmet") }).last()
        await helmet.waitFor()
        await page.waitForTimeout(900)
        await mark(helmet, "new-p0")
        await shot(page, "after")
      },
    },
    "help-opex-centavos": {
      number: "24.7",
      title: "Why is the contract price off by a few centavos?",
      level: "tricky",
      action,
      steps: [
        "The report takes the price before VAT from Odoo and adds the VAT itself. The rounding can leave a few centavos.",
        "Open Summary in the report.",
        "Type the price in the contract over the one in the Contract price box. It saves when you leave the box.",
        "It's marked as typed, and Odoo's price stays under it.",
        "To go back to Odoo's price, clear the box.",
      ],
      lines: [
        { text: "The contract says an even amount, but the report has a few centavos more.", do: [{ show: "top" }, { ring: "css:.the-contract", on: "centavos", pad: 6 }] },
        { text: "That's only rounding. The report takes the price before VAT, and adds the VAT itself.", do: [] },
        { text: "To fix it, open Summary, and type the price that's in the contract.", do: [{ show: "summary", how: "up", on: "Summary", look: "css:.price-row" }, { show: "typed", on: "type", look: "css:.price-row" }, { ring: "css:.price-row", on: "contract", pad: 4 }] },
        { text: "It's marked as typed now, and Odoo's price is still written under it.", do: [{ ring: "css:.price-row", on: "typed", pad: 4 }] },
        { text: "Want Odoo's price back? Just clear the box.", pause: 1, do: [{ ring: "css:.price-box", on: "clear", pad: 4 }] },
      ],
      async record({ open, shot }) {
        await reports()
        odoo({ contract: 640000.03 })
        const page = await report(open)
        await top(page)
        await shot(page, "top")
        await only(page, ["Summary"])
        await to(page, part(page, "Summary"), 0.02)
        const box = inWindow(page).getByLabel("Contract price", { exact: true }).first()
        await mark(box, "price-box")
        await box.evaluate((el) => el.closest("dl > div").classList.add("price-row"))
        await shot(page, "summary")
        await box.click()
        await box.fill("640000.00")
        await box.blur()
        await page.getByText(/^Odoo's S0 says/).waitFor()
        await page.waitForTimeout(900)
        await mark(box, "price-box")
        await box.evaluate((el) => el.closest("dl > div").classList.add("price-row"))
        await shot(page, "typed")
      },
    },
    "help-opex-odoo-down": {
      number: "24.8",
      title: "Odoo doesn't answer. Can I still use the report?",
      level: "tricky",
      action,
      steps: [
        "When Odoo can't be read, the report shows the figures that were saved the last time, with their date.",
        "The P0 lines and the expenses come from Odoo, so they don't show until it answers.",
        "Wait a minute, then press Try again.",
        "The list of reports always shows the last saved figures, so it works without Odoo.",
      ],
      lines: [
        { text: "A red box says that Odoo could not be read. Nothing is lost.", do: [{ show: "down" }, { ring: "css:.the-alert", on: "red", pad: 4 }] },
        { text: "The figures on top are the ones that were saved the last time, and the date is here.", do: [{ ring: "Odoo could not be read. The figures*", on: "saved", pad: 6 }] },
        { text: "The P0 lines and the expenses don't show for now, because they come from Odoo.", do: [{ show: "parts", how: "up", on: "lines" }] },
        { text: "Wait a minute, then tap Try again.", do: [{ show: "down", how: "down", on: "Wait", look: "css:.the-alert" }, { tap: "Try again", then: "back", on: "Try" }] },
        { text: "When Odoo answers, everything is fresh again.", pause: 1, do: [{ ring: "Read from Odoo*", on: "answers", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await reports()
        let down = true
        odoo({ down: () => down })
        const page = await open("ella", `/finance/opex/${S0}`, "Try again")
        await page.waitForTimeout(900)
        await only(page, [])
        await top(page)
        await mark(inWindow(page).locator("[role=alert]").first(), "the-alert")
        await shot(page, "down")
        await to(page, part(page, "P0 lines"), 0.1)
        await shot(page, "parts")
        down = false
        await to(page, inWindow(page).getByRole("button", { name: "Try again" }), 0.5)
        await inWindow(page).getByRole("button", { name: "Try again" }).click()
        await page.getByText(/^Read from Odoo/).waitFor()
        await page.waitForTimeout(1200)
        await only(page, [])
        await top(page)
        await shot(page, "back")
      },
    },
    "help-opex-delete": {
      number: "24.9",
      title: "I made an OPEX Report by mistake. How do I delete it?",
      level: "tricky",
      action,
      steps: [
        "Open the report and press More, then Delete report.",
        "Read the question, and press Delete report again.",
        "The report leaves the list with everything that you typed in it.",
        "Nothing changes in Odoo. You can start a report for the same S0 again later.",
      ],
      lines: [
        { text: "Did you start a report for the wrong S0? You can delete it.", do: [{ show: "top" }, { ring: "css:.the-name", on: "wrong", pad: 6 }] },
        { text: "Tap More, then Delete report.", do: [{ tap: "More", then: "menu", on: "More" }, { tap: "css:.pick-delete", then: "ask", on: "Delete", look: "css:.the-ask" }] },
        { text: "The prices and costs that you typed in the report go with it.", do: [{ ring: "css:.the-ask", on: "prices", pad: 2 }] },
        { text: "But nothing changes in Odoo. So tap Delete report.", do: [{ tap: "css:.confirm", then: "gone", how: "down", on: "Delete" }] },
        { text: "It's gone from the list. If you need it after all, start it again.", pause: 1, do: [{ look: "S09044", on: "list" }] },
      ],
      async record({ open, shot }) {
        await reports()
        odoo()
        const page = await report(open)
        await top(page)
        await mark(inWindow(page).getByText("Sample Harbor safety lines").first(), "the-name")
        await shot(page, "top")
        await more(page)
        const pick = page.getByRole("button", { name: "Delete report" }).last()
        await mark(pick, "pick-delete")
        await shot(page, "menu")
        await pick.click()
        await page.waitForTimeout(700)
        const ask = page.locator("[role=alertdialog], [role=dialog]").last()
        await mark(ask, "the-ask")
        await mark(ask.getByRole("button", { name: "Delete report" }), "confirm")
        await shot(page, "ask")
        await ask.getByRole("button", { name: "Delete report" }).click()
        await page.getByText("Sample Harbor safety lines").first().waitFor({ state: "detached" })
        await page.waitForTimeout(1500)
        await shot(page, "gone")
      },
    },
  }),
}
