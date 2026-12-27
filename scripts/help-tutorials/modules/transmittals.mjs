import { buying } from "../business.mjs"
import { db, pdf, people, put, rpc, seed } from "../seed.mjs"
import { inWindow, paper, picture, scrollTo, withNotice } from "../screen.mjs"

const LIST = "/purchasing/transmittals"
const action = { label: "Open Transmittals", to: LIST }
const HARNESS = { line: 9100, name: "Full body harness", quantity: 30 }
const ANCHOR = { line: 9101, name: "Anchor point", quantity: 40 }
const FIRST = 241
export const IPAS = "TGIPAS_118"
let P

/** No slip on the page, the next one gets the same number every time, and two people on each list. */
export const clean = () =>
  db(async (c) => {
    await c.query(`begin; set local session_replication_role = replica;
      ${["transmittal_lines", "transmittal_ipas", "transmittal_sors", "transmittal_messages", "transmittal_stages", "transmittal_packing_files", "transmittal_products", "transmittal_references", "transmittal_pending_notices", "transmittal_cleared_signatures", "transmittals"].map((t) => `delete from ${t};`).join(" ")}
      delete from pms_evidence where record_type = 'transmittal_stage';
      delete from approval_answers where approval_id in (select id from approvals where type_key ~ 'transmittal'); delete from approvals where type_key ~ 'transmittal';
      delete from notifications; commit`)
    await c.query("select setval('transmittal_number_seq', $1)", [FIRST - 1])
    await c.query("delete from ipas_signer_lists where list_key in ('transmittal_warehouse','transmittal_technical','transmittal_check_by')")
    for (const [list, who] of [["warehouse", "ben"], ["warehouse", "gina"], ["technical", "leo"], ["technical", "finn"], ["check_by", "cara"], ["check_by", "ivy"]])
      await c.query("insert into ipas_signer_lists (list_key, employee_id) values ($1, $2)", [`transmittal_${list}`, P[who]])
  })

const one = (sql, args) => db(async (c) => (await c.query(sql, args)).rows[0])
const STEPS = ["draft", "submitted", "rated", "checked", "released", "inspected", "odoo", "first", "closed"]
/** A slip that Dan made, moved on by the right people up to one step. */
export async function slip({ upTo = "submitted", technical = true, lines = [HARNESS, ANCHOR], na = {}, keep = false } = {}) {
  if (!keep) await clean()
  const { id: ipas } = await one("select id from ipas where number = $1", [IPAS])
  const { id: sor } = await one("select id from sales_opportunities where sales_reference = 'S90103'")
  const { id } = await rpc("dan", "transmittal_create", {
    p_fields: { origin: "purchasing", check_warehouse: true, check_technical: technical, priority: "high", entity: "T3CK GROUP" },
    p_product_ids: [],
    p_reference_ids: [],
    p_lines: lines.map((l) => ({ kind: "po_line", ipas_id: ipas, odoo_po_line_id: l.line, description: l.name, unit: "pc", quantity: l.quantity, opportunity_id: sor, over_claim_remark: l.remark ?? null })),
  })
  const reached = (step) => STEPS.indexOf(upTo) >= STEPS.indexOf(step)
  const rate = async (who) => {
    const rows = await db(async (c) => (await c.query("select id, description from transmittal_lines where transmittal_id = $1", [id])).rows)
    await rpc(who, "transmittal_rate", { p_transmittal_id: id, p_line_ratings: rows.map((r) => ({ line_id: r.id, rating: na[r.description] ? "na" : "gc", remark: na[r.description] ?? "", in_charge_id: P[who] })) })
  }
  const sign = async (who, stage, other) => {
    await rpc(who, "transmittal_complete_stage", { p_transmittal_id: id, p_stage: stage, p_other_signer_id: P[other], p_other_signer_name: null, p_remarks: null, p_no_pictures_reason: "Boxes still sealed", p_sign_as_second: false })
    const row = await one("select id from transmittal_stages where transmittal_id = $1 and stage = $2", [id, stage])
    await rpc(other, "transmittal_confirm_signature", { p_stage_id: row.id, p_confirm: true })
  }
  if (reached("submitted")) await rpc("dan", "transmittal_submit", { p_transmittal_id: id })
  if (reached("rated")) await rate("ben")
  if (reached("checked")) await sign("ben", "warehouse_checking", "gina")
  if (technical && reached("released")) await sign("ben", "warehouse_releasing", "leo")
  if (technical && reached("inspected")) {
    await rate("leo")
    await sign("leo", "technical_inspection", "finn")
  }
  if (reached("odoo")) await rpc("ben", "transmittal_received_in_odoo", { p_transmittal_id: id, p_ref: "WH/IN/00241" })
  if (reached("first")) await rpc("cara", "transmittal_check", { p_transmittal_id: id, p_slot: 1 })
  if (reached("closed")) await rpc("ivy", "transmittal_check", { p_transmittal_id: id, p_slot: 2 })
  await db((c) => c.query("delete from notifications"))
  return id
}

