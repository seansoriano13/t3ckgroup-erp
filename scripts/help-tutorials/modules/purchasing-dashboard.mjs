import { functions } from "../../release-reels/recorder.mjs"
import { buying, date } from "../business.mjs"
import { inWindow, scrollTo } from "../screen.mjs"
import { at, db, people, put, seed } from "../seed.mjs"
import { hideAmounts } from "./ipas.mjs"

const action = { label: "Open Purchasing Dashboard", to: "/purchasing/dashboard" }

/** How many days an order may sit at a step, or none: `rules({ in_production: 7 })`. */
export const rules = async (days = {}) => {
  await put("order_ageing_rules set days = null where true")
  for (const [step, n] of Object.entries(days))
    await db((c) => c.query("insert into order_ageing_rules (step, days) values ($1, $2) on conflict (step) do update set days = excluded.days", [step, n]))
}
/**
 * Five made-up projects with their buying at different steps: the Tower has something at every step and a late
 * order, the School waits for a supplier, the Clinic for a payment, the Harbor's order is On-Hold, and the
 * Resort is finished. And one Direct request for the office.
 */
export const projects = async () => {
  functions["odoo-po-ipas"] = () => ({ success: true, refreshed: true, result: { changed: false, filed: false, preparer_ids: [] } })
  const S = await buying()
  await db(async (c) => {
    const P = await people(c)
    const q = async (sql, values) => (await c.query(sql, values)).rows
    await c.query("begin")
    await c.query("set local session_replication_role = replica")
    await q("delete from transmittals")
    for (const t of ["transmittal_lines", "transmittal_ipas", "transmittal_sors", "transmittal_stages", "ipas_payment_asks"]) await q(`delete from ${t}`)
    await q("update sales_opportunities set sales_reference = 'S90105' where id = $1", [S.resort])
    /** Puts an order at a step it reached some days ago. */
    const step = async (id, status, days, more = {}) => {
      await q("delete from ipas_status_steps where ipas_id = $1", [id])
      for (const [s, ago] of [["ordered", days + 3], [status === "done" ? "delivered" : status, days]]) await q("insert into ipas_status_steps (ipas_id, step, reached_on, set_by) values ($1, $2, $3, $4) on conflict do nothing", [id, s, date(-ago), P.dan])
      await q("update ipas set status = $2, created_at = $3, updated_at = $4, odoo_fetched_at = $5 where id = $1", [id, status, at(-days - 4, 10, 15), at(-days, 14, 10), at(-1, 9, 5)])
      for (const [column, value] of Object.entries(more)) await q(`update ipas set ${column} = $2 where id = $1`, [id, value])
    }
    const copy = async (from, po, supplier, item, sor) => {
      const [{ id }] = await q(
        `insert into ipas (po_number, odoo_po_id, priority, source, purpose, odoo_copy, state, created_by, landed_cost_split, pi_qt_amount)
         select $2, odoo_po_id + $5::int, priority, source, purpose,
           jsonb_set(jsonb_set(jsonb_set(odoo_copy, '{supplier,name}', to_jsonb($3::text)), '{po,name}', to_jsonb($2::text)), '{lines,0,name}', to_jsonb($4::text)), 'open', created_by, landed_cost_split, pi_qt_amount
         from ipas where id = $1 returning id`,
        [from, po, supplier, item, Number(po.slice(-2)) * 100],
      )
      await q("insert into ipas_sors (ipas_id, opportunity_id) values ($1, $2)", [id, sor])
      return id
    }
    await step(S.a.id, "in_production", 12)
    await q("update ipas_sors set opportunity_id = $2 where ipas_id = $1", [S.b.id, S.school])
    await q("update ipas set odoo_copy = jsonb_set(odoo_copy, '{lines,0,name}', '\"Emergency light\"') where id = $1", [S.b.id])
    await step(S.b.id, "shipped", 2)
    await step(await copy(S.b.id, "P90503", "Hill Safety (sample)", "First aid cabinet", S.clinic), "for_payment", 1)
    await step(await copy(S.b.id, "P90504", "North Supply (sample)", "Rescue rope 50 m", S.harbor), "in_production", 20, { on_hold: true, on_hold_note: "The client is still choosing the color." })
    await step(await copy(S.b.id, "P90506", "Bay Trading (sample)", "Rescue tube", S.resort), "done", 9, { state: "filed", filed_at: at(-8, 15, 20), delivered_on: date(-12) })
    // The Tower's request: one item at each step
    const items = Object.fromEntries((await q("select id, name from purchase_request_items where request_id = $1", [S.pr])).map((r) => [r.name, r.id]))
    await q("update purchase_requests set created_at = $2, updated_at = $2 where id = $1", [S.pr, at(-6, 9, 40)])
    for (const [name, status, days, po] of [["Full body harness", "purchased", 12, "P90501"], ["Anchor point", "to_purchase", 3], ["Safety helmet", "still_canvassing", 4]])
      await q("update purchase_request_items set status = $2, created_at = $3, status_changed_at = $4, status_changed_by = $5, po_number = $6 where id = $1", [items[name], status, at(-14, 9, 40), at(-days, 11, 5), P.dan, po ?? null])
    const add = (request, name, quantity, unit, status, days) =>
      q("insert into purchase_request_items (request_id, source, name, unit, quantity, requested_by, status, created_at, status_changed_at) values ($1, 'new', $2, $3, $4, $5, $6, $7, $7)", [request, name, unit, quantity, P.ana, status, at(-days, 13, 25)])
    await add(S.pr, "Safety net 5 m", 6, "pc", "not_checked", 1)
    const [{ id: office }] = await q("insert into purchase_requests (buyer_id, created_by, access_until, requesters, title, created_at, updated_at) values ($1, $2, 'terminal', '[]', 'Chairs for the meeting room', $3, $3) returning id", [P.dan, P.gina, at(-1, 13, 25)])
    await add(office, "Office chair", 8, "pc", "not_checked", 1)
    await c.query("commit")
    await q("delete from notifications")
  })
  return S
}
export const ipas = (po) => db(async (c) => (await c.query("select id from ipas where po_number = $1", [po])).rows[0].id)

