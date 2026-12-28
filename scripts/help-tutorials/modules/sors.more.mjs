import { functions } from "../../release-reels/recorder.mjs"
import { inWindow, scrollTo, withNotice } from "../screen.mjs"
import { at, db, pdf, people, put, remove, rpc, seed } from "../seed.mjs"
import { asks, chip, fresh, goTab, mark, openSor } from "./sors.mjs"

const action = { label: "Open SORS", to: "/sors" }

/** What happened on one SOR today, as if it was in the morning: a video may be made at night. */
const inTheMorning = (id) =>
  db(async (c) => {
    await c.query("set session_replication_role = replica")
    const now = "now() - interval '1 hour'"
    await c.query(`update public.sales_opportunity_logs set created_at = $2::timestamptz, metadata = regexp_replace(metadata::text, '"uploadedAt": *"[^"]*"', format('"uploadedAt": "%s"', $3::text), 'g')::jsonb where opportunity_id = $1 and created_at > ${now}`, [id, at(0, 10, 15), at(0, 10, 15)])
    await c.query(`update public.sor_condition_status set satisfied_at = $2 where opportunity_id = $1 and satisfied_at > ${now}`, [id, at(0, 10, 20)])
    await c.query(`update public.sor_stage_visits set entered_at = $2 where opportunity_id = $1 and entered_at > ${now}`, [id, at(0, 10, 25)])
    await c.query(`update public.sor_stage_visits set left_at = $2 where opportunity_id = $1 and left_at > ${now}`, [id, at(0, 10, 25)])
  })
/** Calls someone in to the stage an SOR is on, until it leaves that stage, as an assignment does. */
const calledIn = (who, id) =>
  db(async (c) => {
    const person = (await people(c))[who]
    await c.query("set session_replication_role = replica")
    await c.query("insert into public.sor_stage_participants (opportunity_id, employee_id, source, opened_visit_id, until_rule) select $1, $2, 'assignment', id, 'stage_left' from public.sor_stage_visits where opportunity_id = $1 and left_at is null", [id, person])
  })
/** The Notes of the open SOR. */
const notes = async (page) => {
  await inWindow(page).locator("button").filter({ hasText: /^Notes/ }).first().click()
  await page.waitForTimeout(1500)
}
/** Types a note that calls someone in: the at sign with the first `letters`, the `name` from the list, then the words. `listed` runs while the names are up. */
const write = async (page, letters, name, words, listed) => {
  const box = inWindow(page).locator("textarea, [contenteditable=true]").last()
  await box.click()
  await box.pressSequentially(letters)
  await page.waitForTimeout(900)
  const person = page.getByText(name, { exact: true }).last()
  await mark(box, "mention")
  await mark(person, "pick")
  await listed?.()
  await person.click()
  await page.keyboard.type(words)
  await page.waitForTimeout(500)
  await mark(box, "mention")
}
/** The menu of stages, which opens from the coloured button. */
const stages = async (page) => {
  await page.getByRole("button", { name: /^Stage:/ }).click()
  await page.waitForTimeout(1200)
}
/** The SOR's form at its Sales Reference, as the pencil opens it. `s0` is the reference and `s0-pencil` its button. */
const reference = async (page, place = 0.45) => {
  await page.getByRole("button", { name: "Edit SOR" }).click()
  await page.waitForTimeout(1800)
  await atReference(page, place)
}
const atReference = async (page, place = 0.45) => {
  const card = page.getByTestId("s0-card")
  await scrollTo(card, place)
  await mark(card, "s0")
  const pencil = page.getByRole("button", { name: /^(Edit|Add) S0$/ })
  if (await pencil.count()) await mark(pencil, "s0-pencil")
  await page.waitForTimeout(400)
}
/** Odoo's part of an S0. `state` is what Odoo answers: found, not_found or unreachable; the ERP's own functions do the rest. */
const odoo = (state, items = []) => {
  const ask = (who, sql, values) =>
    db(async (c) => {
      try {
        return { success: true, ...(await c.query(`select ${sql} as answer`, [`${who}@demo.local`, ...values])).rows[0].answer }
      } catch (error) {
        return { success: false, refused: true, message: error.message, hint: error.hint }
      }
    })
  functions["sor-sales-reference"] = ({ action: what, opportunityId, salesReference, reason }) => {
    if (what === "preview") return { success: true, preview: null }
    if (what === "recheck") return ask("ivy", "public.recheck_sales_reference($1, $2, $3)", [opportunityId, state])
    return ask("ivy", "public.set_sales_reference($1, $2, $3, $4, $5, $6)", [opportunityId, salesReference, reason ?? null, state, JSON.stringify(items)])
  }
}
/** Moves the form sideways, as a finger does, until the small pencil after a long tag is on the phone. Gives back a way to undo it. */
const sideways = async (page) => {
  const pencil = await page.getByRole("button", { name: "Edit S0" }).boundingBox()
  const by = Math.max(0, Math.ceil(pencil.x + pencil.width + 10 - page.viewportSize().width))
  const move = (to) => page.getByTestId("s0-card").evaluate((el, left) => {
    let form = el
    while (getComputedStyle(form.parentElement).overflowX !== "auto") form = form.parentElement
    form.style.transform = left ? `translateX(-${left}px)` : ""
  }, to)
  await move(by)
  return () => move(0)
}
const odooAsBefore = () => delete functions["sor-sales-reference"]

