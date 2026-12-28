import { commission } from "../business.mjs"
import { inWindow, menu, scrollTo } from "../screen.mjs"
import { db, notify, people, put, rpc, seed } from "../seed.mjs"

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
  for (const [table, column] of [["commission_release_lines", "approved_at"], ["commission_releases", "approved_at"], ["commission_releases", "released_at"], ["commission_release_adjustments", "set_at"], ["commission_release_confirmations", "created_at"], ["commission_release_conditions", "undone_at"], ["commission_release_conditions", "ticked_at"], ["commission_change_log", "created_at"]])
    await put(`${table} set ${column} = $1::timestamptz + (${column} - now()) where ${column} > now() - interval '30 minutes'`, [`${day}T10:40:00+08:00`])
}
/** Makes the November 2026 release with the deals that are ready. `to`: "draft", "lines" (all approved), "approved" or "released". */
export const makeRelease = async (to = "draft", kind = "november", year = 2026) => {
  const id = await rpc("ivy", "commission_create_release", { p_kind: kind, p_year: year })
  await dated("2026-10-05")
  if (to === "draft") return id
  const { lines } = await rpc("ivy", "commission_release", { p_release_id: id })
  for (const line of lines.filter((l) => l.status === "in_release"))
    await rpc("ivy", "approval_answer", { p_type: "commission_line", p_record: line.id, p_step: "approve", p_answer: "approved", p_reason: null, p_detail: { fingerprint: line.fingerprint }, p_seen_state: "waiting" })
  if (to !== "lines") await rpc("ivy", "commission_approve_release", { p_release_id: id })
  await dated("2026-10-12")
  if (to === "released") {
    await rpc("ella", "commission_mark_released", { p_release_id: id, p_reference: "SAMPLE-0112", p_released_on: "2026-11-27", p_proof_url: null })
    await dated("2026-11-27")
  }
  return id
}

export const mark = (target, name) => target.evaluate((el, as) => el.classList.add(as), name)
/** The percents that `commission()` and these tutorials invent, and what they come to on a screen. */
const INVENTED = new Set(["12", "2", "10", "25", "40", "30", "50", "100", "60", "20", "12.5", "7.5", "5", "15", "0", "80"])
/** Keeps a screen with its amounts covered, its windows at a phone's height, and only the invented percents on it. */
const shown = async (page, name, shot) => {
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
    for (const box of document.querySelectorAll("input[inputmode=decimal]")) set(box, "value", box.value.replace(/\d/g, "•"))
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
  await page.evaluate(() => window.amountsBack())
}
const finished = (tutorials) =>
  Object.fromEntries(Object.entries(tutorials).map(([key, { record, ...rest }]) => [key, { ...rest, record: ({ shot, ...tools }) => record({ ...tools, shot: (page, name) => shown(page, name, shot) }) }]))