/** Dots in place of every amount while a screen is kept, then the page gets its own words back. */
const withoutAmounts = async (page, keep) => {
  await page.evaluate(() => {
    const amount = /([€₱$]|PHP|USD|EUR)\s?\d[\d,]*(?:\.\d+)?|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g
    const dots = (text) => text.replace(amount, (found) => found.replace(/\d/g, "•"))
    const kept = (globalThis.keptWords = [])
    const change = (node, words) => {
      if (node.nodeValue === words) return
      kept.push([node, node.nodeValue])
      node.nodeValue = words
    }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) change(walker.currentNode, dots(walker.currentNode.nodeValue))
    for (const el of document.body.querySelectorAll("*")) {
      const pieces = [...el.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE)
      if (pieces.length < 2) continue
      let hidden = dots(pieces.map((node) => node.nodeValue).join(""))
      for (const node of pieces) {
        const { length } = node.nodeValue
        change(node, hidden.slice(0, length))
        hidden = hidden.slice(length)
      }
    }
    // A sheet's height is a share of the window, and the player's window is not a phone
    for (const el of document.querySelectorAll("[class*='vh']")) {
      const { maxHeight } = getComputedStyle(el)
      if (/max-h-\S*vh/.test(el.className) && maxHeight.endsWith("px")) el.style.maxHeight = maxHeight
    }
  })
  await keep()
  await page.evaluate(() => globalThis.keptWords.reverse().forEach(([node, words]) => (node.nodeValue = words)))
}
const finished = (tutorials) =>
  Object.fromEntries(
    Object.entries(tutorials).map(([id, { record, ...rest }]) => [
      id,
      {
        ...rest,
        async record({ shot, ...tools }) {
          await projects()
          await rules({ in_production: 7 })
          try {
            await record({ ...tools, shot: (page, name) => withoutAmounts(page, () => shot(page, name)) })
          } finally {
            await rules()
          }
        },
      },
    ]),
  )