/**
 * Hides every amount with dots while `work` runs, even a made-up one: a recording is public, so none may be in it. A
 * recording also forgets how far a strip was scrolled sideways, so its first thing is pushed out by that much instead.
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
    // A width that follows the screen would follow the screen the video plays on
    for (const el of document.querySelectorAll('[class*="vw"]')) {
      const width = `${el.getBoundingClientRect().width}px`
      back.push([el.style, "width", el.style.width])
      el.style.width = width
    }
    // The edge of an open menu comes from colours a recording does not keep
    for (const menu of document.querySelectorAll(".popover-enter")) {
      back.push([menu.style, "boxShadow", menu.style.boxShadow])
      menu.style.boxShadow = "0 0 0 1px rgba(0,0,0,.14), 0 14px 34px rgba(0,0,0,.28)"
    }
    for (const strip of document.querySelectorAll("*")) {
      const by = strip.scrollLeft
      const first = by > 0 && strip.firstElementChild
      if (!first) continue
      back.push([strip, "scrollLeft", by], [first.style, "marginLeft", first.style.marginLeft])
      const own = parseFloat(getComputedStyle(first).marginLeft) || 0
      strip.scrollLeft = 0
      first.style.marginLeft = `${own - by}px`
    }
    window.amountsBack = () => back.reverse().forEach(([thing, key, words]) => (thing[key] = words))
  })
  await work()
  await page.evaluate(() => window.amountsBack())
}
/** Every tutorial with its amounts hidden, and "S0" said with a zero; the caption keeps it as written. */
const finished = (tutorials) =>
  Object.fromEntries(
    Object.entries(tutorials).map(([key, { record, lines, ...rest }]) => [
      key,
      {
        ...rest,
        action,
        lines: lines.map((line) => (/\bS0\b/.test(line.text) ? { ...line, say: line.text.replace(/\bS0\b/g, "S zero") } : line)),
        record: ({ shot, ...tools }) => record({ ...tools, shot: (page, name) => withoutAmounts(page, () => shot(page, name)) }),
      },
    ]),
  )

