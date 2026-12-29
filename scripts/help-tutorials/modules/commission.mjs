import { commission } from "../business.mjs"
import { inWindow, menu, scrollTo } from "../screen.mjs"
import { at, db, notify, people, put, rpc, seed } from "../seed.mjs"

/**
 * Every rate and share in these tutorials is the invented one of `commission()` in business.mjs. `shown` stops the
 * filming when any other percent is on a screen, and covers every amount, so nothing real can be in a recording.
 */
const mine = { label: "Open my commission", to: "/sors/commission/mine" }
const releases = { label: "Open Commission", to: "/sors/commission?tab=releases" }
const LAST_SERIAL = 200

/** The invented rates and shares, and the three signed deals: SOR-202, SOR-203 and SOR-204. */
export const fresh = async () => {
  await db((c) => c.query("select setval(pg_get_serial_sequence('public.sales_opportunities', 'serial_no'), $1)", [LAST_SERIAL]))
  const deals = await commission()
  for (const [deal, signed] of [["tower", "2026-07-14"], ["school", "2026-08-11"], ["clinic", "2026-08-25"]])
    await put("sales_opportunities set contract_date = $2, date_of_award = $2 where id = $1", [deals[deal], signed])
  await db((c) => c.query("delete from public.notifications"))
  return deals
}

/** Which conditions are given by whom, with the day each was ticked. */
const TICKS = { full_collection: ["ella", "2026-09-21"], finance_validation: ["ella", "2026-09-22"], project_completion: ["cara", "2026-09-23"], hr_clearance: ["finn", "2026-09-24"] }
/** Ticks the Release Conditions of a deal, each as the person who gives it. */
export const tick = async (deal, { paid = "2026-09-18", only = Object.keys(TICKS), on } = {}) => {
  for (const condition of only) {
    const [who, day] = TICKS[condition]
    await rpc(who, "commission_tick_condition", { p_opportunity_id: deal, p_condition: condition, p_collected_on: condition === "full_collection" ? paid : null })
    await put("commission_release_conditions set ticked_at = $3 where opportunity_id = $1 and condition = $2 and undone_at is null", [deal, condition, `${on ?? day}T10:20:00+08:00`])
  }
}
const inOrder = { created_at: ["commission_releases", "commission_release_lines", "commission_release_events"] }
/** Puts what was just made on a release on a working day, a minute apart. */
export const dated = async (day) => {
  for (const [column, tables] of Object.entries(inOrder))
    for (const table of tables) await put(`${table} set ${column} = $1::timestamptz + (${column} - now()) where ${column} > now() - interval '30 minutes' and ${column} <= now() + interval '1 minute'`, [`${day}T10:40:00+08:00`])
  for (const [table, column] of [["commission_release_lines", "approved_at"], ["commission_releases", "approved_at"], ["commission_releases", "released_at"], ["commission_release_adjustments", "set_at"], ["commission_release_confirmations", "created_at"], ["commission_release_conditions", "undone_at"], ["commission_release_conditions", "ticked_at"], ["commission_change_log", "created_at"], ["approval_answers", "answered_at"]])
    await put(`${table} set ${column} = $1::timestamptz + (${column} - now()) where ${column} > now() - interval '30 minutes'`, [`${day}T10:40:00+08:00`])
}
/** The two Commission Final Approvers of `commission()`: both approve every release. */
const FINAL = ["hugo", "cara"]
/** Approves the whole release as `who`, once all its lines are approved. */
export const finalYes = async (id, who, day) => {
  const { finalApproval } = await rpc(who, "commission_release", { p_release_id: id })
  await rpc(who, "approval_answer", { p_type: "commission_release", p_record: id, p_step: "approve", p_answer: "approved", p_reason: null, p_detail: { fingerprint: finalApproval.fingerprint }, p_seen_state: "waiting" })
  await dated(day)
}
/** Approves every line that waits, as the Commission Management list does. */
export const approveLines = async (id, day = "2026-11-05") => {
  const { lines } = await rpc("ivy", "commission_release", { p_release_id: id })
  for (const line of lines.filter((l) => l.status === "in_release" && !l.approved))
    await rpc("ivy", "approval_answer", { p_type: "commission_line", p_record: line.id, p_step: "approve", p_answer: "approved", p_reason: null, p_detail: { fingerprint: line.fingerprint }, p_seen_state: "waiting" })
  await dated(day)
}
/** Makes the November 2026 release with the deals that are ready. `to`: "draft", "lines" (all approved), "approved" (by both Final Approvers) or "released". */
export const makeRelease = async (to = "draft", kind = "november", year = 2026) => {
  const id = await rpc("ivy", "commission_create_release", { p_kind: kind, p_year: year })
  await dated(kind === "may" ? `${year}-05-04` : `${year}-11-03`)
  if (to === "draft") return id
  await approveLines(id)
  if (to === "lines") return id
  await finalYes(id, FINAL[0], "2026-11-09")
  await finalYes(id, FINAL[1], "2026-11-10")
  if (to === "released") {
    await rpc("ella", "commission_mark_released", { p_release_id: id, p_reference: "SAMPLE-0112", p_released_on: "2026-11-27", p_proof_url: null })
    await dated("2026-11-27")
  }
  return id
}
/** The client of SOR-202 paid after the cut-off of November, so it goes to the release after. */
export const paidLate = async (deals) => {
  await tick(deals.clinic, { paid: "2026-12-10", on: "2027-01-12" })
  await put("commission_release_conditions set collected_on = '2027-01-08' where opportunity_id = $1 and condition = 'full_collection' and undone_at is null", [deals.clinic])
}

export const mark = (target, name) => target.evaluate((el, as) => el.classList.add(as), name)
/** The percents that `commission()` and these tutorials invent, and what they come to on a screen. */
const INVENTED = new Set(["12", "2", "10", "25", "40", "30", "50", "100", "60", "20", "12.5", "7.5", "5", "15", "0", "80", "6", "8"])
/** Keeps a screen with its amounts covered, its windows at a phone's height, and only the invented percents on it. */
export const shown = async (page, name, shot) => {
  // The Formula tab's sections that this video is not about (`keep-at` marks the one it is) stay out of the recording
  await page.evaluate(() => {
    const out = [...document.querySelectorAll("h3")]
      .filter((h) => /^(What each grade is worth|KPI table|Negligence rates|Sales target)/.test(h.textContent))
      .map((h) => h.closest("section"))
      .filter((section) => !section.classList.contains("keep-at"))
      .map((section) => [section, document.createComment("")])
    for (const [section, place] of out) section.replaceWith(place)
    window.sectionsBack = () => out.forEach(([section, place]) => place.replaceWith(section))
  })
  const strange = await page.evaluate(() => {
    const said = document.body.innerText.match(/\d+(?:\.\d+)?(?=\s?%)/g) ?? []
    for (const box of document.querySelectorAll("input[type=number]")) if (/percent|%/i.test(`${box.ariaLabel} ${box.closest("label,div")?.parentElement?.innerText}`) && box.value) said.push(box.value)
    return said.map((n) => String(Number(n)))
  })
  const wrong = strange.filter((n) => !INVENTED.has(n))
  if (wrong.length) throw new Error(`${name}: a percent that is not a sample one: ${wrong.join(", ")}`)
  await page.evaluate(() => {
    const amount = /₱\s?\d[\d,]*(?:\.\d+)?[MkK]?|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g
    const dots = (text) => text.replace(amount, (found) => found.replace(/\d/g, "•").replace(/[MkK]$/, ""))
    const back = []
    const set = (thing, key, value) => thing[key] !== value && back.push([thing, key, thing[key]]) && (thing[key] = value)
    // The dial rolls its digits on ten little reels each: the plain amount stands there instead
    for (const roll of document.querySelectorAll(".dial-roll")) {
      const plain = document.createElement("span")
      plain.textContent = dots(roll.parentElement.querySelector(".sr-only").textContent)
      set(roll.style, "display", "none")
      roll.after(plain)
      back.push([{ set gone(_) { plain.remove() } }, "gone", null])
    }
    for (const el of document.body.querySelectorAll("*")) {
      const pieces = [...el.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE)
      let hidden = dots(pieces.map((node) => node.nodeValue).join(""))
      for (const node of pieces) {
        const { length } = node.nodeValue
        set(node, "nodeValue", node === pieces.at(-1) ? hidden : hidden.slice(0, length))
        hidden = hidden.slice(length)
      }
    }
    for (const box of document.querySelectorAll("input[inputmode=decimal]")) {
      const { value } = box
      if (value && box.type === "number") set(box, "type", "text")
      if (value) set(box, "value", value.replace(/\d/g, "•"))
    }
    for (const el of document.querySelectorAll("[title]")) set(el, "title", dots(el.title))
    for (const el of document.querySelectorAll("[class*='vh']")) {
      const { maxHeight } = getComputedStyle(el)
      if (/max-h-\S*vh/.test(el.className) && maxHeight.endsWith("px")) set(el.style, "maxHeight", maxHeight)
      if (/(^|[\s:])h-\S*vh/.test(el.className)) set(el.style, "height", `${el.offsetHeight}px`)
    }
    // A recording forgets how far a strip was moved sideways, so its first thing is pushed out by that much
    for (const strip of document.querySelectorAll("*")) {
      const by = strip.scrollLeft
      const first = by > 0 && strip.firstElementChild
      if (!first) continue
      const own = parseFloat(getComputedStyle(first).marginLeft) || 0
      back.push([strip, "scrollLeft", by])
      strip.scrollLeft = 0
      set(first.style, "marginLeft", `${own - by}px`)
    }
    window.amountsBack = () => back.reverse().forEach(([thing, key, value]) => (thing[key] = value))
  })
  await shot(page, name)
  await page.evaluate(() => {
    window.amountsBack()
    window.sectionsBack()
  })
}
export const finished = (tutorials) =>
  Object.fromEntries(Object.entries(tutorials).map(([key, { record, ...rest }]) => [key, { ...rest, record: ({ shot, ...tools }) => record({ ...tools, shot: (page, name) => shown(page, name, shot) }) }]))