/** The films are made at any hour: a time outside the working day reads as ten in the morning. No amount is shown, even a made-up one. */
export const daytime = (page) =>
  page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const next = node.nodeValue.replace(/\b(\d{1,2}):(\d\d)(:\d\d)? ?(AM|PM)/g, (all, h, m, s, half) => {
        const hour = (Number(h) % 12) + (half === "PM" ? 12 : 0)
        return hour >= 8 && hour < 18 ? all : `${h.length > 1 ? "10" : 10}:${m}${s ?? ""} AM`
      }).replace(/([€₱$]|PHP|USD)\s?\d[\d,]*(?:\.\d+)?/g, (amount) => amount.replace(/\d/g, "•"))
      if (next !== node.nodeValue) node.nodeValue = next
    }
  })

export async function start() {
  await seed()
  await buying()
  P = await db(people)
  await db(async (c) => {
    await c.query("begin; set local session_replication_role = replica")
    await c.query("update ipas set number = $1 where po_number = 'P90501'", [IPAS])
    await c.query("update ipas set number = 'TGIPAS_119' where po_number = 'P90502'")
    await c.query("commit")
  })
}
/** Letters are said one by one. */
const spoken = (text) => text.replace(/\b(GC|NA)\b\.?/g, (w) => `${w[0]}.${w[1]}.`).replace(/\bP0\b/g, "P.O.").replace(/\bTG03\b/g, "T.G. zero three")
const line = (text, moves, more = {}) => ({ text, ...(spoken(text) === text ? {} : { say: spoken(text) }), ...more, do: moves })
/** Every still is taken by daylight. */
const film = (tutorials) =>
  Object.fromEntries(
    Object.entries(tutorials).map(([id, t]) => [
      id,
      {
        action,
        ...t,
        record: ({ shot, ...ctx }) =>
          t.record({
            ...ctx,
            shot: async (page, name) => {
              await daytime(page)
              await shot(page, name)
            },
          }),
      },
    ]),
  )

/** A name of our own for something a recording points at. */
const mark = (target, name) => target.evaluate((el, c) => el.classList.add(c), name)
const bar = (page) => page.getByRole("button", { name: /^(Your|Next) move/ }).first()
/** One slip, open on a person's phone. */
const openSlip = async (open, who, id) => {
  const page = await open(who, `${LIST}/${id}`, `TG03-${FIRST}`)
  await bar(page).waitFor()
  await page.waitForTimeout(900)
  await mark(bar(page), "movebar")
  return page
}
const markLines = (page) => mark(page.locator("[role=dialog] section").filter({ hasText: /Lines · \d/ }).last(), "lines")
/** Opens the "Your move" sheet of a slip. */
const openMoves = async (page) => {
  await bar(page).click()
  await page.getByText("Your move", { exact: true }).last().waitFor()
  await page.waitForTimeout(900)
}
/** Brings one step of the sheet up. */
const step = async (page, name, place = 0.12) => {
  const row = inWindow(page).getByRole("button", { name }).last()
  await scrollTo(row, place)
  await page.waitForTimeout(250)
  return row
}
const newSlip = async (open, who = "dan") => {
  const page = await open(who, LIST, "Raise Transmittal")
  await page.getByRole("button", { name: "Raise Transmittal" }).click()
  await page.getByPlaceholder("Fill from an IPAS number").waitFor()
  await page.waitForTimeout(1200)
  return page
}
const fill = async (page) => {
  await page.getByPlaceholder("Fill from an IPAS number").fill(IPAS)
  await page.getByRole("button", { name: "Fill lines" }).click()
  await page.getByText(/^On the slip · /).waitFor()
  await page.waitForTimeout(700)
  await page.evaluate(() => document.activeElement?.blur())
}
const pick = async (page, pill, choice) => {
  await page.getByRole("button", { name: pill }).last().click()
  await page.waitForTimeout(500)
  await page.getByText(choice, { exact: true }).last().click()
  await page.waitForTimeout(500)
}