const mark = (target, name) => target.evaluate((el, c) => el.classList.add(c), name)
/** The dashboard of one person, with every project's card and its next move named: `css:.tower`, `css:.tower-move`. */
const CARDS = { tower: "Fall protection for the roof", school: "Emergency lights", clinic: "First aid room set-up", harbor: "Rescue kit for the pier", resort: "Pool rescue tubes", office: "Chairs for the meeting room" }
const cards = async (page) => {
  for (const [name, title] of Object.entries(CARDS)) {
    const row = page.locator("tbody tr", { hasText: title }).first()
    if (!(await row.count())) continue
    await mark(row, name)
    await mark(row.locator("td").first(), `${name}-name`)
    await mark(row.locator("td[data-label='Next move'] > span").first(), `${name}-move`)
  }
}
const dashboard = async (open, who = "dan") => {
  const page = await open(who, "/purchasing/dashboard", "Late orders")
  await page.waitForTimeout(1500)
  await cards(page)
  for (const [name, label] of Object.entries({ check: "Not checked", buy: "To purchase", canvass: "Still canvassing", bought: "Purchased (not received)", late: "Late orders" })) await mark(chip(page, label), `chip-${name}`)
  return page
}
const chip = (page, label) => page.locator("ul[aria-label='Stage totals'] button", { hasText: label }).first()
const row = (page, name) => page.locator("tbody tr", { hasText: CARDS[name] }).first()
/** Opens one project's window. */
const openProject = async (page, name) => {
  await row(page, name).click()
  await inWindow(page).getByText("Where it stands").waitFor()
  await page.waitForTimeout(900)
}
/** The Filters sheet, with its boxes named by the words on them. */
const openFilters = async (page) => {
  await page.getByRole("button", { name: /^Filters/ }).first().click()
  await page.waitForTimeout(800)
}

/** Picks something in one box of the Filters sheet, by the words on the box now. */
const choose = async (page, box, option) => {
  await page.locator("button", { hasText: box }).last().click()
  await page.waitForTimeout(500)
  await page.getByText(option, { exact: true }).last().click()
  await page.waitForTimeout(600)
}
const done = async (page) => {
  await page.getByRole("button", { name: "Done" }).last().click()
  await page.waitForTimeout(900)
}
/** Settings > Purchasing, at the Ageing rules. */
const settings = async (open) => {
  const page = await open("dan", "/settings?tab=purchasing", "Ageing rules")
  await page.getByLabel("Days for In Production").waitFor()
  await scrollTo(page.getByText("Ageing rules", { exact: true }), 0.12)
  await page.waitForTimeout(600)
  return page
}

export { CARDS, action, at, cards, chip, dashboard, finished, inWindow, mark, openFilters, openProject, row, scrollTo }