export default {
  async seed() {
    await seed()
    await fresh()
  },
  tutorials: finished({
    "help-sor-move-refused": {
      number: "13.15",
      title: "Why won't my SOR move to the next stage?",
      level: "tricky",
      steps: [
        "Press the Stage button. If something is missing, the next stage is faded and pressing it does nothing.",
        "Read the line under the stages. It names everything that's still missing.",
        "Go down to Needs attention and press Go beside each one. It brings you to This stage.",
        "Finish what's listed there: a file, a tick, a person or a field. If it's someone else's part, ask them.",
        "When it says Clear to move, press the Stage button again, then the next stage.",
        "Dragging the card on the Board follows the same rule. It lists what's Still outstanding, and refuses the move until that's done.",
      ],
      lines: [
        { text: "You tap the next stage, and nothing happens. Why?", do: [{ show: "sor" }, { tap: "css:.stage-chip", then: "ribbon", on: "tap", look: "css:.missing" }] },
        { text: "Read the line under the stages. It names what's still missing.", do: [{ ring: "css:.missing", on: "line", pad: 6 }] },
        { text: "The same things are in Needs attention. Tap Go beside one.", do: [{ show: "sor", on: "same", look: "Needs attention" }, { tap: "css:.go", then: "stage", on: "Go", look: "Signed quotation" }] },
        { text: "It brings you to This stage. Finish each thing that's listed. Here, that's a file, and a box to tick.", do: [{ ring: "css:.file", on: "file", pad: 6 }, { ring: "css:.box", on: "box", pad: 6 }] },
        { text: "Now it says Clear to move.", do: [{ show: "clear", how: "up", on: "Now" }, { ring: "first:Clear to move", on: "Clear", pad: 6 }] },
        { text: "Tap the Stage button again. This time, the next stage works.", pause: 1, do: [{ tap: "css:.stage-chip", then: "open", on: "Tap", look: "Awarded" }, { tap: "Awarded", then: "moved", on: "works", look: "css:.stage-chip" }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        await asks(deals.S.bid, { conditions: [["attachment", "Signed quotation", { accepts: [] }], ["tickbox", "Prices checked with the supplier"]] })
        const page = await openSor(open, "ana", deals.clinic)
        await chip(page)
        await mark(inWindow(page).getByRole("button", { name: /^Go/ }).first(), "go")
        await shot(page, "sor")
        await stages(page)
        await mark(page.getByText(/^Can't move on yet/), "missing")
        await shot(page, "ribbon")
        const again = await openSor(open, "ana", deals.clinic)
        await inWindow(again).getByRole("button", { name: /^Go/ }).first().click()
        await again.waitForTimeout(1500)
        await again.getByText("Signed quotation").last().evaluate((el) => (el.closest("li") ?? el.parentElement.parentElement).classList.add("file"))
        await again.getByText("Prices checked with the supplier").last().evaluate((el) => (el.closest("li") ?? el.parentElement.parentElement).classList.add("box"))
        await shot(again, "stage")
        await again.locator("[role=dialog] input[type=file]").first().setInputFiles({ name: "Signed quotation.pdf", mimeType: "application/pdf", buffer: pdf("Signed quotation", "Sample Clinic") })
        await again.getByText(/Satisfied by/).first().waitFor()
        await again.getByRole("button", { name: /^Certify Prices/ }).click()
        await again.waitForTimeout(900)
        await again.getByRole("button", { name: "Certify", exact: true }).last().click()
        await again.getByText("Clear to move").first().waitFor()
        await inTheMorning(deals.clinic)
        const clear = await openSor(open, "ana", deals.clinic, "This stage")
        await chip(clear)
        await shot(clear, "clear")
        await stages(clear)
        const next = clear.locator("li").filter({ hasText: /^Awarded$/ })
        await next.evaluate((el) => (el.closest(".overflow-x-auto").scrollLeft += 170))
        await clear.waitForTimeout(500)
        await shot(clear, "open")
        await next.click()
        await clear.waitForTimeout(6500)
        await chip(clear)
        await shot(clear, "moved")
      },
    },
    "help-sor-s0-locked": {
      number: "13.16",
      title: "Why can't I change the S0 anymore?",
      level: "tricky",
      steps: [
        "The S0 locks when the SOR leaves its first stage. A small lock shows beside it, and its pencil is gone.",
        "Was there no S0 yet? You can still add one later. It locks as soon as it's saved.",
        "Is the number wrong? Ask a Super Admin, and give the right number and the reason.",
        "The Super Admin presses the pencil at the top, goes down to Sales Reference, and presses the small pencil.",
        "They type the new S0 and the reason, then press Save beside it.",
        "Notes keeps the old number, the new one, the reason and the name.",
      ],
      lines: [
        { text: "You want to change the S0, but there's no pencil beside it. Only a lock.", do: [{ show: "locked", look: "css:.s0" }, { ring: "css:.s0", on: "lock", pad: 8 }] },
        { text: "It locks when the sale leaves its first stage.", do: [{ show: "top", how: "down", on: "leaves", look: "css:.stage-chip" }, { ring: "css:.stage-chip", on: "stage", pad: 6 }] },
        { text: "Is the number wrong? Ask a Super Admin. Only they can change it now.", do: [{ person: "Ivy, Super Admin", show: "ivy", on: "Super", look: "css:.s0" }, { ring: "css:.s0-pencil", on: "change", pad: 6 }] },
        { text: "They type the right S0, and the reason.", do: [{ show: "typed", on: "type", look: "css:.new-s0" }, { ring: "css:.why", on: "reason", pad: 4 }] },
        { text: "Notes keeps the old number, the new one, and the reason.", do: [{ show: "notes", how: "up", on: "Notes", look: "css:.kept" }, { ring: "css:.kept", on: "old", pad: 6 }] },
        { text: "No S0 yet? You can still add it later, but only once.", pause: 1, do: [{ person: "Ana, Deal Owner", show: "none", on: "No", look: "css:.s0" }, { ring: "css:.s0-pencil", on: "add", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        odoo("found", [["First aid cabinet", 4, 38000], ["Stretcher", 4, 27000]].map(([product_name, quantity, unit_price], i) => ({ product_name, unit: "pc", quantity, unit_price, odoo_product_id: 9001 + i, odoo_line_id: 9101 + i })))
        const page = await openSor(open, "ana", deals.clinic)
        await reference(page)
        await chip(page)
        await shot(page, "locked")
        await shot(page, "top")
        const ivy = await openSor(open, "ivy", deals.clinic)
        await reference(ivy)
        await shot(ivy, "ivy")
        await ivy.getByRole("button", { name: "Edit S0" }).click()
        await ivy.waitForTimeout(600)
        const box = ivy.getByLabel("S0", { exact: true })
        const why = ivy.getByLabel("Reason", { exact: true })
        await box.fill("S90112")
        await why.fill("Wrong number typed")
        await mark(box, "new-s0")
        await mark(why, "why")
        await atReference(ivy)
        await shot(ivy, "typed")
        await ivy.getByRole("form", { name: "Edit S0" }).getByRole("button").first().click()
        await ivy.waitForTimeout(2500)
        await inTheMorning(deals.clinic)
        const later = await openSor(open, "ivy", deals.clinic)
        await notes(later)
        await mark(later.getByText(/^Locked S0 changed/).last(), "kept")
        await shot(later, "notes")
        await put("sales_opportunities set sales_reference = null where id = $1", [deals.clinic])
        const none = await openSor(open, "ana", deals.clinic)
        await reference(none)
        await shot(none, "none")
        odooAsBefore()
      },
    },
    "help-sor-s0-taken": {
      number: "13.17",
      title: "Why does it say my S0 is already on another SOR?",
      level: "tricky",
      steps: [
        "One S0 goes on one SOR only. The message names the project and the client that already have it.",
        "Check the number in Odoo first. You may have typed it wrong.",
        "Is it the same sale, registered twice? Keep one SOR and delete the other. A deleted SOR doesn't hold its S0 anymore.",
        "Is the number wrong on the other SOR? Its team must change it there first. If it's locked, ask a Super Admin.",
        "Are they really two sales? Make another quotation in Odoo, and use its number here.",
        "A Lost or archived SOR still holds its S0.",
      ],
      lines: [
        { text: "You type the S0, tap Save, and it refuses.", do: [{ show: "typed", look: "css:.new-s0" }, { tap: "css:.save-s0", then: "refused", on: "Save", look: "css:.refusal" }] },
        { text: "Read the message. It names the project and the client that already use this S0.", do: [{ ring: "css:.refusal", on: "message", pad: 6 }] },
        { text: "One S0 goes on one SOR only. So check the number in Odoo first.", do: [{ ring: "css:.new-s0", on: "number", pad: 6 }] },
        { text: "Is the number right? Then look for the other SOR in your List.", do: [{ show: "found", how: "side", on: "look", look: "css:.search" }, { ring: "first:Sample Harbor", on: "other", pad: 8 }] },
        { text: "If it's the same sale, registered twice, keep one, and delete the other.", do: [] },
        { text: "If they're two different sales, make a new quotation in Odoo, and use its number here.", pause: 1, do: [{ show: "new", how: "side", on: "new", look: "css:.new-s0" }, { ring: "css:.new-s0", on: "number", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        odoo("found")
        const page = await openSor(open, "ana", deals.resort)
        await reference(page)
        await page.getByRole("button", { name: "Add S0" }).click()
        await page.waitForTimeout(600)
        const box = page.getByLabel("S0", { exact: true })
        const save = page.getByRole("form", { name: "Edit S0" }).getByRole("button").first()
        await box.fill("S90101")
        await mark(box, "new-s0")
        await mark(save, "save-s0")
        await atReference(page)
        await shot(page, "typed")
        await save.click()
        const refusal = page.getByRole("alert").filter({ hasText: "already on SOR" })
        await refusal.waitFor()
        await mark(refusal, "refusal")
        await page.waitForTimeout(500)
        await mark(box, "new-s0")
        await shot(page, "refused")
        await box.fill("S90120")
        await page.waitForTimeout(300)
        await mark(box, "new-s0")
        await shot(page, "new")
        const list = await open("ana", "/sors?employee=ALL", "Sample Harbor")
        const search = list.getByPlaceholder(/^Search number/).first()
        await search.fill("S90101")
        await mark(search, "search")
        await list.waitForTimeout(1200)
        await shot(list, "found")
        odooAsBefore()
      },
    },
    "help-sor-s0-tags": {
      number: "13.18",
      title: "What do Not checked and Gone from Odoo mean?",
      level: "tricky",
      steps: [
        "To see the tag, press the pencil at the top of the SOR, and go down to Sales Reference.",
        "In Odoo: Odoo has this S0.",
        "Not checked: Odoo didn't answer when it was saved. The S0 is saved. Opening the SOR later checks it again.",
        "Gone from Odoo: Odoo no longer has this number. Look in Odoo, because the quotation may have been deleted.",
        "Is it gone for good? Press the small pencil and type the right S0. On a phone, slide the page to the side if you can't see the pencil.",
        "Is there a lock beside the S0? Then ask a Super Admin.",
        "The red tag stays until the S0 is changed.",
      ],
      lines: [
        { text: "Your S0 has an orange tag. Not checked.", do: [{ show: "unchecked", look: "css:.s0" }, { ring: "Not checked", on: "checked", pad: 6 }] },
        { text: "It means Odoo didn't answer when it was saved. Your S0 is safe, so keep working.", do: [] },
        { text: "Open the SOR again later. The ERP asks Odoo by itself, and the tag turns green.", do: [{ show: "found", how: "side", on: "asks", look: "css:.s0" }, { ring: "In Odoo", on: "green", pad: 6 }] },
        { text: "Is the tag red? Gone from Odoo means Odoo no longer has this number.", do: [{ show: "gone", how: "side", on: "red", look: "css:.s0" }, { ring: "Gone from Odoo", on: "Gone", pad: 6 }] },
        { text: "Look for the quotation in Odoo. Someone may have deleted it.", do: [] },
        { text: "Then tap the small pencil, and type the right number.", pause: 1, do: [{ tap: "css:.s0-pencil", then: "typing", on: "pencil", look: "css:.new-s0" }, { ring: "css:.new-s0", on: "number", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        await put("sales_opportunities set sales_reference = 'S90105', sales_reference_odoo_state = 'not_checked', sales_reference_checked_at = null where id = $1", [deals.resort])
        const show = async (state, name) => {
          odoo(state)
          const page = await openSor(open, "ana", deals.resort)
          await reference(page)
          const back = state === "not_found" && (await sideways(page))
          await shot(page, name)
          if (back) await back()
          return page
        }
        await show("unreachable", "unchecked")
        await show("found", "found")
        const page = await show("not_found", "gone")
        await page.getByRole("button", { name: "Edit S0" }).click()
        await page.waitForTimeout(600)
        const box = page.getByLabel("S0", { exact: true })
        await box.fill("S90121")
        await mark(box, "new-s0")
        await atReference(page)
        await shot(page, "typing")
        odooAsBefore()
      },
    },
    "help-sor-removed-product": {
      number: "13.19",
      title: "Why is a removed product still on my list?",
      level: "tricky",
      steps: [
        "Removed from S0 means the product came from Odoo, but the S0 doesn't list it anymore.",
        "It happens when someone takes it off the quotation in Odoo, or when the SOR gets another S0.",
        "The ERP keeps it on the list, because someone may already have asked for it or ordered it. You can't delete it here.",
        "It isn't counted in the Product Line Total or the Expected Value anymore.",
        "Was it already asked for? Tell Purchasing. They see Removed from S0 on it too.",
        "Do you still need it? Add it again in Odoo, then open the SOR. It comes in as a new line.",
      ],
      lines: [
        { text: "This product is crossed out, but it's still on your list. Why?", do: [{ show: "products", look: "css:.gone" }, { ring: "css:.gone", on: "crossed", pad: 6 }] },
        { text: "Removed from S0 means Odoo doesn't list it anymore.", do: [{ ring: "Removed from S0", on: "Removed", pad: 6 }] },
        { text: "Someone took it off the quotation, or this SOR got another S0.", do: [] },
        { text: "It stays here, because Purchasing may already be working on it. But it isn't counted in the total.", do: [{ ring: "css:.sum", on: "total", pad: 4 }] },
        { text: "Was it already asked for? Tell Purchasing that you don't need it now.", do: [{ show: "products", on: "asked", look: "css:.gone" }] },
        { text: "Or do you still need it? Add it again in Odoo, then open this SOR. It comes in as a new line.", pause: 1, do: [{ show: "back", how: "side", on: "open", look: "css:.again" }, { ring: "css:.again", on: "new", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        const line = (n, product_name, unit, quantity, unit_price) => ({ product_name, unit, quantity, unit_price, odoo_product_id: 9200 + n, odoo_line_id: 9300 + n })
        const harness = line(1, "Full body harness", "pc", 12, 9500)
        const rope = line(2, "Rescue rope 50 m", "roll", 6, 21000)
        const bag = line(3, "Rope bag", "pc", 6, 1500)
        const inOdoo = (...items) => rpc("ana", "sor_replace_items", { p_opportunity_id: deals.harbor, p_items: items })
        await remove("sales_opportunity_items where opportunity_id = $1", [deals.harbor])
        await inOdoo(harness, rope, bag)
        await inOdoo(harness, bag)
        const show = async (name) => {
          const page = await openSor(open, "ana", deals.harbor, "Products")
          const row = (words) => words.locator("xpath=ancestor::div[contains(@class, 'grid')][1]")
          await mark(row(page.getByText("Removed from S0", { exact: true }).first()), "gone")
          await mark(page.getByText("Product Line Total").first().locator("xpath=.."), "sum")
          const ropes = page.getByText("Rescue rope 50 m", { exact: true })
          if ((await ropes.count()) > 1) for (const one of await ropes.all()) if (!(await one.evaluate((el) => el.className.includes("line-through")))) await mark(row(one), "again")
          await shot(page, name)
        }
        await show("products")
        await inOdoo(harness, bag, line(4, "Rescue rope 50 m", "roll", 6, 21000))
        await show("back")
      },
    },
    "help-sor-revert": {
      number: "13.20",
      title: "I moved an SOR by mistake. How do I undo it?",
      level: "tricky",
      steps: [
        "Press the Stage button, then Revert to last stage. The one who moved it, the Deal Owner and Super Admins can do this.",
        "If nothing was made or done on the new stage yet, the SOR goes back right away.",
        "People who got a task or a question from that move are told to disregard it.",
        "If the stage already has a task, a tick or a file, it asks. Keep progress holds the work, so you can go on with it later. Remove progress closes it, but it still shows in History.",
        "Did the move fill in the Date of Award or the Contract Date? Reverting clears it again.",
        "It goes back one step only. To go back further, press the Stage button and pick an earlier stage, if there's a path to it.",
      ],
      lines: [
        { text: "You moved this sale by mistake. You can undo that.", do: [{ show: "moved", look: "css:.stage-chip" }, { ring: "css:.stage-chip", on: "mistake", pad: 6 }] },
        { text: "Tap the Stage button, then Revert to last stage.", do: [{ tap: "css:.stage-chip", then: "ribbon", on: "Tap", look: "Revert to last stage" }, { tap: "Revert to last stage", then: "back", on: "Revert", look: "css:.stage-chip" }] },
        { text: "It's back where it was, as if you never moved it.", do: [{ ring: "css:.stage-chip", on: "back", pad: 6 }] },
        { text: "Is there already a task or some work on that stage? Then it asks you first.", do: [{ show: "ask", on: "asks", how: "up", look: "Revert out of*" }] },
        { text: "Keep progress saves the work for later. Remove progress closes it.", do: [{ ring: "css:.keep", on: "Keep", pad: 4 }, { ring: "css:.remove", on: "Remove", pad: 4 }] },
        { text: "You can go back only one step this way.", pause: 1, do: [{ show: "back", how: "down", on: "one", look: "css:.stage-chip" }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        const page = await openSor(open, "ana", deals.harbor)
        await stages(page)
        await page.locator("li").filter({ hasText: /^S0 Evaluation$/ }).click()
        await page.waitForTimeout(6500)
        await chip(page)
        await shot(page, "moved")
        await stages(page)
        await shot(page, "ribbon")
        await page.getByRole("button", { name: "Revert to last stage" }).click()
        await page.waitForTimeout(6500)
        await chip(page)
        await shot(page, "back")
        await asks(deals.S.bid, { fields: [["Bid number of the client", "text"]] })
        await db(async (c) => {
          await c.query("set session_replication_role = replica")
          await c.query(
            `insert into public.sor_stage_field_values (opportunity_id, stage_visit_id, field_id, value, updated_by, updated_at)
             select $1, v.id, f.id, '"SB-2026-14"', $2, $3 from public.sor_stage_visits v, public.flow_stage_fields f where v.opportunity_id = $1 and v.left_at is null and f.stage_id = $4`,
            [deals.clinic, (await people(c)).ana, at(-1, 14), deals.S.bid],
          )
        })
        const worked = await openSor(open, "ana", deals.clinic)
        await stages(worked)
        await worked.getByRole("button", { name: "Revert to last stage" }).click()
        await worked.getByText(/^Revert out of/).waitFor()
        await worked.waitForTimeout(900)
        await mark(worked.getByRole("radio", { name: /^Keep progress/ }), "keep")
        await mark(worked.getByRole("radio", { name: /^Remove progress/ }), "remove")
        await shot(worked, "ask")
      },
    },
    "help-sor-return": {
      number: "13.21",
      title: "Should I pick Resume previous work, or Start fresh?",
      level: "tricky",
      steps: [
        "The ERP asks this when you move an SOR to a stage it was already on before.",
        "Resume previous work: the ticks, files, answers and tasks from last time come along, and you go on from there.",
        "Start fresh: the open tasks from last time are cancelled, and the stage starts its work again. The old ticks and files stay in History.",
        "Not sure? Keep Resume previous work. It doesn't cancel anything.",
        "Press Confirm move.",
        "Going back to an earlier stage is never blocked by something missing. Going forward still is.",
      ],
      lines: [
        { text: "The client wants changes, so this sale goes back to an earlier stage.", do: [{ show: "sor" }, { tap: "css:.stage-chip", then: "ribbon", on: "back" }] },
        { text: "Pick the stage. It was there before, so the ERP asks what to do with the old work.", do: [{ tap: "S0 Evaluation", then: "ask", how: "up", on: "Pick", look: "Move back to*" }] },
        { text: "Resume previous work brings back the ticks, the files, and the tasks. You go on from there.", do: [{ ring: "css:.resume", on: "Resume", pad: 4 }] },
        { text: "Start fresh cancels the old open tasks, and the stage begins again.", do: [{ ring: "css:.fresh", on: "Start", pad: 4 }] },
        { text: "Not sure? Keep Resume, and tap Confirm move.", pause: 1, do: [{ ring: "css:.resume", on: "Keep", pad: 4 }, { tap: "Confirm move", then: "moved", on: "Confirm", look: "css:.stage-chip" }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        const page = await openSor(open, "ana", deals.clinic)
        await chip(page)
        await shot(page, "sor")
        await stages(page)
        const back = page.locator("li").filter({ hasText: /^S0 Evaluation$/ })
        await back.evaluate((el) => (el.closest(".overflow-x-auto").scrollLeft -= 130))
        await page.waitForTimeout(500)
        await shot(page, "ribbon")
        await back.click()
        await page.getByText(/^Move back to/).waitFor()
        await page.waitForTimeout(900)
        await mark(page.getByRole("radio", { name: /^Resume previous work/ }), "resume")
        await mark(page.getByRole("radio", { name: /^Start fresh/ }), "fresh")
        await shot(page, "ask")
        await page.getByRole("button", { name: "Confirm move" }).click()
        await page.waitForTimeout(6500)
        await chip(page)
        await shot(page, "moved")
      },
    },
    "help-sor-lost": {
      number: "13.22",
      title: "The client said no. How do I mark the SOR as Lost?",
      level: "tricky",
      steps: [
        "Open the SOR, press the three dots at the top, then Mark as Lost. You can do this from any stage that isn't closed yet, even when it says Blocked.",
        "Pick the reason. Add a note if it helps. For Other, the note is required.",
        "Press Mark as Lost. The SOR moves to Lost, and it stays in the reports.",
        "Did the client come back? Open the SOR, press the Stage button, then Reopen.",
        "It returns to the stage it was on before. The reason is cleared, but Notes still shows it.",
      ],
      lines: [
        { text: "The client said no. Don't delete the SOR. Mark it as Lost.", do: [{ show: "sor" }] },
        { text: "Tap the three dots, then Mark as Lost.", do: [{ tap: "css:.dots", then: "menu", on: "dots" }, { tap: "Mark as Lost", then: "form", how: "up", on: "Mark" }] },
        { text: "Pick the reason. Add a note if you like, then tap Mark as Lost.", do: [{ tap: "Price too high", then: "picked", on: "reason", look: "Price too high" }, { tap: "css:.confirm", then: "lost", on: "Mark", look: "css:.stage-chip" }] },
        { text: "It's now closed, and it still counts in the reports.", do: [{ ring: "css:.stage-chip", on: "closed", pad: 6 }] },
        { text: "The client came back? Tap the Stage button, then Reopen.", do: [{ tap: "css:.stage-chip", then: "closed", on: "Stage", look: "Reopen" }, { tap: "Reopen", then: "open", on: "Reopen", look: "css:.stage-chip" }] },
        { text: "The sale is back on the stage it was on before.", pause: 1, do: [{ ring: "css:.stage-chip", on: "stage", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        const page = await openSor(open, "ana", deals.clinic)
        const dots = page.getByRole("button", { name: "More actions" })
        await mark(dots, "dots")
        await shot(page, "sor")
        await dots.click()
        await page.waitForTimeout(600)
        await shot(page, "menu")
        await page.getByRole("menuitem", { name: /^Mark as Lost/ }).click()
        await page.waitForTimeout(900)
        await shot(page, "form")
        await page.getByRole("radio", { name: "Price too high" }).click()
        await page.getByPlaceholder("What happened?").fill("Their budget was cut.")
        await page.waitForTimeout(400)
        const confirm = page.getByRole("button", { name: "Mark as Lost", exact: true }).last()
        await mark(confirm, "confirm")
        await shot(page, "picked")
        await confirm.click()
        await page.waitForTimeout(6500)
        await chip(page)
        await shot(page, "lost")
        await stages(page)
        await shot(page, "closed")
        await page.getByRole("button", { name: "Reopen", exact: true }).click()
        await page.waitForTimeout(6500)
        await chip(page)
        await shot(page, "open")
      },
    },
    "help-sor-called-in": {
      number: "13.23",
      title: "I was called in to help on one stage. What can I see?",
      level: "tricky",
      steps: [
        "You're called in when someone gives you a task in the SOR, assigns you, or mentions you in its Notes.",
        "The top says Called in at, and the stage. You see what that stage needs, its tasks, its files and its notes. You also see the products, but no prices.",
        "You can't move the SOR to another stage or edit it.",
        "Usually your access closes when the SOR leaves that stage. The Sales Flow can also keep it open longer.",
        "After that, opening the SOR shows only the stage it's on now, and the dates of your own visits.",
        "Do you need it again? Ask the team to mention you in its Notes.",
      ],
      lines: [
        { text: "Leo was called in to help on one stage of this sale.", do: [{ person: "Leo, technical team", show: "stage" }, { ring: "Called in at*", on: "one", pad: 6 }] },
        { text: "He sees what this stage needs, its tasks, and its notes.", do: [{ ring: "css:.needs", on: "needs", pad: 6 }] },
        { text: "He sees the products too, but no prices.", do: [{ show: "products", how: "side", on: "products", look: "Quantity" }] },
        { text: "When the sale moves to its next stage, Leo's part is over, and it closes for him.", do: [{ show: "closed", how: "side", on: "closes" }] },
        { text: "Now he sees only the stage it's on, and the days he was there.", do: [{ ring: "Current Stage", on: "stage", up: 1, pad: 8 }, { ring: "Your visits", on: "days", up: 1, pad: 8 }] },
        { text: "Does he need it again? He asks the team to mention him in the Notes.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        await asks(deals.S.bid, { conditions: [["tickbox", "Site measured"]] })
        await calledIn("leo", deals.clinic)
        const page = await openSor(open, "leo", deals.clinic, "This stage")
        await page.getByText(/^What this stage owes$/i).first().evaluate((el) => el.parentElement.parentElement.classList.add("needs"))
        await shot(page, "stage")
        await goTab(page, "Products")
        await shot(page, "products")
        await asks(deals.S.bid)
        const ana = await openSor(open, "ana", deals.clinic)
        await stages(ana)
        await ana.locator("li").filter({ hasText: /^Awarded$/ }).click()
        await ana.waitForTimeout(4000)
        const closed = await open("leo", `/sors?open=sor:${deals.clinic}`, "Your visits")
        await closed.waitForTimeout(1200)
        await shot(closed, "closed")
      },
    },
    "help-sor-no-access": {
      number: "13.24",
      title: "Why does it say You're not on this SOR?",
      level: "tricky",
      steps: [
        "Only the people of an SOR can open it. A link alone doesn't let you in.",
        "The page names the Deal Owner. Send them a message, and ask to be mentioned.",
        "They open the SOR, press Notes, type @ and your name, and press Send.",
        "Now open the same link again. You can see the stage it's on, without prices.",
        "It closes again when the SOR moves to another stage.",
        "Are you part of the whole sale? Ask to be put on its Deal Team instead.",
      ],
      lines: [
        { text: "Someone sent you a link to a sale, but it says, you're not on this SOR.", do: [{ person: "Leo, technical team", show: "none" }, { ring: "You're not on this SOR.", on: "not", pad: 8 }] },
        { text: "It tells you who to ask. That's the Deal Owner.", do: [{ ring: "css:.whom", on: "who", pad: 6 }] },
        { text: "Ask them to mention you in the Notes of that sale.", do: [{ person: "Ana, Deal Owner", show: "typing", how: "up", on: "mention", look: "css:.mention" }] },
        { text: "They type the at sign, your name, and a few words. Then they send it.", do: [{ tap: "css:.pick", then: "written", on: "name", look: "css:.mention" }, { show: "sent", on: "Then", look: "css:.sent" }, { ring: "css:.sent", on: "send", pad: 6 }] },
        { text: "Now open the link again. You're in, and you see the stage it's on.", do: [{ person: "Leo, technical team", show: "in", how: "side", on: "open" }, { ring: "css:.stage-chip", on: "stage", pad: 6 }] },
        { text: "It closes again when the sale moves to its next stage.", pause: 1, do: [{ ring: "css:.until", on: "closes", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        const none = await open("leo", `/sors?open=sor:${deals.clinic}`, "You're not on this SOR.")
        await mark(none.getByText(/^Ask Ana Demo/), "whom")
        await shot(none, "none")
        const page = await openSor(open, "ana", deals.clinic)
        await notes(page)
        await write(page, "@Le", "Leo Demo", "please check the measurements.", () => shot(page, "typing"))
        await shot(page, "written")
        await page.keyboard.press("Enter")
        await page.waitForTimeout(3000)
        await inTheMorning(deals.clinic)
        const sent = await openSor(open, "ana", deals.clinic)
        await notes(sent)
        await mark(inWindow(sent).getByText("please check the measurements.").last(), "sent")
        await shot(sent, "sent")
        const inside = await openSor(open, "leo", deals.clinic)
        await chip(inside)
        await inside.getByText(/because/).first().evaluate((el) => (el.closest("p, div") ?? el).classList.add("until"))
        await shot(inside, "in")
      },
    },
    "help-sor-restricted": {
      number: "13.25",
      title: "Why does it say This stage is restricted?",
      level: "tricky",
      steps: [
        "Each Sales Flow can keep a stage for certain people only. It's a setting, not an error.",
        "While the SOR is on that stage, you can still open it, but you can't move it.",
        "In Notes, a line marks that stage as restricted. Its notes are hidden from you.",
        "In History, you see only the dates of that stage and the word Restricted.",
        "Do you need to read something there? Ask someone who can see the stage to mention you in Notes.",
        "Does it need to move? Ask someone on the team who can see the stage, or a Super Admin.",
      ],
      lines: [
        { text: "Your sale reached a stage that's restricted. So you can't move it from here.", do: [{ show: "sor", look: "css:.why" }, { ring: "css:.why", on: "restricted", pad: 6 }] },
        { text: "In Notes, that stage has only a line. The notes themselves are hidden from you.", do: [{ show: "notes", how: "up", on: "Notes" }, { ring: "css:.hidden-notes", on: "line", pad: 6 }] },
        { text: "It's not an error. Each Sales Flow can keep a stage for certain people only.", do: [{ rows: [["Restricted stage", "Only some people see inside"], ["You", "Still see the rest of the sale"]], on: "keep", says: ["keep", "people"] }] },
        { text: "Do you need something from that stage? Ask someone who can see it, to mention you in the Notes.", do: [{ person: "Hugo, Sales Director", show: "hugo", on: "Do" }, { ring: "css:.asked", on: "mention", pad: 6 }] },
        { text: "Now you can read that stage. But someone else still has to move the sale.", pause: 1, do: [{ person: "Ana, Deal Owner", show: "read", how: "side", on: "read" }, { ring: "css:.asked", on: "stage", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        await db((c) => c.query("insert into public.flow_stage_access (stage_id, shut_out_roles) values ($1, $2)", [deals.S.bid, ["deal_owner", "registrar"]]))
        try {
          await remove("sales_opportunity_logs where opportunity_id = $1", [deals.clinic])
          const page = await openSor(open, "ana", deals.clinic)
          await mark(page.getByText(/^This stage is restricted, so/).first(), "why")
          await shot(page, "sor")
          await notes(page)
          await inWindow(page).getByText(/^Notes from/).last().evaluate((el) => el.closest("li").classList.add("hidden-notes"))
          await shot(page, "notes")
          const words = "@Ana Demo we answer the client on Friday."
          const hugo = await openSor(open, "hugo", deals.clinic)
          await notes(hugo)
          await write(hugo, "@An", "Ana Demo", "we answer the client on Friday.")
          await hugo.keyboard.press("Enter")
          await hugo.waitForTimeout(3000)
          await inTheMorning(deals.clinic)
          for (const [who, name] of [["hugo", "hugo"], ["ana", "read"]]) {
            const again = await openSor(open, who, deals.clinic)
            await notes(again)
            await inWindow(again).getByText(words.slice(-20)).last().evaluate((el) => (el.closest("li") ?? el).classList.add("asked"))
            await shot(again, name)
          }
        } finally {
          await db((c) => c.query("delete from public.flow_stage_access where stage_id = $1", [deals.S.bid]))
        }
      },
    },
    "help-sor-new-version": {
      number: "13.26",
      title: "A newer version is available. Do I press Update or Not now?",
      level: "tricky",
      steps: [
        "A version is one set of stages and rules of the Sales Flow. An SOR keeps the version it started with until someone updates it.",
        "The Deal Team, the head of the Deal Owner's department and Super Admins can update it.",
        "Read what it says after Updating will run. Those tasks or steps start as soon as you update.",
        "Press Update. The SOR stays on its stage, and follows the new rules from there.",
        "Press Not now to keep the old version. It asks again another time.",
        "Only a Super Admin can put an SOR back on an older version.",
      ],
      lines: [
        { text: "This sale says a newer version is available. What does that mean?", do: [{ show: "sor", look: "css:.newer" }, { ring: "css:.newer", on: "newer", pad: 6 }] },
        { text: "The Sales Flow was changed. New stages, or new rules. This sale still follows the old ones.", do: [{ ring: "Client Project · v1.0", on: "old", pad: 6 }] },
        { text: "First, read what updating will do. Here, it offers a new Group Task.", do: [{ ring: "css:.runs", on: "read", pad: 6 }] },
        { text: "Is that fine? Tap Update. The sale stays on its stage, and follows the new rules.", do: [{ tap: "Update to v2.0", then: "updated", on: "Update", look: "css:.stage-chip" }, { ring: "css:.stage-chip", on: "stage", pad: 6 }] },
        { text: "Not sure yet? Tap Not now. Nothing changes, and it asks you again another time.", pause: 1, do: [{ show: "sor", on: "Not", look: "css:.newer" }, { ring: "Not now", on: "now", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        await db(async (c) => {
          const { hugo, leo } = await people(c)
          await c.query("set session_replication_role = replica")
          const config = { title: "Site visit", description: "Measure the room.", dueDateOffsetDays: "3", createdBy: hugo, confirmMode: "confirm", decider: [{ type: "role", role: "deal_owner" }], members: [{ employeeId: leo, role: "HELPER", customRole: "", checklist: null, taskDescription: "Measure the room" }], access: { until: "terminal" } }
          await c.query("insert into public.flow_stage_actions (stage_id, kind, config, sort_order) values ($1, 'create_group_task', $2, 0)", [deals.S.bid, JSON.stringify(config)])
          await c.query(
            `insert into public.flow_snapshots (flow_id, version, created_by, note, snapshot_data)
             select flow_id, 2, created_by, 'Adds the site visit', snapshot_data || jsonb_build_object('actions', (select jsonb_agg(to_jsonb(x)) from public.flow_stage_actions x)) from public.flow_snapshots where version = 1`,
          )
        })
        const page = await openSor(open, "ana", deals.clinic)
        await page.getByText(/^Updating will run/).waitFor()
        await chip(page)
        await mark(page.getByText(/^A newer version/), "newer")
        await mark(page.getByText(/^Updating will run/), "runs")
        await shot(page, "sor")
        await page.getByRole("button", { name: "Update to v2.0" }).click()
        await page.waitForTimeout(7500)
        await chip(page)
        await shot(page, "updated")
      },
    },
    "help-sor-contract-date": {
      number: "13.27",
      title: "It says my SOR has no Contract Date. What do I do?",
      level: "tricky",
      steps: [
        "The Contract Date is the date of the client's purchase order or contract. It decides which commission rates are used for the sale.",
        "Some Sales Flows fill it in at a certain stage. If yours didn't, type it in yourself.",
        "Open the SOR, press the pencil at the top, and go down to Contract Date.",
        "Pick the date on the client's paper, then press Save at the top.",
        "Check the date before you save. Once it's saved, only a Super Admin can change it. To see it again, press the pencil.",
      ],
      lines: [
        { text: "You won the sale. But a message says it has no Contract Date yet.", do: [{ show: "won" }, { ring: "Moved to Won, but*", on: "message", pad: 8 }] },
        { text: "That's the date on the client's purchase order, or on the contract.", do: [] },
        { text: "It decides which commission rates are used. So fill it in right away.", do: [{ show: "sor", on: "fill", look: "css:.edit-sor" }] },
        { text: "Tap the pencil, and go down to Contract Date.", do: [{ tap: "css:.edit-sor", then: "form", how: "up", on: "pencil", look: "Contract Date" }, { ring: "Contract Date", on: "Date", up: 1, pad: 6 }] },
        { text: "Pick the date that's on the client's paper. Then tap Save, at the top.", do: [{ show: "calendar", on: "Pick", look: "css:.react-datepicker" }, { show: "picked", on: "paper", look: "css:.save" }, { tap: "css:.save", then: "saved", how: "down", on: "Save", look: "css:.edit-sor" }] },
        { text: "Check it well first. After you save, only a Super Admin can change it.", pause: 1, do: [{ show: "picked", how: "up", on: "Check", look: "Contract Date" }, { ring: "Contract Date", on: "After", up: 1, pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        const page = await openSor(open, "ana", deals.clinic)
        await stages(page)
        await page.locator("li").filter({ hasText: /^Awarded$/ }).click()
        await page.getByText(/^Moved to Won, but/).waitFor()
        await page.waitForTimeout(900)
        await withNotice(page)
        await shot(page, "won")
        await put("sales_opportunities set date_of_award = $2 where id = $1", [deals.clinic, at(0).slice(0, 10)])
        const sor = await openSor(open, "ana", deals.clinic)
        const pencil = sor.getByRole("button", { name: "Edit SOR" })
        await mark(pencil, "edit-sor")
        await shot(sor, "sor")
        await pencil.click()
        await sor.waitForTimeout(1800)
        const date = sor.getByText(/^contract date$/i).last()
        await scrollTo(date, 0.35)
        await sor.waitForTimeout(300)
        await mark(inWindow(sor).getByRole("button", { name: "Save", exact: true }).first(), "save")
        await shot(sor, "form")
        await date.locator("xpath=ancestor::*[contains(., 'Select date')][1]").getByText("Select date").first().click()
        await sor.waitForTimeout(700)
        await shot(sor, "calendar")
        await sor.locator(".react-datepicker__day--today").last().click()
        await sor.waitForTimeout(700)
        await shot(sor, "picked")
        await inWindow(sor).getByRole("button", { name: "Save", exact: true }).first().click()
        await sor.waitForTimeout(6500)
        await mark(sor.getByRole("button", { name: "Edit SOR" }), "edit-sor")
        await shot(sor, "saved")
      },
    },
  }),
}