export default {
  seed: start,
  tutorials: film({
    "help-transmittal-slip": {
      number: "22.1",
      title: "What is a Transmittal slip, and what checks does it go through?",
      level: "basic",
      steps: [
        "A Transmittal is a TG03 slip: the list of the goods that came in, line by line.",
        "Open one from the Transmittals page to see its lines, how many, and which order they're from.",
        "On a phone, press the Your move bar at the bottom to see its checks and who signed. On a computer, they're on the page.",
        "The usual checks: Warehouse checking, Warehouse releasing, Technical inspection, Received in Odoo, then two Check by signatures.",
        "A slip can also go to the Warehouse only, or to Technical only. The person who makes it picks this under Checking.",
        "After the second Check by, the slip is Closed.",
      ],
      lines: [
        line("When goods come in, they get a slip. It's called a Transmittal.", [{ show: "list", look: "css:.slip" }, { ring: "css:.slip", on: "slip", pad: 2 }]),
        line("Open it to see what came in, how many, and from which order.", [{ tap: "css:.slip", then: "slip", how: "side", on: "Open" }, { ring: "css:.lines", on: "what", pad: 4 }]),
        line("The bar at the bottom shows who must sign.", [{ tap: "css:.movebar", then: "moves", how: "up", on: "bar", look: "Warehouse checking" }]),
        line("The Warehouse checks the goods, then releases them. Technical inspects them.", [{ ring: "css:.s0", on: "Warehouse", pad: 0 }, { ring: "css:.s1", on: "releases", pad: 0 }, { ring: "css:.s2", on: "Technical", pad: 0 }]),
        line("Then someone records that they were received in Odoo.", [{ ring: "css:.s3", on: "received", pad: 0 }]),
        line("Last, two different people sign Check by, and the slip closes.", [{ ring: "css:.s4", on: "two", pad: 0 }], { pause: 1 }),
      ],
      async record({ open, shot }) {
        const id = await slip({ upTo: "checked" })
        const list = await open("dan", LIST, `TG03-${FIRST}`)
        await mark(list.locator("tbody tr").first(), "slip")
        await shot(list, "list")
        const page = await openSlip(open, "dan", id)
        await markLines(page)
        await shot(page, "slip")
        await openMoves(page)
        const rows = inWindow(page).locator("ol > li > button")
        for (let i = 0; i < 5; i++) await mark(rows.nth(i), `s${i}`)
        await shot(page, "moves")
      },
    },
    "help-raise-transmittal": {
      number: "22.2",
      title: "How do I raise a slip from an IPAS?",
      level: "basic",
      steps: [
        "Purchasing, and the people on the Warehouse and Logistics lists, can raise a slip.",
        "In the IPAS, press Raise a Transmittal under Your move. Its number is filled in for you.",
        "Or start on the Transmittals page: press Raise Transmittal and type the IPAS number.",
        "Press Fill lines. Every item of the order that's still to be delivered goes on the slip.",
        "Under On the slip, change a number if fewer came in, and press the bin to take off what didn't come.",
        "Pick the Priority, and check that Checking is right: Warehouse, TCA Technical, or both.",
        "Press Save draft to finish it later, or Submit to send it.",
      ],
      lines: [
        line("Did the goods of an order come in? Open its IPAS, and tap Raise a Transmittal.", [{ show: "ipas", look: "css:.raise" }, { tap: "css:.raise", then: "form", how: "up", on: "Raise" }]),
        line("The IPAS number is there already. Tap Fill lines.", [{ ring: "css:.ipasno", on: "number", pad: 4 }, { tap: "Fill lines", then: "filled", on: "Fill" }]),
        line("Its items are now on the slip.", [{ show: "lines", on: "items", look: "css:.onslip" }, { ring: "css:.onslip", on: "slip", pad: 4 }]),
        line("Check how many came in. You can change the number.", [{ ring: "css:.qty", on: "many", pad: 5 }, { show: "changed", on: "change" }]),
        line("Pick a priority, and who must check it.", [{ show: "pills", on: "priority", look: "css:.prio" }, { ring: "css:.prio", on: "priority", pad: 4 }, { ring: "css:.checking", on: "check", pad: 4 }]),
        line("Then tap Save draft, or Submit when it's ready.", [{ tap: "Save draft", then: "draft", how: "up", on: "Save", look: "Draft" }], { pause: 1 }),
      ],
      async record({ open, shot, url }) {
        await clean()
        const { id } = await one("select id from ipas where number = $1", [IPAS])
        const page = await open("dan", `/purchasing/ipas/${id}`, "P90501")
        await page.waitForTimeout(4000)
        await bar(page).click()
        await page.waitForTimeout(1500)
        const raise = page.getByRole("button", { name: "Raise a Transmittal", exact: true }).last()
        await scrollTo(raise, 0.95) // the recording stands a little lower than the page
        await page.waitForTimeout(300)
        await mark(raise, "raise")
        await shot(page, "ipas")
        await page.goto(`${url}${LIST}/new?ipas=${IPAS}`)
        await page.getByPlaceholder("Fill from an IPAS number").waitFor()
        await page.waitForTimeout(1500)
        await mark(page.getByPlaceholder("Fill from an IPAS number"), "ipasno")
        await shot(page, "form")
        await page.getByRole("button", { name: "Fill lines" }).click()
        await page.getByText(/^On the slip · /).waitFor()
        await page.waitForTimeout(800)
        await shot(page, "filled")
        await scrollTo(page.getByText(/^On the slip · /), 0.12)
        const items = page.locator("ul", { has: page.getByLabel("Quantity") }).last()
        await mark(items, "onslip")
        const quantity = page.getByLabel("Quantity").last()
        await mark(quantity, "qty")
        await page.waitForTimeout(300)
        await shot(page, "lines")
        await quantity.fill("25")
        await page.evaluate(() => document.activeElement?.blur())
        await page.waitForTimeout(300)
        await shot(page, "changed")
        await scrollTo(page.getByText("The slip", { exact: true }).last(), 0.15)
        await pick(page, /^Priority/, "High")
        await mark(page.getByRole("button", { name: /^Priority/ }).last(), "prio")
        await mark(page.getByRole("button", { name: /^Checking/ }).last(), "checking")
        await shot(page, "pills")
        await page.getByRole("button", { name: "Save draft" }).click()
        await page.getByText(`TG03-${FIRST}`).last().waitFor()
        await page.waitForTimeout(8500)
        await shot(page, "draft")
      },
    },
    "help-submit-transmittal": {
      number: "22.3",
      title: "How do I submit a slip, and who checks it first?",
      level: "basic",
      steps: [
        "Open your draft from the Transmittals page.",
        "Read its lines once more, then press the Your move bar and press Submit.",
        "The Warehouse checks it first. If Checking is only TCA Technical, Technical goes first.",
        "The people who check it get a notice, and the slip shows Waiting on Warehouse.",
        "Still raising the slip? Submit is at the bottom of the form, too. If it's grey, the words above it say what's missing.",
      ],
      lines: [
        line("Your slip is still a draft. Nobody checks it until you submit it.", [{ show: "draft" }, { ring: "Draft", on: "draft", pad: 6 }]),
        line("Are the lines right? Tap the bar at the bottom.", [{ ring: "css:.lines", on: "lines", pad: 4 }, { tap: "css:.movebar", then: "moves", how: "up", on: "bar", look: "css:.submit" }]),
        line("Then tap Submit.", [{ tap: "css:.submit", then: "sent", how: "down", on: "Submit" }], { pause: 1 }),
        line("Now it's waiting on the Warehouse. They check it first.", [{ ring: "Waiting on Warehouse", on: "waiting", pad: 6 }]),
        line("If you picked only Technical, it goes straight to them.", [{ look: "css:.checking", on: "only" }, { ring: "css:.checking", on: "Technical", pad: 4 }]),
        line("They get a notice, so you don't need to message them.", [{ person: "Ben, Warehouse", on: "They" }, { show: "notice", how: "side", on: "They" }, { ring: "css:.note", on: "notice", pad: 2 }], { pause: 1 }),
      ],
      async record({ open, shot }) {
        const id = await slip({ upTo: "draft" })
        const page = await openSlip(open, "dan", id)
        await markLines(page)
        await shot(page, "draft")
        await openMoves(page)
        const submit = inWindow(page).getByRole("button", { name: "Submit" }).last()
        await mark(submit, "submit")
        await shot(page, "moves")
        await submit.click()
        await page.waitForTimeout(6500)
        await page.keyboard.press("Escape")
        await page.waitForTimeout(900)
        await mark(page.getByText("Checking", { exact: true }).last().locator("xpath=.."), "checking")
        await shot(page, "sent")
        const his = await open("ben", LIST, "Raise Transmittal")
        await his.locator("header").getByRole("button", { name: /notif/i }).first().click()
        await his.waitForTimeout(1500)
        await mark(his.getByText(new RegExp(`TG03-${FIRST}`)).last(), "note")
        await shot(his, "notice")
      },
    },
  }),
}