export default {
  async seed() {
    await seed()
  },
  tutorials: finished({
    "help-buying-start-day": {
      number: "20.1",
      title: "What should I buy or chase first today?",
      level: "basic",
      action,
      steps: [
        "Open the Purchasing Dashboard. The most urgent project is at the top.",
        "Next move is the one thing to do now for that project. Red means it's late.",
        "Late orders shows how many orders waited too long. Press it to see only those projects.",
        "Press a project to see what is next, and who has to do it.",
        "Press the order or the request in it, and do the work there.",
      ],
      lines: [
        { text: "Start your day in the Purchasing Dashboard.", do: [{ show: "top" }] },
        { text: "Late orders shows how many have waited too long.", do: [{ ring: "css:.chip-late", on: "Late", pad: 4 }] },
        { text: "Below, the most urgent project comes first. Next move is what to do now. Red means late.", do: [{ show: "list", on: "Below", look: "css:.tower" }, { ring: "css:.tower-move", on: "Next", pad: 6 }] },
        { text: "Tap the project. You see what's next, and who has to do it.", do: [{ tap: "css:.tower-name", then: "project", how: "side", on: "Tap" }, { ring: "css:.next", on: "next", pad: 5 }] },
        { text: "Then tap the order, and do the work there.", pause: 1, do: [{ show: "steps", on: "Then", look: "css:.order" }, { tap: "css:.order", then: "order", how: "up", on: "order" }] },
      ],
      async record({ open, shot }) {
        const page = await dashboard(open)
        await shot(page, "top")
        await scrollTo(row(page, "tower"), 0.3)
        await shot(page, "list")
        await openProject(page, "tower")
        await mark(inWindow(page).locator("[aria-label='What is next'] > div").first(), "next")
        await shot(page, "project")
        const order = inWindow(page).locator("button", { hasText: "North Supply" }).first()
        await mark(order, "order")
        await scrollTo(order, 0.5)
        await shot(page, "steps")
        const record = await open("dan", `/purchasing/ipas/${await ipas("P90501")}`, "P90501")
        await record.waitForTimeout(1800)
        await hideAmounts(record)
        await shot(record, "order")
      },
    },
    "help-buying-project-steps": {
      number: "20.2",
      title: "How far is the buying for a project?",
      level: "basic",
      action,
      steps: [
        "Each project has one card. The five small circles are its buying steps, from left to right.",
        "The steps are Not checked, To purchase, Still canvassing, Purchased (not received) and Filed.",
        "A number is how many items are still at that step. Under Filed, it's how many orders are finished.",
        "A check mark means nothing is left at that step. An empty circle means it isn't there yet.",
        "Press the project to read every step by name, with its requests and orders.",
      ],
      lines: [
        { text: "Every project has one card here. The small circles are its buying steps.", do: [{ show: "list" }, { ring: "css:.circles", on: "circles", pad: 6 }] },
        { text: "First the items get checked, then we buy them. Filed means an order is finished.", do: [{ rows: [["Not checked", "Nobody has looked at it yet"], ["To purchase", "It must be bought. There's no order yet"], ["Still canvassing", "We're comparing suppliers"], ["Purchased", "It's ordered, but not here yet"], ["Filed", "The order is finished"]], on: "First" }] },
        { text: "A number tells you how many items are at that step.", do: [{ show: "list", on: "number", look: "css:.circles" }, { ring: "css:.circles", on: "items", pad: 6 }] },
        { text: "A check mark means nothing is left there.", do: [{ ring: "css:.done", on: "check", pad: 4 }] },
        { text: "Tap the project to read each step by its name.", pause: 1, do: [{ tap: "css:.tower-name", then: "steps", how: "side", on: "project", look: "css:.stands" }, { ring: "css:.stands", on: "name", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const page = await dashboard(open)
        await scrollTo(row(page, "tower"), 0.25)
        await mark(row(page, "tower").locator("[role=img]").first().locator("xpath=.."), "circles")
        await mark(row(page, "school").locator("[role=img]").first(), "done")
        await shot(page, "list")
        await openProject(page, "tower")
        await mark(inWindow(page).locator("[aria-label='Where it stands'] ol"), "stands")
        await scrollTo(inWindow(page).getByText("Where it stands"), 0.08)
        await shot(page, "steps")
      },
    },
    "help-buying-find-order": {
      number: "20.3",
      title: "How do I find an order, even a finished one?",
      level: "basic",
      action,
      steps: [
        "Type the PO number, the IPAS number, the supplier, the S number or the project in the search box.",
        "You see the project the order is for. Press it, and the order is inside.",
        "Projects where every order is finished are hidden at first.",
        "To see them, press Filters, then SORs with something open, and pick Include fully filed SORs.",
      ],
      lines: [
        { text: "Type the order number in the search box. The supplier's name works too.", do: [{ show: "top" }, { show: "typed", on: "box", look: "css:.search" }, { ring: "css:.search", on: "supplier's", pad: 5 }] },
        { text: "You see the project it's for. Tap it to find the order inside.", do: [{ show: "found", on: "project", look: "css:.school" }, { tap: "css:.school-name", then: "project", how: "side", on: "Tap", look: "css:.order" }, { ring: "css:.order", on: "inside", pad: 2 }] },
        { text: "Nothing there? If every order of a project is finished, it's hidden.", do: [{ show: "none", on: "Nothing", look: "No SOR matches" }] },
        { text: "Tap Filters, and pick Include fully filed SORs.", do: [{ tap: "css:.filters", then: "filters", how: "up", on: "Filters", look: "css:.filed" }, { show: "picked", on: "Include", look: "css:.filed" }, { ring: "css:.filed", on: "fully", pad: 4 }] },
        { text: "Now you find the finished ones too.", pause: 1, do: [{ show: "finished", on: "finished", look: "css:.resort" }] },
      ],
      async record({ open, shot }) {
        const page = await dashboard(open)
        const search = page.getByPlaceholder("Search SOR, IPAS or PO")
        await mark(search.locator("xpath=.."), "search")
        await mark(page.getByRole("button", { name: /^Filters/ }).first(), "filters")
        await shot(page, "top")
        await search.fill("P90502")
        await page.waitForTimeout(700)
        await shot(page, "typed")
        await cards(page)
        await scrollTo(row(page, "school"), 0.4)
        await shot(page, "found")
        await openProject(page, "school")
        await mark(inWindow(page).locator("button", { hasText: "Bay Trading" }).first(), "order")
        await scrollTo(inWindow(page).locator("button", { hasText: "Bay Trading" }).first(), 0.6)
        await shot(page, "project")
        await page.keyboard.press("Escape")
        await page.waitForTimeout(700)
        await search.fill("P90506")
        await page.waitForTimeout(700)
        await page.evaluate(() => document.querySelectorAll("*").forEach((el) => (el.scrollTop = 0)))
        await shot(page, "none")
        await openFilters(page)
        await mark(page.locator("button", { hasText: "SORs with something open" }).last(), "filed")
        await shot(page, "filters")
        await choose(page, "SORs with something open", "Include fully filed SORs")
        await mark(page.locator("button", { hasText: "Include fully filed SORs" }).last(), "filed")
        await shot(page, "picked")
        await done(page)
        await cards(page)
        await scrollTo(row(page, "resort"), 0.4)
        await shot(page, "finished")
      },
    },
    "help-buying-filter-excel": {
      number: "20.4",
      title: "How do I filter the dashboard, or get it in Excel?",
      level: "everyday",
      action,
      steps: [
        "Press a box at the top, such as To purchase, to see only the projects at that step. Press it again to see all.",
        "Press Filters for more: the Buyer, the supplier, how old it is, and other choices.",
        "The Sort box in Filters puts the most urgent first, or the newest activity first.",
        "On a computer, you can also press SOR, Next move or Deadline at the top of the table to sort by it.",
        "Press the download button. The Excel file has the projects you see now, in the same order.",
      ],
      lines: [
        { text: "Only want to see what must be bought? Tap To purchase.", do: [{ show: "top" }, { tap: "css:.chip-buy", then: "bought", on: "Tap", look: "css:.tower" }] },
        { text: "Tap it again, and you see everything.", do: [{ show: "top2", on: "Tap", look: "css:.chip-buy" }, { tap: "css:.chip-buy", then: "top", on: "again" }] },
        { text: "There's more under Filters. Pick one buyer, or one supplier.", do: [{ tap: "css:.filters", then: "filters", how: "up", on: "Filters", look: "css:.buyer" }, { ring: "css:.buyer", on: "buyer", pad: 3 }, { ring: "css:.supplier", on: "supplier", pad: 3 }] },
        { text: "With Sort, you choose what comes first. The most urgent, or the newest.", do: [{ ring: "css:.sort", on: "Sort", pad: 3 }] },
        { text: "To get the list in Excel, tap the download button.", pause: 1, do: [{ show: "top", on: "list", how: "down", look: "css:.excel" }, { ring: "css:.excel", on: "Excel", pad: 5 }, { tap: "css:.excel", on: "download" }] },
      ],
      async record({ open, shot }) {
        const page = await dashboard(open)
        await mark(page.getByRole("button", { name: /^Filters/ }).first(), "filters")
        await mark(page.getByRole("button", { name: "Export to Excel" }).first(), "excel")
        await shot(page, "top")
        await chip(page, "To purchase").click()
        await page.waitForTimeout(700)
        await cards(page)
        await shot(page, "top2")
        await scrollTo(row(page, "tower"), 0.45)
        await shot(page, "bought")
        await page.evaluate(() => document.querySelectorAll("*").forEach((el) => (el.scrollTop = 0)))
        await chip(page, "To purchase").click()
        await page.waitForTimeout(600)
        await openFilters(page)
        for (const [name, words] of [["buyer", "Any Buyer"], ["supplier", "All suppliers"], ["sort", "Sort: Urgency"]]) await mark(page.locator("button", { hasText: words }).last(), name)
        await shot(page, "filters")
      },
    },
    "help-buying-day-limits": {
      number: "20.5",
      title: "How do I set how many days each step may take?",
      level: "everyday",
      action: { label: "Open Settings", to: "/settings?tab=purchasing" },
      steps: [
        "Open Settings, then Purchasing, and go to Ageing rules. You need Purchasing access.",
        "Next to a step, type how many days an order may stay there. For example, 7 for In Production.",
        "Leave a box empty if that step has no limit. It's then never late.",
        "Press Save ageing rules.",
        "With 7 days, the order counts as late from the 8th day. Its next move turns red on the Purchasing Dashboard.",
        "Nothing is blocked, and nobody gets a notice.",
      ],
      lines: [
        { text: "When has an order waited too long? You decide that, step by step.", do: [{ show: "rules" }] },
        { text: "In Settings, under Purchasing, find Ageing rules.", do: [{ ring: "css:.title", on: "Ageing", pad: 6 }] },
        { text: "Type the days next to a step. Here, seven days for In Production.", do: [{ show: "typed", on: "Type", look: "css:.step" }, { ring: "css:.step", on: "seven", pad: 0 }] },
        { text: "Leave a box empty, and that step is never late.", do: [{ ring: "css:.empty", on: "empty", pad: 0 }] },
        { text: "Tap Save ageing rules.", do: [{ show: "bottom", on: "Tap", look: "Save ageing rules" }, { tap: "Save ageing rules", then: "saved", on: "Save", look: "Save ageing rules" }] },
        { text: "From the eighth day, that order is late, and it turns red on the dashboard.", pause: 1, do: [{ show: "red", on: "order", look: "css:.tower" }, { ring: "css:.tower-move", on: "red", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await rules()
        const page = await settings(open)
        await mark(page.getByText("Ageing rules", { exact: true }), "title")
        await shot(page, "rules")
        await page.getByLabel("Days for In Production").fill("7")
        await mark(page.getByLabel("Days for In Production").locator("xpath=ancestor::li[1]"), "step")
        await mark(page.getByLabel("Days for Ready for Shipment").locator("xpath=ancestor::li[1]"), "empty")
        await shot(page, "typed")
        const save = page.getByRole("button", { name: "Save ageing rules" })
        await scrollTo(save, 0.6)
        await shot(page, "bottom")
        await save.click()
        await page.waitForTimeout(1500)
        await shot(page, "saved")
        const after = await dashboard(open)
        await scrollTo(row(after, "tower"), 0.35)
        await shot(after, "red")
      },
    },
    "help-buying-late-or-on-hold": {
      number: "20.6",
      title: "Why is one order late, and an older one isn't?",
      level: "tricky",
      action,
      steps: [
        "An order is late when it stays at a step longer than the days set for that step. Its next move turns red.",
        "An On-Hold order was stopped on purpose, so it's never late, however long it waits.",
        "A step with no number of days is never late either. The days are in Settings, under Purchasing, in Ageing rules.",
        "To stop an order, open its IPAS, press More and pick Put On-Hold. Clear On-Hold starts it again.",
      ],
      lines: [
        { text: "This order is red. It has been at the same step for too many days.", do: [{ show: "late" }, { ring: "css:.tower-move", on: "red", pad: 6 }] },
        { text: "This one has waited even longer, but it isn't late.", do: [{ show: "hold", on: "This", look: "css:.harbor" }, { ring: "css:.harbor-move", on: "longer", pad: 6 }] },
        { text: "It's On-Hold. Someone stopped it on purpose, so nobody has to chase it.", do: [] },
        { text: "To stop an order, open its IPAS. Tap More, and then Put On-Hold.", do: [{ show: "ipas", on: "open", how: "up" }, { tap: "css:.more", then: "menu", on: "More", look: "Put On-Hold" }, { ring: "Put On-Hold", on: "Put", pad: 6 }] },
        { text: "And if a step has no number of days in Settings, it's never late.", pause: 1, do: [{ show: "settings", on: "step", look: ["css:.step", "css:.empty"] }, { ring: "css:.empty", on: "no", pad: 0 }] },
      ],
      async record({ open, shot }) {
        const page = await dashboard(open)
        await scrollTo(row(page, "tower"), 0.35)
        await shot(page, "late")
        await scrollTo(row(page, "harbor"), 0.35)
        await shot(page, "hold")
        const order = await open("dan", `/purchasing/ipas/${await ipas("P90501")}`, "P90501")
        await order.waitForTimeout(1800)
        await hideAmounts(order)
        const more = order.getByRole("button", { name: /^More/ }).last()
        await mark(more, "more")
        await shot(order, "ipas")
        await more.click()
        await order.getByText("Put On-Hold").waitFor()
        await shot(order, "menu")
        const set = await settings(open)
        await mark(set.getByLabel("Days for In Production").locator("xpath=ancestor::li[1]"), "step")
        await mark(set.getByLabel("Days for Ready for Shipment").locator("xpath=ancestor::li[1]"), "empty")
        await shot(set, "settings")
      },
    },
    "help-buying-waiting-on": {
      number: "20.7",
      title: "Is an order waiting on us, or on someone else?",
      level: "tricky",
      action,
      steps: [
        "Read the small line under the next move.",
        "A name like Purchasing, Finance, Warehouse or General Manager means someone in our company must do something.",
        "Waiting on supplier, forwarder or port means we can only wait.",
        "To see only what we must do, press Filters, then Any next move, and pick Ours to move.",
        "A late order is in that list too, whoever we wait for, because someone must chase it.",
      ],
      lines: [
        { text: "Under the next move, a small line says who must do something.", do: [{ show: "ours" }, { ring: "css:.clinic-move", on: "small", pad: 6 }] },
        { text: "Here, it's the General Manager. That's someone in our company, so it's ours.", do: [] },
        { text: "If it says waiting on supplier, forwarder or port, we can only wait.", do: [{ show: "theirs", on: "says", look: "css:.school" }, { ring: "css:.school-move", on: "supplier", pad: 6 }] },
        { text: "To see only what we must do, tap Filters, and pick Ours to move.", do: [{ show: "top", on: "see", look: "css:.filters" }, { tap: "css:.filters", then: "filters", how: "up", on: "Filters", look: "css:.move" }, { show: "picked", on: "Ours", look: "css:.move" }, { ring: "css:.move", on: "move", pad: 3 }] },
        { text: "Late orders stay in that list, because someone must chase them.", pause: 1, do: [{ show: "list", on: "Late", how: "down", look: "css:.tower" }, { ring: "css:.tower-move", on: "someone", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const page = await dashboard(open)
        await mark(page.getByRole("button", { name: /^Filters/ }).first(), "filters")
        await shot(page, "top")
        await scrollTo(row(page, "clinic"), 0.4)
        await shot(page, "ours")
        await scrollTo(row(page, "school"), 0.4)
        await shot(page, "theirs")
        await page.evaluate(() => document.querySelectorAll("*").forEach((el) => (el.scrollTop = 0)))
        await openFilters(page)
        await mark(page.locator("button", { hasText: "Any next move" }).last(), "move")
        await shot(page, "filters")
        await choose(page, "Any next move", "Ours to move")
        await mark(page.locator("button", { hasText: "Ours to move" }).last(), "move")
        await shot(page, "picked")
        await done(page)
        await cards(page)
        await scrollTo(row(page, "tower"), 0.35)
        await shot(page, "list")
      },
    },
    "help-buying-several-steps": {
      number: "20.8",
      title: "Why does one project count at several steps?",
      level: "tricky",
      action,
      steps: [
        "A project has many items, and each item moves at its own speed.",
        "So one project can count under Not checked, To purchase, Still canvassing and Purchased at the same time.",
        "In each box at the top, the first number counts items. The number before SOR counts projects.",
        "Don't add up the SOR numbers of the boxes, because the same project can be in more than one.",
        "In the list below, the project has only one card. An order for two projects shows under both.",
      ],
      lines: [
        { text: "A project has many items, and they don't all move together.", do: [{ show: "project", look: "css:.stands" }] },
        { text: "Here, one must be bought, and one is still being compared. Another is already ordered.", do: [{ ring: "css:.s1", on: "bought", pad: 5 }, { ring: "css:.s2", on: "compared", pad: 5 }, { ring: "css:.s3", on: "ordered", pad: 5 }] },
        { text: "So the same project counts in each of these boxes.", do: [{ show: "top", on: "same", look: ["css:.chip-check", "css:.chip-bought"] }, { ring: ["css:.chip-check", "css:.chip-bought"], on: "boxes", pad: 5 }] },
        { text: "In a box, the first number counts items. The number next to SOR counts projects.", do: [{ ring: "css:.chip-bought", on: "first", pad: 4 }] },
        { text: "In the list below, the project still has only one card.", pause: 1, do: [{ show: "list", on: "list", look: "css:.tower" }, { ring: "css:.tower", on: "one", pad: 0 }] },
      ],
      async record({ open, shot }) {
        const page = await dashboard(open)
        await shot(page, "top")
        await scrollTo(row(page, "tower"), 0.35)
        await shot(page, "list")
        await openProject(page, "tower")
        const list = inWindow(page).locator("[aria-label='Where it stands'] ol")
        await mark(list, "stands")
        for (const n of [0, 1, 2, 3]) await mark(list.locator("> li").nth(n).locator("> div").last(), `s${n}`)
        await scrollTo(inWindow(page).getByText("Where it stands"), 0.08)
        await shot(page, "project")
      },
    },
  }),
}