/** Brings something to `place` of the way down, and lets the page settle. */
export const see = async (page, target, place = 0.3) => {
  await scrollTo(target, place)
  await page.waitForTimeout(350)
}
/** The Releases tab, or one release or one SOR's conditions on it. */
export const openReleases = async (open, who, ready, more = "") => {
  const page = await open(who, `/sors/commission?tab=releases${more}`, ready)
  await page.waitForTimeout(1500)
  return page
}
/** The page again, once what was just done has its day. */
export const again = async (page, ready) => {
  await page.reload()
  await page.getByText(ready).first().waitFor()
  await page.waitForTimeout(1800)
}
/** Opens the line of `client` in a release, and brings it to the top. */
const openLine = async (page, client) => {
  const line = inWindow(page).getByText(client, { exact: true }).first()
  await line.click()
  await page.getByText("Fully collected").first().waitFor()
  await page.waitForTimeout(1500)
  await see(page, line, 0.04)
}
export const press = async (page, name, wait = 900) => {
  await page.getByRole("button", { name, exact: true }).last().click()
  await page.waitForTimeout(wait)
}
/** A department on the Formula tab, by its name. The sections further down name the departments too. */
const departmentRow = (page, name) => page.locator("section").filter({ has: page.locator("h3", { hasText: /^Departments$/ }) }).last().getByText(name, { exact: true }).last()
/** One Release Condition in the window. */
export const condition = (page, label) => inWindow(page).locator(`li[aria-label="${label}"]`)
/** The part of a person's page called `name`: "Releases", "Commission Shares". */
export const part = (page, name) => page.locator(`section[aria-label="${name}"]`)

