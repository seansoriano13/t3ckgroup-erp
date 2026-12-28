import { functions } from "../../release-reels/recorder.mjs"
import { buying, date } from "../business.mjs"
import { inWindow, scrollTo } from "../screen.mjs"
import { at, db, people, put, seed } from "../seed.mjs"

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
      for (const [s, ago] of [["ordered", days + 3], [status, days]]) await q("insert into ipas_status_steps (ipas_id, step, reached_on, set_by) values ($1, $2, $3, $4) on conflict do nothing", [id, s, date(-ago), P.dan])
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
      q("insert into purchase_request_items (request_id, source, name, unit, quantity, requested_by, status, created_at, status_changed_at) values ($1, 'other', $2, $3, $4, $5, $6, $7, $7)", [request, name, unit, quantity, P.ana, status, at(-days, 13, 25)])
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

export { CARDS, action, at, cards, chip, dashboard, finished, inWindow, mark, openFilters, openProject, row, scrollTo }

export default {
  async seed() {
    await seed()
  },
  tutorials: finished({}),
}