/** Brings something to `place` of the way down, and lets the page settle. */
const see = async (page, target, place = 0.3) => {
  await scrollTo(target, place)
  await page.waitForTimeout(350)
}
/** The part of a person's page called `name`: "Releases", "Commission Shares". */
const part = (page, name) => page.locator(`section[aria-label="${name}"]`)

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
      action: mine,
      steps: [
        "Open the side menu and press Commission. If you see everyone's page, press My commission at the top.",
        "Look under Commission Shares. Realized lists each SOR with a Contract Date that gives you a share.",
        "Each one shows your role and your percentage. Your amount is on the right.",
        "Press Projected to see the SORs that are not signed yet.",
        "These are estimates. The amount can still move until a release sets it.",
        "The percentages in this video are samples.",
      ],
      lines: [
        { text: "Want to know your commission on each sale? You have your own page for that.", do: [{ show: "home" }] },
        { text: "Open the menu, and tap Commission.", do: [{ tap: "css:.menu-at", then: "menu", on: "menu", how: "side", look: "Commission" }, { tap: "Commission", then: "page", on: "Commission", how: "side" }] },
        { text: "Under Commission Shares, you see each sale that gives you a share.", do: [{ show: "shares", on: "Commission", look: "Commission Shares" }, { ring: "css:.rows-at", on: "sale", pad: 4 }] },
        { text: "Here's your role, and your percentage. It's only a sample. Your amount is on the right.", do: [{ ring: "css:.role-at", on: "role", pad: 6 }, { ring: "css:.amount-at", on: "amount", pad: 6 }] },
        { text: "Tap Projected for the sales that aren't signed yet.", do: [{ tap: "Projected", then: "projected", on: "Projected", look: "Commission Shares" }] },
        { text: "All of these are estimates. A release sets the amount you really get.", pause: 1, do: [{ ring: "An estimate*", on: "estimates", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await fresh()
        const page = await open("ana", "/", "Needs me today")
        await page.waitForTimeout(1200)
        await mark(menu(page), "menu-at")
        await shot(page, "home")
        await menu(page).click()
        await page.waitForTimeout(900)
        await see(page, page.getByText("Commission", { exact: true }).last(), 0.5)
        await shot(page, "menu")
        await page.getByText("Commission", { exact: true }).last().click()
        await page.getByText("Commission Shares").first().waitFor()
        await page.waitForTimeout(1500)
        await shot(page, "page")
        const shares = part(page, "Commission Shares")
        await mark(shares.locator("tbody"), "rows-at")
        await mark(shares.getByText(/^Deal Owner/).first(), "role-at")
        await mark(shares.getByText(/^₱/).first(), "amount-at")
        await see(page, shares.getByText("Commission Shares"), 0.12)
        await shot(page, "shares")
        await shares.getByRole("button", { name: "Projected" }).click()
        await page.waitForTimeout(700)
        await shot(page, "projected")
      },
    },
    "help-commission-how": {
      number: "16.2",
      title: "How does a contract become my commission?",
      level: "basic",
      action: mine,
      steps: [
        "On My commission, press All commissions if you have that button. Then press one of your SORs under SORs.",
        "Start with the contract value. The VAT and the withholding tax come off first.",
        "What is left is the Commissionable Revenue. The pool rate takes a part of it: the Commission Pool.",
        "The departments share the pool. The Sales part is split among the people on that SOR, by their role.",
        "A person who holds a position in another department gets that position's share.",
        "To try your own numbers, open the Formula tab and use Try it. Nothing is saved.",
        "The percentages in this video are samples. Your ERP shows the real ones.",
      ],
      lines: [
        { text: "How does a client's contract turn into your share? The ERP shows you every step.", do: [{ show: "page" }] },
        { text: "Tap All commissions. Then tap one of your sales.", do: [{ tap: "All commissions", then: "list", on: "All", look: "Sample Tower" }, { tap: "Sample Tower", then: "receipt", how: "up", on: "sales" }] },
        { text: "It starts with the contract value. The VAT and the withholding tax come off first.", do: [{ show: "steps", on: "contract", look: "Contract value" }, { ring: ["VAT*", "Withholding*"], on: "VAT", pad: 8 }] },
        { text: "The pool rate takes a part of what's left. That's the Commission Pool.", do: [{ ring: "Pool rate", on: "pool", pad: 8 }, { ring: "css:.pool-at", on: "Commission", pad: 4 }] },
        { text: "The departments share the pool. The Sales part goes to the people on the sale, by their role.", do: [{ show: "people", on: "Sales", look: "Who gets the Sales fund" }, { ring: "css:.people-at", on: "people", pad: 6 }] },
        { text: "The percentages here are only samples. Open yours to see the real ones.", pause: 1, do: [{ wide: true }] },
      ],
      async record({ open, shot }) {
        await fresh()
        const page = await open("ana", "/sors/commission/mine", "Commission Shares")
        await page.waitForTimeout(1200)
        await shot(page, "page")
        await page.getByText("All commissions").click()
        await page.getByText("Sample Tower").first().waitFor()
        await page.waitForTimeout(2500)
        await see(page, page.getByText("Sample Tower").first(), 0.45)
        await shot(page, "list")
        await page.getByText("Sample Tower").first().click()
        await page.waitForTimeout(1500)
        await shot(page, "receipt")
        const receipt = inWindow(page)
        await mark(receipt.getByText("Commission Pool", { exact: true }).last().locator(".."), "pool-at")
        await see(page, receipt.getByText("How the pool is worked out"), 0.03)
        await shot(page, "steps")
        await mark(receipt.getByText("Who gets the Sales fund").locator("xpath=ancestor::section[1]").locator("ul"), "people-at")
        await see(page, receipt.getByText("Who gets the Sales fund"), 0.03)
        await shot(page, "people")
      },
    },
    "help-commission-received": {
      number: "16.3",
      title: "How do I confirm that I got my commission?",
      level: "basic",
      action: mine,
      steps: [
        "When Finance marks a release Released, you get a notice: Commission released. Press it.",
        "Your card opens on My commission, with your SORs, your total and the reference number.",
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
  }),
}