export default {
  async seed() {
    await seed()
    await fresh()
  },
  tutorials: finished({
    "help-commission-mine": {
      number: "16.1",
      title: "Where do I see my commission?",
      level: "basic",
      action: { label: "Open Commission", to: "/sors/commission?tab=projects" },
      steps: [
        "Open the side menu and press Commission. The Projects tab lists every project the company has won.",
        "Each one shows its PO date, the day the client finished paying, the release it belongs to, and your own amount.",
        "No share means that you have no part in that project. Contract values and what others get stay hidden.",
        "Press My commission at the top for everything that is yours: your releases first, then your Commission Shares.",
        "Under Commission Shares, Realized lists each SOR with a Contract Date that gives you a share. Projected lists the ones not signed yet.",
        "These are estimates. The amount can still move until a release sets it.",
        "The percentages in this video are samples.",
      ],
      lines: [
        { text: "Want to know what you earn on each sale? Open the menu, and tap Commission.", do: [{ show: "home" }, { tap: "css:.menu-at", then: "menu", on: "menu", how: "side", look: "Commission" }, { tap: "Commission", then: "page", on: "Commission", how: "side" }] },
        { text: "You see every project the company has won, with its release, and your own amount.", do: [{ look: "Won projects", on: "every" }, { ring: "css:.release-at", on: "release", pad: 5 }, { ring: "css:.amount-at", on: "amount", pad: 6 }] },
        { text: "Contract values, and what others get, stay hidden.", do: [{ ring: "css:.projects-at", on: "hidden", pad: 2 }] },
        { text: "Now tap My commission. Your releases are at the top.", do: [{ show: "page", on: "Now", look: "My commission" }, { tap: "My commission", then: "mine", on: "My", how: "side", look: "css:.card-at" }, { ring: "css:.card-at", on: "releases", pad: 4 }] },
        { text: "Below, you see each sale that gives you a share, with your role and your percentage.", do: [{ show: "shares", on: "Below", look: "Commission Shares" }, { ring: "css:.rows-at", on: "sale", pad: 4 }, { ring: "css:.role-at", on: "role", pad: 1 }] },
        { text: "All of these are estimates. A release sets the amount you really get.", pause: 1, do: [{ ring: "An estimate*", on: "estimates", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        for (const deal of ["tower", "school"]) await tick(deals[deal])
        await makeRelease("released")
        await paidLate(deals)
        const page = await open("ana", "/", "Needs me today")
        await page.waitForTimeout(1200)
        await mark(menu(page), "menu-at")
        await shot(page, "home")
        await menu(page).click()
        await page.waitForTimeout(900)
        await see(page, page.getByText("Commission", { exact: true }).last(), 0.5)
        await shot(page, "menu")
        await page.getByText("Commission", { exact: true }).last().click()
        await page.getByText("Won projects").first().waitFor()
        await page.waitForTimeout(1500)
        const projects = page.locator('section[aria-label="Won projects"] tbody')
        const school = projects.locator("tr").filter({ hasText: "Sample School" })
        await mark(projects, "projects-at")
        await mark(school.getByText("November 2026").first(), "release-at")
        await mark(school.getByText(/^₱/).first(), "amount-at")
        await shot(page, "page")
        await page.getByText("My commission", { exact: true }).click()
        await page.getByText("Commission Shares").first().waitFor()
        await page.waitForTimeout(1500)
        await mark(part(page, "November 2026 release"), "card-at")
        await shot(page, "mine")
        const shares = part(page, "Commission Shares")
        await mark(shares.locator("tbody"), "rows-at")
        await mark(shares.getByText(/^Deal Owner/).first(), "role-at")
        await see(page, shares.getByText("Commission Shares"), 0.12)
        await shot(page, "shares")
      },
    },
    "help-commission-how": {
      number: "16.2",
      title: "How does a contract become my commission?",
      level: "basic",
      action: mine,
      steps: [
        "Open My commission. Under Commission Shares, press the name of a sale. A picture opens, and it starts with you.",
        "Press Contract above the picture. The VAT and the withholding tax come off the contract first.",
        "The thin bright line is the Commission Pool: the part of what is left that the company sets aside.",
        "Press Zoom in. The departments share the pool.",
        "Press Zoom in again. The Sales part is split among the people on that SOR, by their role.",
        "A person who holds a position in another department gets that position's share.",
        "You see the same picture on the SOR itself, on a computer from left to right.",
        "The percentages in this video are samples. Your ERP shows the real ones.",
      ],
      lines: [
        { text: "How does a client's contract turn into your share? The ERP draws it for you.", do: [{ show: "page" }] },
        { text: "In My commission, tap the name of a sale. Then tap Contract, to start at the beginning.", do: [{ show: "shares", on: "commission", look: "Commission Shares" }, { tap: "css:.sale-at", then: "you", on: "name", look: "css:.stage-at" }, { tap: "css:.contract-at", then: "contract", on: "Contract", look: "css:.stage-at" }] },
        { text: "The VAT and the withholding tax come off first.", do: [{ ring: "css:.tax-at", on: "VAT", pad: 3 }] },
        { text: "This bright line is the pool. It's the part the company sets aside for commission.", do: [{ ring: "css:.pool-at", on: "line", pad: 3 }] },
        { text: "Tap Zoom in, and the departments share the pool.", do: [{ tap: "css:.in-at", then: "pool", on: "Zoom", look: "css:.stage-at" }] },
        { text: "Tap it again, and you see who shares the Sales part. Once more, and that's you.", do: [{ tap: "css:.in-at", then: "sales", on: "Tap", look: "css:.stage-at" }, { tap: "css:.in-at", then: "you", on: "more", look: "css:.stage-at" }] },
        { text: "The percentages here are only samples. Open yours to see the real ones.", pause: 1, do: [{ show: "sales", on: "percentages", look: "css:.stage-at" }, { wide: true }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        for (const deal of ["tower", "school"]) await tick(deals[deal])
        await makeRelease("released")
        await paidLate(deals)
        const page = await open("ana", "/sors/commission/mine", "Commission Shares")
        await page.waitForTimeout(1500)
        await shot(page, "page")
        const shares = part(page, "Commission Shares")
        const sale = shares.getByText("Sample Tower", { exact: true }).first()
        await mark(sale, "sale-at")
        await see(page, shares.getByText("Commission Shares"), 0.1)
        await shot(page, "shares")
        await sale.click()
        const picture = part(page, "How the commission is worked out")
        await picture.waitFor()
        await page.waitForTimeout(1500)
        const levels = picture.getByRole("group", { name: "Levels" }).getByRole("button")
        const stage = page.getByTestId("zoom-stage")
        const zoomIn = async () => {
          await picture.getByRole("button", { name: "Zoom in", exact: true }).click()
          await page.waitForTimeout(1200)
          await mark(picture.locator("button").last(), "in-at")
        }
        await mark(stage, "stage-at")
        await mark(levels.first(), "contract-at")
        await mark(picture.locator("button").last(), "in-at")
        await see(page, sale, 0.06)
        await shot(page, "you")
        await levels.first().click()
        await page.waitForTimeout(1200)
        await page.evaluate(() => {
          // One box around the two taxes, and one around the pool with its label
          const stage = document.querySelector(".stage-at")
          const pieces = [...stage.children].map((el) => [el, el.getBoundingClientRect()])
          const from = stage.getBoundingClientRect()
          const box = (name, chosen, more = 0) => {
            const top = Math.min(...chosen.map(([, r]) => r.top)) - from.top
            const bottom = Math.max(...chosen.map(([, r]) => r.bottom)) - from.top + more
            const el = document.createElement("div")
            el.className = `${name} picture-box`
            el.style.cssText = `position:absolute;left:0;right:0;top:${top}px;height:${bottom - top}px;pointer-events:none`
            stage.append(el)
          }
          box("tax-at", pieces.filter(([el]) => /^(VAT|Withh)/.test(el.innerText)))
          box("pool-at", pieces.filter(([el]) => /^The pool/.test(el.innerText)), 38)
        })
        await shot(page, "contract")
        await page.evaluate(() => document.querySelectorAll(".picture-box").forEach((el) => el.remove()))
        await zoomIn()
        await shot(page, "pool")
        await zoomIn()
        await shot(page, "sales")
      },
    },
    "help-commission-received": {
      number: "16.3",
      title: "How do I confirm that I got my commission?",
      level: "basic",
      action: mine,
      steps: [
        "When Finance marks a release Released, you get a notice: Commission released. Press it.",
        "Your card opens on My commission, with your SORs, your total, the reference number and your department's total.",
        "Check that the money really reached you, and that the total is right.",
        "Press Received, then press Confirm Received. This cannot be undone.",
        "Is something wrong? Press Not received instead, and say what is wrong.",
      ],
      lines: [
        { text: "Finance released your commission, and you got this notice. Tap it.", do: [{ show: "notices", look: "Commission released" }, { tap: "Commission released", then: "card", on: "Tap" }] },
        { text: "Your card opens. It shows each sale, your total, and the reference number.", do: [{ ring: "css:.lines-at", on: "sale", pad: 4 }, { ring: "Total", on: "total", up: 1, pad: 4 }, { ring: "Released on*", on: "reference", pad: 6 }] },
        { text: "First, check that the money really reached you.", do: [{ wide: true }] },
        { text: "Then tap Received, and confirm. You can't undo this one.", do: [{ tap: "Received", then: "sure", how: "up", on: "Received" }, { tap: "css:.sure-at", then: "done", on: "confirm" }] },
        { text: "That's it. Finance and HR can see that you got yours.", pause: 1, do: [{ look: "css:.state-at" }, { ring: "css:.state-at", on: "see", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        for (const deal of ["tower", "school"]) await tick(deals[deal])
        const release = await makeRelease("released")
        await notify("ana", [])
        await db(async (c) => {
          const id = await people(c)
          await c.query(
            "insert into public.notifications (recipient_id, sender_id, type, title, message, reference_id, is_read, created_at) values ($1, $2, 'COMMISSION_RELEASED', 'Commission released', 'The November 2026 Commission Release was marked Released. Open it and confirm you received yours.', $3, false, now() - interval '20 minutes')",
            [id.ana, id.ella, release],
          )
        })
        const page = await open("ana", "/", "Needs me today")
        await page.waitForTimeout(1000)
        await page.locator("header button").last().click()
        await page.getByText("Commission released").first().waitFor()
        await page.waitForTimeout(900)
        await shot(page, "notices")
        await page.getByText("Commission released").first().click()
        await page.getByText("Not received").waitFor()
        await page.waitForTimeout(1500)
        const card = part(page, "November 2026 release")
        await mark(card.locator("ul").first(), "lines-at")
        await shot(page, "card")
        await card.getByRole("button", { name: "Received", exact: true }).click()
        await page.waitForTimeout(700)
        await mark(page.getByRole("button", { name: "Confirm Received" }), "sure-at")
        await shot(page, "sure")
        await page.getByRole("button", { name: "Confirm Received" }).click()
        await page.waitForTimeout(2000)
        await dated("2026-11-28")
        await page.reload()
        await card.getByText("Received", { exact: true }).first().waitFor()
        await page.waitForTimeout(1500)
        await mark(card.getByText("Received", { exact: true }).first(), "state-at")
        await shot(page, "done")
      },
    },
    "help-release-conditions": {
      number: "16.4",
      title: "What must be ticked before a commission is released?",
      level: "everyday",
      action: releases,
      steps: [
        "Open Commission, then the Releases tab. Not ready yet lists each SOR and what it is missing. Press one.",
        "Finance: under Full Collection, pick the date the client finished paying. Then press Tick. That date decides which release the SOR joins.",
        "Does the client keep back a part until the warranty ends? Type that amount under Retention, beside the date. The same part of every share waits until the client returns it.",
        "Finance: press Tick on Finance Validation too.",
        "Operations: the holder of an Operations position ticks Project Completion.",
        "HR: tick HR Clearance.",
        "The SOR also needs a Contract Date, which is the PO date, and a contract value. When all is there, it says Ready.",
        "Management Approval is not a tick. It is given when the SOR's line on a release is approved.",
      ],
      lines: [
        { text: "Before a commission can be released, its sale needs four ticks.", do: [{ show: "list" }] },
        { text: "In Commission, open Releases. You see what each sale is missing. Tap one.", do: [{ look: "css:.school-at", on: "open" }, { ring: "css:.missing-at", on: "missing", pad: 5 }, { tap: "Sample School", then: "window", how: "up", on: "Tap", look: "Sample School" }] },
        { text: "Finance gives two of them. Pick the day the client finished paying, and tap Tick.", do: [{ show: "picked", on: "Pick", look: "Full Collection*" }, { ring: "css:.date-at", on: "day", pad: 5 }, { tap: "css:.full-at", then: "one", on: "Tick" }] },
        { text: "Then tick Finance Validation too.", do: [{ tap: "css:.valid-at", then: "ready", on: "tick" }] },
        { text: "Operations ticks Project Completion, and HR ticks HR Clearance.", do: [{ ring: "css:.project-at", on: "Project", pad: 4 }, { ring: "css:.hr-at", on: "HR", pad: 4 }] },
        { text: "With all four, the sale says Ready. Now it can join a release.", pause: 1, do: [{ ring: "Ready", on: "Ready", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        await tick(deals.school, { only: ["project_completion", "hr_clearance"] })
        const page = await openReleases(open, "ella", "Not ready yet")
        const row = page.locator("tr").filter({ hasText: "Sample School" })
        await mark(row, "school-at")
        await mark(row.locator("td").nth(2), "missing-at")
        await see(page, page.getByText("Not ready yet").first(), 0.1)
        await shot(page, "list")
        await row.click()
        await inWindow(page).getByText("HR Clearance").waitFor()
        await page.waitForTimeout(1500)
        const names = async () => {
          for (const [label, name] of [["Project Completion", "project-at"], ["HR Clearance", "hr-at"]]) await mark(condition(page, label), name)
        }
        await names()
        await shot(page, "window")
        await mark(condition(page, "Full Collection").locator("input[type=date]"), "date-at")
        await mark(condition(page, "Full Collection").getByText("Tick", { exact: true }), "full-at")
        await condition(page, "Full Collection").locator("input[type=date]").fill("2026-09-18")
        await page.waitForTimeout(400)
        await shot(page, "picked")
        await condition(page, "Full Collection").getByText("Tick", { exact: true }).click()
        await page.waitForTimeout(1500)
        await dated("2026-09-25")
        await again(page, "HR Clearance")
        await mark(condition(page, "Finance Validation").getByText("Tick", { exact: true }), "valid-at")
        await names()
        await shot(page, "one")
        await condition(page, "Finance Validation").getByText("Tick", { exact: true }).click()
        await page.waitForTimeout(1500)
        await dated("2026-09-25")
        await again(page, "HR Clearance")
        await names()
        await shot(page, "ready")
      },
    },
    "help-release-draft": {
      number: "16.5",
      title: "How do we make a release, and who approves it?",
      level: "everyday",
      action: releases,
      steps: [
        "A Super Admin or someone on the Commission Management list opens Commission, then Releases, and presses New release.",
        "Choose May or November, check the year, then press Make draft.",
        "Every ready SOR joins by itself when its PO date is in that half of the year or earlier, and the client paid by the cut-off.",
        "The November release takes PO dates up to September 30, paid by October 31. The May release takes PO dates up to March 31, paid by April 30. Change cut-off moves the last day.",
        "Open each line. Check the figures and the people, then press Approve line.",
        "Then the two Commission Final Approvers each open the release and press Approve release. Nobody else can, not even a Super Admin.",
        "Only people who are Regular on the day of the second approval are paid. The company keeps the share of anyone else. The draft lists them under Not Regular.",
        "After the second approval, its lines, adjustments and conditions cannot change. Finance marks it Released next.",
        "A Super Admin names the two Final Approvers in Settings > Approvers.",
      ],
      lines: [
        { text: "Tap New release. Pick May or November, then tap Make draft.", do: [{ person: "Ivy, manages the releases" }, { show: "list" }, { tap: "New release", then: "new", how: "up", on: "New" }, { ring: "November", on: "November", pad: 4 }, { tap: "Make draft", then: "draft", how: "up", on: "Make" }] },
        { text: "Sales with a PO date in that half of the year join by themselves, if the client paid by the cut-off.", do: [{ ring: "Cycle*", on: "PO", pad: 5 }, { ring: "css:.both-at", on: "join", pad: 4 }, { ring: "Cut-off*", on: "paid", pad: 5 }] },
        { text: "Open each one. Check the people, then tap Approve line.", do: [{ tap: "Sample School", then: "line", on: "Open", look: "Sample School" }, { show: "people", on: "people", look: "Hugo Demo" }, { tap: "css:.approve-at", then: "lined", on: "Approve", look: "css:.approved-at" }] },
        { text: "Then the two Final Approvers each approve the whole release. The first one taps Approve release, and confirms.", do: [{ person: "Hugo, Final Approver" }, { show: "first", how: "side", on: "two", look: "css:.both-names" }, { ring: "css:.both-names", on: "each", pad: 5 }, { tap: "css:.final-at", then: "sure", on: "taps" }, { tap: "css:.sure-at", then: "half", on: "confirms", look: "css:.both-names" }] },
        { text: "It waits for the second one, who does the same.", do: [{ person: "Cara, Final Approver" }, { show: "second", how: "side", on: "second", look: "css:.final-at" }, { tap: "css:.final-at", then: "sure2", on: "does" }] },
        { text: "Now nothing on it can change. Only people who are Regular on this day get paid.", pause: 1, do: [{ show: "done", on: "Now", look: "Approved by*" }, { ring: "Approved by*", on: "nothing", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        for (const deal of ["tower", "school"]) await tick(deals[deal])
        const page = await openReleases(open, "ivy", "New release")
        await shot(page, "list")
        await press(page, "New release")
        await press(page, "November")
        await shot(page, "new")
        await press(page, "Make draft", 2500)
        await dated("2026-11-03")
        await again(page, "To be released")
        await mark(inWindow(page).locator('[aria-label="Release lines"]').last(), "both-at")
        await shot(page, "draft")
        await openLine(page, "Sample School")
        await shot(page, "line")
        const approve = inWindow(page).getByRole("button", { name: /Approve line/ }).last()
        await mark(approve, "approve-at")
        await see(page, inWindow(page).getByText("Hugo Demo", { exact: true }).last(), 0.1)
        await shot(page, "people")
        await approve.click()
        await page.waitForTimeout(2000)
        await dated("2026-11-05")
        const { rows: [{ id }] } = await db((c) => c.query("select id from public.commission_releases"))
        await approveLines(id)
        await again(page, "To be released")
        const lines = inWindow(page).locator('[aria-label="Release lines"]').last()
        await mark(lines, "approved-at")
        await see(page, lines, 0.35)
        await shot(page, "lined")
        const asked = async (who, ready, name) => {
          const window = await openReleases(open, who, ready, `&release=${id}`)
          await mark(inWindow(window).locator('ul[aria-label="Final approval"]'), "both-names")
          const button = window.getByRole("button", { name: "Approve release", exact: true }).last()
          await mark(button, "final-at")
          await shot(window, name)
          return window
        }
        const hugo = await asked("hugo", "Final approval", "first")
        await press(hugo, "Approve release", 1500)
        await mark(hugo.getByRole("button", { name: "Approve release", exact: true }).last(), "sure-at")
        await shot(hugo, "sure")
        await press(hugo, "Approve release", 2500)
        await dated("2026-11-09")
        await again(hugo, "Final approval")
        await mark(inWindow(hugo).locator('ul[aria-label="Final approval"]'), "both-names")
        await shot(hugo, "half")
        const cara = await asked("cara", "Final approval", "second")
        await press(cara, "Approve release", 1500)
        await shot(cara, "sure2")
        await press(cara, "Approve release", 2500)
        await dated("2026-11-10")
        await again(cara, "To be released")
        await shot(cara, "done")
      },
    },
    "help-release-mark": {
      number: "16.6",
      title: "How do I mark a release as paid out?",
      level: "everyday",
      action: releases,
      steps: [
        "This is for Finance or a Super Admin. Both Commission Final Approvers must have approved the release first.",
        "Open Commission, then Releases, and press the approved release. Press Mark released.",
        "Type the reference number: the voucher, the payroll batch or the check number.",
        "Pick the date it was released. You may attach a proof file.",
        "Press Mark released. This cannot be undone.",
        "Each person with an amount gets a notice. Under Received Confirmations you see who has confirmed.",
      ],
      lines: [
        { text: "Both Final Approvers said yes, and you've paid it out. Now mark the release as Released.", do: [{ show: "list" }] },
        { text: "In Releases, open the approved one. Then tap Mark released.", do: [{ tap: "November 2026", then: "release", how: "up", on: "open" }, { tap: "Mark released", then: "blank", how: "up", on: "Mark" }] },
        { text: "Type the reference number, like the voucher or the check number. Then pick the date.", do: [{ show: "filled", on: "reference" }, { ring: "css:.number-at", on: "voucher", pad: 5 }, { ring: "css:.day-at", on: "date", pad: 5 }] },
        { text: "Add a proof file, if you have one.", do: [{ ring: "Attach proof (optional)", on: "proof", pad: 5 }] },
        { text: "Check it well, because you can't undo this. Then tap Mark released.", do: [{ tap: "css:.sure-at", then: "done", on: "Mark" }] },
        { text: "Everyone on it gets a notice. Below, you see who has confirmed.", pause: 1, do: [{ show: "people", on: "Below", look: "Received Confirmations" }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        for (const deal of ["tower", "school"]) await tick(deals[deal])
        await makeRelease("approved")
        const page = await openReleases(open, "ella", "November 2026")
        await shot(page, "list")
        await page.getByText("November 2026").first().click()
        await page.getByText("Mark released").waitFor()
        await page.waitForTimeout(1500)
        await shot(page, "release")
        await press(page, "Mark released")
        await shot(page, "blank")
        const asked = inWindow(page)
        await asked.locator("input").first().fill("Voucher SAMPLE-0112")
        await asked.locator("input[type=date]").fill(at(0).slice(0, 10))
        await mark(asked.locator("input").first(), "number-at")
        await mark(asked.locator("input[type=date]"), "day-at")
        await mark(asked.getByRole("button", { name: "Mark released" }), "sure-at")
        await page.waitForTimeout(400)
        await shot(page, "filled")
        await press(page, "Mark released", 2500)
        await again(page, "Received Confirmations")
        await shot(page, "done")
        await see(page, page.getByText("Received Confirmations"), 0.08)
        await shot(page, "people")
      },
    },
    "help-commission-computation": {
      number: "16.7",
      title: "Can I work out a commission by hand?",
      level: "everyday",
      action: { label: "Open Computation", to: "/sors/commission?tab=computation" },
      steps: [
        "Open Commission, then the Computation tab. Finance, Super Admins, the Commission Management list and the Commission Final Approvers see it.",
        "Press the box under Fill from an SOR. Search by SOR number, client or project, and pick it. It fills in the value, the client, the project type and the names.",
        "No SOR yet? Type the contract value, VAT included, and the client. Then pick the Project type: it decides how the Sales part is split.",
        "Under the fields, the picture shows how it splits. Press a department to look inside it, then a person. Zoom out goes back.",
        "The name of the person you follow is under the picture. You can change it there.",
        "Press All names and amounts to see everyone at once.",
        "Press Save. It gets its own number and stays in Saved computations.",
        "To print, press Save and print. Choose Formal for signing, or Colour with the picture.",
        "Saving it pays nobody. The percentages in this video are samples.",
      ],
      lines: [
        { text: "Need to work out one commission by hand? Use the Computation tab.", do: [{ show: "blank" }] },
        { text: "Under Fill from an SOR, search for a number, a client, or a project. Then tap the one you want.", do: [{ tap: "css:.sor-at", then: "search", on: "Fill", look: "css:.sor-at" }, { ring: "css:.search-at", on: "number", pad: 3 }, { tap: "css:.found-at", then: "typed", on: "tap", look: "css:.value-at" }] },
        { text: "It fills in the rest. No SOR yet? Type the contract value and the client yourself.", do: [{ ring: ["css:.value-at", "css:.client-at"], on: "rest", pad: 5 }, { ring: "css:.value-at", on: "value", pad: 5 }, { ring: "css:.client-at", on: "client", pad: 5 }] },
        { text: "Below, see what each department gets. Tap one to look inside, then tap a person.", do: [{ show: "pool", on: "Below", look: "css:.stage-at" }, { tap: "css:.sales-at", then: "sales", on: "Tap", look: "css:.stage-at" }, { tap: "css:.owner-at", then: "owner", on: "person", look: "css:.name-at" }] },
        { text: "Their name is under the picture. To see everyone at once, tap All names and amounts.", do: [{ ring: "css:.name-at", on: "name", pad: 5 }, { tap: "css:.all-at", then: "all", on: "tap", look: "css:.all-at" }] },
        { text: "Then tap Save. It gets its own number. All the percentages here are samples.", pause: 1, do: [{ tap: "css:.save-at", then: "saved", on: "Save" }, { ring: "CC-*", on: "number", pad: 6 }, { wide: true, on: "percentages" }] },
      ],
      async record({ open, shot }) {
        await fresh()
        await db((c) => c.query("select setval(pg_get_serial_sequence('public.commission_computations', 'number'), 11)")).catch(() => {})
        const page = await open("ella", "/sors/commission?tab=computation", "New computation")
        await page.waitForTimeout(1500)
        const value = page.locator("input[inputmode=decimal]").first()
        const client = page.getByRole("textbox", { name: /^Client/ })
        const sor = page.getByText("Choose an SOR").first()
        await mark(sor.locator("xpath=ancestor-or-self::button[1]"), "sor-at")
        await shot(page, "blank")
        await sor.click()
        await page.waitForTimeout(500)
        const search = page.getByPlaceholder("Search by SOR, client or project")
        await search.fill("tower")
        await page.waitForTimeout(700)
        await mark(search.locator(".."), "search-at")
        const found = page.getByText(/^SOR-203/).last()
        await mark(found, "found-at")
        await shot(page, "search")
        await found.click()
        await page.mouse.move(5, 5)
        await page.waitForTimeout(1200)
        await page.evaluate(() => document.activeElement?.blur())
        await mark(value.locator("xpath=ancestor::div[contains(@class,'border')][1]"), "value-at")
        await mark(client, "client-at")
        await page.waitForTimeout(400)
        await shot(page, "typed")
        const stage = page.getByTestId("zoom-stage")
        const inside = (name) => stage.getByRole("button", { name })
        await scrollTo(stage, 0.4)
        await page.waitForTimeout(400)
        await mark(stage, "stage-at")
        await mark(inside(/Sales/), "sales-at")
        await shot(page, "pool")
        await inside(/Sales/).click()
        await page.waitForTimeout(1200)
        await mark(inside(/Ana|Deal Owner/), "owner-at")
        await shot(page, "sales")
        await inside(/Ana|Deal Owner/).click()
        await page.waitForTimeout(1200)
        const owner = page.locator('input[aria-label="Deal Owner, name"]').first()
        await mark(owner, "name-at")
        const all = page.getByText("All names and amounts").first()
        await mark(all, "all-at")
        // above the Save bar, so the finger reaches it
        await scrollTo(all, 0.68)
        await page.waitForTimeout(400)
        await shot(page, "owner")
        await all.click()
        await page.waitForTimeout(800)
        await mark(page.getByRole("button", { name: "Save", exact: true }), "save-at")
        await mark(all, "all-at")
        await scrollTo(all, 0.15)
        await page.waitForTimeout(400)
        await shot(page, "all")
        await press(page, "Save", 2500)
        await db((c) => c.query("update public.commission_computations set created_at = $1, updated_at = $1", [at(0, 10, 5)]))
        await again(page, /^CC-/)
        await scrollTo(page.locator("input[inputmode=decimal]").first(), 0.35)
        await page.waitForTimeout(400)
        await shot(page, "saved")
        await db((c) => c.query("delete from public.commission_computation_events; delete from public.commission_computations"))
      },
    },
    "help-commission-rates": {
      number: "16.8",
      title: "Where do we set the rates and the shares?",
      level: "everyday",
      action: { label: "Open Formula", to: "/sors/commission?tab=formula" },
      steps: [
        "Open Commission, then the Formula tab. Only a Super Admin changes rates, departments and positions.",
        "New rate: press Add rate. Pick the type, type the percent, pick the date it starts, then press Save rate.",
        "Each SOR keeps the rates in force on its Contract Date.",
        "Departments: press Edit allocations. The total must be 100 percent before you can save.",
        "Positions: open a department. Press Edit for the percentages, or Holders for the people.",
        "Each holder can have a Start day and an End day. A sale's share goes to whoever held the position on its PO date.",
        "Manager position: whoever holds it is the department's head, and also sees what each person in it gets.",
        "Split rules, for the people on a sale: a Sales Director may change these too.",
        "The percentages in this video are samples.",
      ],
      lines: [
        { text: "The rates, the shares, and who holds each position are all on the Formula tab.", do: [{ show: "page" }] },
        { text: "For a new rate, tap Add rate. Type the percent, and pick the day it starts.", do: [{ tap: "Add rate", then: "rate", on: "Add", look: "css:.form-at" }, { ring: "css:.percent-at", on: "percent", pad: 5 }, { ring: "css:.from-at", on: "day", pad: 5 }] },
        { text: "Older sales don't change. Each one keeps the rates of its Contract Date.", do: [{ show: "page", on: "Older" }, { ring: "Live rates*", on: "keeps", pad: 6 }] },
        { text: "Tap Edit allocations to change what each department gets. The total must be one hundred.", do: [{ tap: "Edit allocations", then: "shares", on: "Edit", look: "Departments" }, { ring: "Total*", on: "total", pad: 6 }] },
        { text: "Open a department, and tap Holders. Each person can have a start day and an end day.", do: [{ show: "positions", on: "Open", look: "Operations" }, { tap: "css:.holders-at", then: "holding", on: "Holders", look: "css:.days-at" }, { ring: "css:.days-at", on: "start", pad: 5 }] },
        { text: "A Super Admin changes all of these. The percentages here are samples.", pause: 1, do: [{ show: "page", on: "changes" }, { wide: true, on: "percentages" }] },
      ],
      async record({ open, shot }) {
        await fresh()
        const page = await open("ivy", "/sors/commission?tab=formula", "Split rules")
        await page.waitForTimeout(1500)
        await see(page, page.getByText("Add rate"), 0.3)
        await shot(page, "page")
        await press(page, "Add rate")
        const form = page.locator("form").last()
        await mark(form, "form-at")
        await form.locator("input[type=number]").fill("15")
        await form.locator("input[type=date]").fill("2027-02-01")
        await mark(form.locator("input[type=number]"), "percent-at")
        await mark(form.locator("input[type=date]"), "from-at")
        await page.waitForTimeout(400)
        await shot(page, "rate")
        await form.getByRole("button", { name: "Cancel" }).click()
        await see(page, page.getByText("Departments", { exact: true }), 0.12)
        await press(page, "Edit allocations")
        await shot(page, "shares")
        await press(page, "Cancel")
        await departmentRow(page, "Operations").click()
        await page.getByText("Warehouse").waitFor()
        await page.waitForTimeout(1200)
        await see(page, departmentRow(page, "Operations"), 0.15)
        await mark(page.getByRole("button", { name: "Edit Warehouse holders" }), "holders-at")
        await shot(page, "positions")
        await page.getByRole("button", { name: "Edit Warehouse holders" }).click()
        await page.waitForTimeout(900)
        const days = page.locator('input[aria-label="Ben Demo start day as Warehouse"]')
        await days.fill("2026-01-05")
        await days.blur()
        await mark(days.locator("xpath=ancestor::div[contains(@class,'grid')][1]"), "days-at")
        await shot(page, "holding")
      },
    },
    "help-commission-changed": {
      number: "16.9",
      title: "Why did my commission amount change?",
      level: "tricky",
      action: mine,
      steps: [
        "What you see under Commission Shares is an estimate, worked out again each time you open it.",
        "It moves when the contract value, the Project Type or the people on the SOR change.",
        "It also moves when the company changes the shares, or who held a position on the PO date.",
        "The rates stay those of the Contract Date.",
        "It is fixed when the release is approved. Your release card shows that amount, not the live one.",
        "Only people who are Regular on the day the release is approved are paid.",
        "Your card also says why, if anything was taken off. From the half that starts on April 1, 2027, a KPI Score or a Negligence Case can lower a share, and from the May 2028 release the yearly sales target can too.",
        "Does something look wrong? Ask the Deal Owner or Finance what changed.",
        "The percentages in this video are samples.",
      ],
      lines: [
        { text: "Is your amount not the same as last week? It can still move until a release is approved.", do: [{ show: "before", look: "Sample School" }] },
        { text: "It moves when one of these changes. The contract value, the project type, the people on the sale, or the company's shares.", do: [{ rows: [["The contract value", "Up or down, and yours follows"], ["The Project Type", "Each one is split another way"], ["The people on the sale", "A role with two people is shared"], ["The company's shares", "Set by a Super Admin"]], on: "contract", says: ["contract", "project", "people", "shares"] }] },
        { text: "Look at this sale. One salesperson did it alone, so this was the share.", do: [{ show: "before", on: "Look", look: "Sample Tower" }, { ring: "css:.role-at", on: "share", pad: 5 }] },
        { text: "Then it became a project with a supporting team. The share changed, so the amount did too.", do: [{ show: "after", on: "became", look: "Sample Tower" }, { ring: "css:.role-at", on: "share", pad: 5 }, { ring: "css:.amount-at", on: "amount", pad: 5 }] },
        { text: "Once it's released, look at your release card. That amount is fixed. If anything was taken off, it says why.", pause: 1, do: [{ show: "card", on: "Once", look: "css:.card-at" }, { ring: "css:.card-at", on: "card", pad: 4 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        const page = await open("ana", "/sors/commission/mine", "Commission Shares")
        const see1 = async (name) => {
          await page.waitForTimeout(1300)
          const row = part(page, "Commission Shares").locator("tr").filter({ hasText: "Sample Tower" })
          await mark(row.getByText(/^Deal Owner/), "role-at")
          await mark(row.getByText(/^₱/), "amount-at")
          await shot(page, name)
        }
        await see1("before")
        await put("sales_opportunities set project_type = 'CP', support_sales_1_id = $2 where id = $1", [deals.tower, deals.P.leo])
        await again(page, "Commission Shares")
        await see1("after")
        for (const deal of ["tower", "school"]) await tick(deals[deal])
        await makeRelease("released")
        await again(page, "November 2026")
        await mark(part(page, "November 2026 release"), "card-at")
        await shot(page, "card")
      },
    },
    "help-commission-dots": {
      number: "16.10",
      title: "Why do I see dots instead of some amounts?",
      level: "tricky",
      action: { label: "Open Commission", to: "/sors/commission?tab=pool" },
      steps: [
        "The dots are on purpose. The Pool tab says: You see your own amounts and your department's total.",
        "You see everyone's percentages too. Contract values, the pool and what other people get are hidden.",
        "In the picture of a sale, a hidden amount says Amount hidden.",
        "The head of a department also sees what each person in it gets.",
        "Every amount shows only to a Super Admin, Finance access, the Commission Management list and the Commission Final Approvers.",
        "To try the rules on any amount, open the Formula tab and use Try it.",
        "In this video your own amounts are covered too. In the ERP you do see them.",
      ],
      lines: [
        { text: "You open the Pool tab in Commission, and some amounts are only dots. Nothing is broken.", do: [{ show: "pool" }, { ring: "first:Pool", on: "Pool", pad: 6 }, { ring: "css:.dots-at", on: "dots", pad: 8 }] },
        { text: "The page tells you why. You see your own amounts, and your department's total.", do: [{ ring: "css:.why-at", on: "why", pad: 6 }] },
        { text: "Open a sale, and it's the same. The contract value and the pool are hidden.", do: [{ show: "receipt", how: "up", on: "Open", look: "Sample Tower" }, { ring: "css:.top-at", on: "contract", pad: 4 }] },
        { text: "You see everyone's percentage, but only your own amount. We covered yours here, just for this video.", do: [{ show: "people", on: "percentage", look: "Who gets the Sales fund" }, { ring: "css:.me-at", on: "own", pad: 2 }] },
        { text: "Who sees more? The head of a department sees their people. Finance, Super Admins, and those who manage or approve the releases, see it all.", pause: 1, do: [{ rows: [["Head of a department", "Their own people too"], ["Finance", "Every amount"], ["Super Admin", "Every amount"], ["Commission Management list", "Every amount"], ["Commission Final Approvers", "Every amount"]], on: "head", says: ["head", "Finance", "Super", "manage", "approve"] }] },
      ],
      async record({ open, shot }) {
        await fresh()
        const page = await open("ana", "/sors/commission?tab=pool", "Where the pool goes")
        await page.waitForTimeout(2500)
        await mark(page.getByText("••••••").first(), "dots-at")
        await mark(page.getByText(/^You see your own amounts/).first(), "why-at")
        await shot(page, "pool")
        await see(page, page.getByText("Sample Tower").first(), 0.4)
        await page.getByText("Sample Tower").first().click()
        await page.waitForTimeout(1500)
        const receipt = inWindow(page)
        await mark(receipt.locator(".grid-cols-3").first(), "top-at")
        await shot(page, "receipt")
        await mark(receipt.locator("li").filter({ hasText: "Ana Demo" }).first(), "me-at")
        await see(page, receipt.getByText("Who gets the Sales fund"), 0.06)
        await shot(page, "people")
      },
    },
    "help-commission-no-holder": {
      number: "16.11",
      title: "Nobody holds a position. Who gets its share?",
      level: "tricky",
      action: { label: "Open Formula", to: "/sors/commission?tab=formula" },
      steps: [
        "Nobody gets it. It is not given to the others: the release shows it as Not assigned.",
        "On the Formula tab, open the department. A position with nobody says: No holder: unattributed.",
        "A Super Admin presses Holders, adds the person and the day they started, then presses Save holders. Leave Start day empty if they held it from the beginning.",
        "Did someone leave the position? Type their End day and keep them on the list: sales won on their days still count for them.",
        "Each SOR goes to whoever held the position on its PO date.",
        "Two people on one position share it evenly, unless you type a percent for each.",
        "A change counts on every SOR whose line is not approved yet. An approved line keeps its figures.",
        "Is it only for one SOR? Open that SOR, then Commission. Press Change positions on this SOR, then Change beside the position.",
        "The percentages in this video are samples.",
      ],
      lines: [
        { text: "A position has nobody in it. So who gets its share?", do: [{ show: "department" }, { ring: "No holder: unattributed", on: "nobody", pad: 6 }] },
        { text: "Nobody does. It isn't given to the others. On a release, it's counted as Not assigned.", do: [{ show: "line", how: "side", on: "release", look: "css:.not-at" }, { ring: "css:.not-at", on: "Not", pad: 6 }] },
        { text: "To fill it, open the Formula tab, and open the department. Then tap Holders.", do: [{ show: "department", how: "side", on: "Formula", look: "Administration" }, { tap: "css:.holders-at", then: "adding", on: "Holders", look: "Office Assistant" }] },
        { text: "Add the person, and the day they started. Then tap Save holders.", do: [{ show: "added", on: "Add", look: "css:.start-at" }, { ring: "css:.start-at", on: "day", pad: 5 }, { tap: "Save holders", then: "saved", on: "Save", look: "Office Assistant" }] },
        { text: "Each sale goes to whoever held the position on its PO date. So only sales from that day on count for them.", pause: 1, do: [{ ring: "Gina Demo", on: "held", up: 1, pad: 6 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        for (const deal of ["tower", "school"]) await tick(deals[deal])
        const release = await makeRelease("draft")
        try {
          const page = await openReleases(open, "ivy", "To be released", `&release=${release}`)
          await openLine(page, "Sample Tower")
          await mark(inWindow(page).locator("dl div").filter({ hasText: "Not assigned" }).last(), "not-at")
          await shot(page, "line")
          const formula = await open("ivy", "/sors/commission?tab=formula", "Split rules")
          await formula.waitForTimeout(1500)
          await departmentRow(formula, "Administration").click()
          await formula.getByText("No holder: unattributed").waitFor()
          await formula.waitForTimeout(1000)
          const top = () => see(formula, departmentRow(formula, "Administration"), 0.12)
          await top()
          await mark(formula.getByRole("button", { name: "Edit Office Assistant holders" }), "holders-at")
          await shot(formula, "department")
          await formula.getByRole("button", { name: "Edit Office Assistant holders" }).click()
          await formula.waitForTimeout(900)
          await shot(formula, "adding")
          await formula.getByText("Add holder").click()
          await formula.waitForTimeout(700)
          await formula.getByText("Gina Demo", { exact: true }).last().click()
          await formula.waitForTimeout(500)
          await formula.keyboard.press("Escape")
          await formula.waitForTimeout(500)
          const start = formula.locator('input[aria-label="Gina Demo start day as Office Assistant"]')
          await start.fill("2026-07-01")
          await start.blur()
          await mark(start, "start-at")
          await shot(formula, "added")
          await formula.getByRole("button", { name: "Save holders" }).click()
          await formula.waitForTimeout(7000)
          await shot(formula, "saved")
        } finally {
          await fresh()
        }
      },
    },
    "help-commission-not-received": {
      number: "16.12",
      title: "I didn't get my commission. What do I press?",
      level: "tricky",
      action: mine,
      steps: [
        "Open Commission, or press the Commission released notice. Don't press Received yet: it cannot be undone.",
        "On the card, press Not received. Say what is wrong, then press Send.",
        "Finance and HR are told. Your card says In dispute.",
        "Finance opens the release, presses Answer beside your name, and writes back.",
        "You get a notice. Check again, then press Received or Not received.",
        "Is your share smaller than you thought? Your card says what was taken off, and why.",
      ],
      lines: [
        { text: "It says released, but the money isn't there? Then don't tap Received.", do: [{ person: "Ana, sales" }, { show: "card", look: "css:.card-at" }, { look: "css:.card-at", on: "don't" }] },
        { text: "Tap Not received. Say what's wrong, and send it.", do: [{ tap: "Not received", then: "why", how: "up", on: "Not" }, { ring: "css:.why-at", on: "wrong", pad: 5 }, { tap: "Send", then: "dispute", on: "send" }] },
        { text: "Finance and HR are told, and your card says In dispute.", do: [{ ring: "In dispute", on: "says", pad: 6 }] },
        { text: "Finance opens the release, and taps Answer beside your name.", do: [{ person: "Ella, Finance" }, { show: "people", how: "side", on: "opens", look: "css:.ana-at" }, { tap: "css:.answer-at", then: "answer", how: "up", on: "Answer" }] },
        { text: "You get a notice, and their answer is on your card. Check again, then tap one of the two.", pause: 1, do: [{ person: "Ana, sales" }, { show: "back", how: "side", on: "notice", look: "css:.card-at" }, { ring: "css:.said-at", on: "answer", pad: 5 }, { ring: ["Not received", "Received"], on: "two", pad: 8 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        for (const deal of ["tower", "school"]) await tick(deals[deal])
        const release = await makeRelease("released")
        // Released two days ago, so nobody on the list is late yet
        await put("commission_releases set released_at = $2, released_on = $3 where id = $1", [release, at(-2, 10), at(-2).slice(0, 10)])
        const page = await open("ana", `/sors/commission/mine?release=${release}`, "Not received")
        await page.waitForTimeout(1500)
        const card = part(page, "November 2026 release")
        await mark(card, "card-at")
        await shot(page, "card")
        await press(page, "Not received")
        const box = inWindow(page).locator("input")
        await box.fill("Nothing in my account yet.")
        await mark(box, "why-at")
        await shot(page, "why")
        await press(page, "Send", 2000)
        await again(page, "In dispute")
        await shot(page, "dispute")
        const finance = await openReleases(open, "ella", "Received Confirmations", `&release=${release}`)
        const row = finance.locator('li[aria-label="Ana Demo"]').first()
        await mark(row, "ana-at")
        await mark(row.getByRole("button"), "answer-at")
        await see(finance, finance.getByText("Received Confirmations"), 0.08)
        await shot(finance, "people")
        await row.getByRole("button").click()
        await finance.waitForTimeout(800)
        await inWindow(finance).locator("input").fill("The bank was late. Please check today.")
        await shot(finance, "answer")
        await press(finance, "Send answer", 2000)
        await again(page, "Not received")
        await mark(card, "card-at")
        await mark(card.getByText(/The bank was late/).last(), "said-at")
        await shot(page, "back")
      },
    },
    "help-commission-paid-late": {
      number: "16.13",
      title: "The client paid late. Do we lose the commission?",
      level: "tricky",
      action: { label: "Open Commission", to: "/sors/commission?tab=projects" },
      steps: [
        "No. The SOR moves to the next release by itself. Nobody has to add it.",
        "The PO date decides which release a sale is for. Then the client has to finish paying by the cut-off of that release.",
        "The November release is for PO dates from April 1 to September 30, paid by October 31. The May release is for PO dates from October 1 to March 31, paid by April 30.",
        "For 2026 there is also a catch-up: it takes every ready SOR paid by December 31, 2026, whatever its PO date.",
        "On the Projects tab, Release shows where a sale goes, and why it is not an earlier one.",
        "Finance picks the day the client finished paying when they tick Full Collection.",
        "All four Release Conditions must be done too, with a Contract Date and a contract value. The cut-off can move while a release is a Draft.",
      ],
      lines: [
        { text: "The client paid long after the sale. Is that commission lost? No, it isn't.", do: [{ show: "projects", look: "css:.clinic-at" }] },
        { text: "Two dates decide it. The PO date picks the release, and the client must pay by its cut-off.", do: [{ ring: "css:.po-at", on: "PO", pad: 5 }, { ring: "css:.paid-at", on: "pay", pad: 5 }] },
        { text: "November takes PO dates from April to September, paid by the end of October. May takes October to March, paid by the end of April.", do: [{ rows: [["November release", "PO date April 1 to September 30. Paid by October 31"], ["May release", "PO date October 1 to March 31. Paid by April 30"]], on: "November", says: ["November", "May"] }] },
        { text: "This client paid in January. That's too late for November, so it moves to May.", do: [{ show: "projects", on: "This", look: "css:.clinic-at" }, { ring: "css:.paid-at", on: "January", pad: 5 }, { ring: "css:.why-at", on: "late", pad: 5 }] },
        { text: "Nobody has to add it. It only needs its four ticks.", pause: 1, do: [{ wide: true }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        for (const deal of ["tower", "school"]) await tick(deals[deal])
        await makeRelease("released")
        await paidLate(deals)
        const page = await open("ana", "/sors/commission?tab=projects", "Won projects")
        await page.waitForTimeout(1500)
        const clinic = page.locator('section[aria-label="Won projects"] tbody tr').filter({ hasText: "Sample Clinic" })
        await mark(clinic, "clinic-at")
        for (const [n, name] of [[2, "po-at"], [3, "paid-at"], [4, "why-at"]]) await mark(clinic.locator("td").nth(n), name)
        await shot(page, "projects")
      },
    },
    "help-condition-undo": {
      number: "16.14",
      title: "I ticked a condition by mistake. How do I undo it?",
      level: "tricky",
      action: releases,
      steps: [
        "Open Commission, then Releases. Press Ready to find an SOR with all its ticks, then press it.",
        "Press Undo beside the tick. Whoever may tick it may also undo it.",
        "Type why, then press Undo tick. Everyone who can open that SOR can read your reason.",
        "It says Waiting again. If the SOR was on a draft release, it leaves the draft, and a Final Approver who had approved that draft is asked again.",
        "Tick it again later, and the SOR goes back on the draft.",
        "Once both Final Approvers have approved that release, the tick can no longer be undone.",
      ],
      lines: [
        { text: "Did you tick the wrong sale? You can take it back.", do: [{ show: "list" }] },
        { text: "Under Releases, tap Ready, and open the sale. Then tap Undo beside the tick.", do: [{ ring: "css:.ready-at", on: "Ready", pad: 4 }, { tap: "Sample School", then: "window", how: "up", on: "open" }, { tap: "css:.undo-at", then: "why", on: "Undo" }] },
        { text: "Type why, then tap Undo tick. Everyone who can open the sale can read it.", do: [{ show: "typed", on: "Type", look: "Finance Validation*" }, { ring: "css:.why-at", on: "why", pad: 5 }, { tap: "Undo tick", then: "undone", on: "Undo", look: "Finance Validation*" }] },
        { text: "It says Waiting again, and your reason stays below it.", do: [{ ring: "css:.valid-at", on: "Waiting", pad: 4 }] },
        { text: "If the sale was on a draft release, it's taken off, until you tick it again.", do: [{ wide: true }] },
        { text: "After that release is approved, you can't undo it anymore.", pause: 1, do: [{ look: "css:.valid-at", on: "approved" }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        for (const deal of ["tower", "school"]) await tick(deals[deal])
        const page = await openReleases(open, "ella", "Not ready yet")
        const ready = page.getByRole("button", { name: "Ready", exact: true })
        await ready.click()
        await page.getByText("Sample School").first().waitFor()
        await page.waitForTimeout(600)
        await mark(ready, "ready-at")
        await shot(page, "list")
        await page.getByText("Sample School").first().click()
        await inWindow(page).getByText("HR Clearance").waitFor()
        await page.waitForTimeout(1500)
        const valid = condition(page, "Finance Validation")
        await mark(valid.getByText("Undo", { exact: true }), "undo-at")
        await shot(page, "window")
        await valid.getByText("Undo", { exact: true }).click()
        await page.waitForTimeout(500)
        await shot(page, "why")
        await valid.locator("input").fill("Ticked the wrong SOR.")
        await mark(valid.locator("input"), "why-at")
        await page.waitForTimeout(300)
        await shot(page, "typed")
        await valid.getByText("Undo tick", { exact: true }).click()
        await page.waitForTimeout(1500)
        await dated("2026-09-28")
        await again(page, "HR Clearance")
        await mark(condition(page, "Finance Validation"), "valid-at")
        await shot(page, "undone")
      },
    },
    "help-release-hold-back": {
      number: "16.15",
      title: "Can we hold back a sale, or lower one share?",
      level: "tricky",
      action: releases,
      steps: [
        "This is for a Super Admin or the Commission Management list, while the release is a Draft.",
        "One person: open the line and press Adjust beside the name. Type the percent taken off and why, then press Save adjustment.",
        "The company keeps that part. The person sees the percent and your reason on their release card.",
        "The whole SOR: press Hold back at the bottom of the line, and say why. It joins the next draft.",
        "Was it paid some other way? Press Paid outside the app. It then never joins any release.",
        "Is the line approved already? Press Take approval back first. Once both Final Approvers have approved the release, nothing on it can change.",
        "The percentages in this video are samples.",
      ],
      lines: [
        { text: "On a draft release, you can lower one person's share, or hold back a whole sale.", do: [{ show: "draft" }] },
        { text: "Open the sale. Beside the person, tap Adjust.", do: [{ tap: "Sample Tower", then: "line", on: "Open", look: "Sample Tower" }, { show: "people", on: "person", look: "Ana Demo" }, { tap: "css:.adjust-at", then: "ask", how: "up", on: "Adjust" }] },
        { text: "Type the percent to take off, and why. The company keeps that part.", do: [{ show: "typed", on: "Type" }, { ring: "css:.percent-at", on: "percent", pad: 5 }, { ring: "css:.why-at", on: "why", pad: 5 }, { tap: "Save adjustment", then: "adjusted", on: "company", look: "Ana Demo" }] },
        { text: "It stays on record, and the person sees the percent, and your reason, on their card.", do: [{ ring: "css:.off-at", on: "record", pad: 5 }] },
        { text: "To hold back the whole sale, tap Hold back, and say why.", do: [{ show: "bottom", on: "hold", look: "Hold back" }, { tap: "Hold back", then: "hold", how: "up", on: "Hold", look: "css:.hold-at" }] },
        { text: "It leaves this release, and joins the next draft.", pause: 1, do: [{ show: "held", on: "leaves" }, { ring: "Held back (1)", on: "leaves", pad: 5 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        for (const deal of ["tower", "school"]) await tick(deals[deal])
        const release = await makeRelease("draft")
        const page = await openReleases(open, "ivy", "To be released", `&release=${release}`)
        await shot(page, "draft")
        await openLine(page, "Sample Tower")
        await shot(page, "line")
        const ana = () => inWindow(page).locator('li[aria-label="Ana Demo"]').first()
        await mark(ana().getByRole("button", { name: "Adjust Ana Demo" }), "adjust-at")
        await see(page, ana(), 0.25)
        await shot(page, "people")
        await ana().getByRole("button", { name: "Adjust Ana Demo" }).click()
        await page.waitForTimeout(800)
        await shot(page, "ask")
        const asked = inWindow(page).locator("input")
        await asked.first().fill("20")
        await asked.last().fill("Papers were sent late.")
        await mark(asked.first(), "percent-at")
        await mark(asked.last(), "why-at")
        await shot(page, "typed")
        await press(page, "Save adjustment", 2000)
        await dated("2026-10-06")
        await again(page, "To be released")
        await openLine(page, "Sample Tower")
        await mark(ana().getByText(/20% off/), "off-at")
        await see(page, ana(), 0.25)
        await shot(page, "adjusted")
        const hold = inWindow(page).getByRole("button", { name: "Hold back", exact: true })
        await see(page, hold, 0.6)
        await shot(page, "bottom")
        await hold.click()
        await page.waitForTimeout(800)
        await inWindow(page).locator("input").last().fill("Waiting for the last papers.")
        await mark(inWindow(page).locator("input").last(), "hold-at")
        await shot(page, "hold")
        await press(page, "Hold back", 2000)
        await dated("2026-10-06")
        await again(page, "To be released")
        await page.getByText("Held back (1)").click()
        await page.waitForTimeout(800)
        await shot(page, "held")
      },
    },
  }),
}
