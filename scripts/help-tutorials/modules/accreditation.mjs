import { buying } from "../business.mjs"
import { functions } from "../../release-reels/recorder.mjs"
import { at, db, people, put, rpc, seed } from "../seed.mjs"
import { hideAmounts, odoo } from "./ipas.mjs"
import { button, inWindow, paper, picture, scrollTo, withNotice } from "../screen.mjs"

const LIST = "/purchasing/accreditations"
const action = { label: "Open Accreditations", to: LIST }
const HARBOR = "Harbor Rope and Rigging"
const REMARK = "The scan is blurry. Please send a clearer copy."
let P

const one = (sql, args) => db(async (c) => (await c.query(sql, args)).rows[0])
/** A day from today, as the ERP keeps it. */
const day = (n) => at(n).slice(0, 10)

/** No invite, one approver, and the same number on the first certificate every time. */
const clean = () =>
  db(async (c) => {
    await c.query(`begin; set local session_replication_role = replica;
      ${["accreditation_paper_files", "accreditation_papers", "accreditation_emails", "accreditation_events", "accreditation_bank_details", "accreditation_upload_tickets", "accreditation_invite_tokens", "accreditations", "accreditation_invites", "accreditation_certificate_counters", "accreditation_rate_limits"].map((t) => `delete from ${t};`).join(" ")}
      delete from approval_answers where approval_id in (select id from approvals where type_key = 'accreditation'); delete from approvals where type_key = 'accreditation';
      delete from ipas_signer_lists where list_key = 'accreditation_approvers'; delete from notifications; commit`)
    await c.query("insert into ipas_signer_lists (list_key, employee_id) values ('accreditation_approvers', $1)", [P.cara])
  })

const DETAILS = {
  registered_name: "Harbor Rope and Rigging Inc.", trade_name: HARBOR, address: "1 Sample Street, Sample City", tin: "000-000-000-000", contact_person: "Mia Sample",
  position: "Sales Manager", phone: "0900 000 0000", email: "mia@demo.local", website: "", line_of_business: "Ropes and rigging",
  bank_name: "Sample Bank", account_name: "Harbor Rope and Rigging Inc.", account_number: "0000 0000 1234",
}
const FILES = [
  [/^DTI/, "sec-registration.pdf"], [/^Mayor/, "mayors-permit.pdf"], [/^Valid ID/, "valid-id.jpg"], [/^Authority/, "authority-letter.pdf"], [/^BIR/, "bir-2303.pdf"], [/^Sample off/, "sample-invoice.pdf"],
  [/^Latest/, "income-tax-return.pdf"], [/^Audited/, "financial-statements.pdf"], [/^Bank/, "bank-certificate.pdf"], [/^Application/, "application-form.pdf"], [/^Company/, "company-profile.pdf"],
  [/^List of prod/, "products.pdf"], [/./, "paper.pdf"],
]
const fileOf = (label) => FILES.find(([name]) => name.test(label))[1]

/** Dan invites a supplier. Gives back what the rest of a film needs. */
const invite = async (name = HARBOR, { email = "papers@demo.local", kind = "supplier", odoo = null } = {}) => {
  const made = await rpc("dan", "accreditation_invite_create", { p_kind: kind, p_company_name: name, p_email: email, p_odoo_supplier_id: odoo })
  return { id: made.accreditation_id, invite: made.invite_id, token: made.token }
}
/** The supplier's files, put where the supplier's own page puts them. `leave` names papers without one. */
const files = async (app, { leave = /^$/, only = /./, dates = 400, uploaded = 0 } = {}) =>
  db(async (c) => {
    const { rows } = await c.query("select id, label, expires from accreditation_papers where accreditation_id = $1 and required and not staff_only order by sort", [app.id])
    for (const p of rows) {
      if (leave.test(p.label) || !only.test(p.label)) continue
      await c.query("update accreditation_paper_files set replaced_at = now() where paper_id = $1 and replaced_at is null", [p.id])
      const name = fileOf(p.label)
      await c.query("insert into accreditation_paper_files (paper_id, path, file_name, mime_type, size_bytes, expiry_date, uploaded_at) values ($1, gen_random_uuid()::text, $2, $3, 184320, $4, $5)", [p.id, name, name.endsWith("jpg") ? "image/jpeg" : "application/pdf", p.expires ? day(dates) : null, at(-uploaded, 10)])
    }
  })
const save = (app, name = HARBOR) => rpc("dan", "accreditation_supplier_save", { p_token: app.token, p_details: name === HARBOR ? DETAILS : { ...DETAILS, registered_name: name, trade_name: name, account_name: name } })
const submit = async (app) => {
  const answer = await rpc("dan", "accreditation_supplier_submit", { p_token: app.token })
  if (!answer.ok) throw new Error(`Submit: ${JSON.stringify(answer)}`)
}
/** Dan checks groups 1 and 3, Ella the tax papers. `declined` names the one that is wrong, `leave` those not checked yet. */
const check = async (app, { declined = /^$/, leave = /^$/, groups = [1, 2, 3] } = {}) => {
  const rows = await db(async (c) => (await c.query("select f.id, p.label, p.group_no from accreditation_paper_files f join accreditation_papers p on p.id = f.paper_id where p.accreditation_id = $1 and f.replaced_at is null and f.verdict is distinct from 'ok' order by p.sort", [app.id])).rows)
  for (const f of rows)
    if (!leave.test(f.label) && groups.includes(f.group_no))
      await rpc(f.group_no === 2 ? "ella" : "dan", "accreditation_set_verdict", { p_file_id: f.id, p_verdict: declined.test(f.label) ? "needs_fix" : "ok", p_note: declined.test(f.label) ? REMARK : null })
}
/** An application moved on to one point: "sent", "checked" or "approved". */
const STEPS = ["draft", "sent", "checked", "approved"]
const application = async (upTo, { name, kind, odoo, dates, ...how } = {}) => {
  const app = await invite(name, { kind, odoo })
  const reached = (step) => STEPS.indexOf(upTo) >= STEPS.indexOf(step)
  if (reached("sent")) {
    await one("update accreditation_invites set first_opened_at = $2 where id = $1 returning id", [app.invite, at(-1, 14)])
    await save(app, name)
    await files(app, { dates })
    await submit(app)
  }
  if (reached("checked")) await check(app, how)
  if (reached("approved")) await approve(app)
  await quiet()
  return app
}
const approve = async (app) => {
  await rpc("cara", "approval_answer", { p_type: "accreditation", p_record: app.id, p_step: "approve", p_answer: "approved", p_reason: null, p_detail: {}, p_seen_state: null })
}
const quiet = () => db((c) => c.query("delete from notifications"))

export async function start() {
  await seed()
  await buying()
  P = await db(people)
  await put("ipas set number = 'TGIPAS_518' where po_number = $1", ["P90501"])
}

const spoken = (text) => text
const line = (text, moves, more = {}) => ({ text, ...(spoken(text) === text ? {} : { say: spoken(text) }), ...more, do: moves })
/** A name of our own for something a recording points at. */
const mark = (target, name) => target.evaluate((el, c) => el.classList.add(c), name)

/** Before a screen is kept: no link and no code of it, a time in the working day, and sheets that keep their height. */
export const tidy = (page) =>
  page.evaluate(() => {
    document.querySelectorAll("input").forEach((el) => {
      if (/accreditation#/.test(el.value)) {
        el.value = "•••••••• / accreditation # ••••••••••••"
        el.setAttribute("value", el.value)
      }
    })
    document.querySelectorAll("[data-slot=drawer-content]").forEach((el) => (el.style.maxHeight = "760px"))
    // The company's own address and e-mail at the foot of the supplier's page
    document.querySelectorAll("main > footer p").forEach((p) => /@|Antipolo/.test(p.textContent) && p.remove())
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const next = node.nodeValue
        .replace(/\b(\d{1,2}):(\d\d)(:\d\d)? ?(AM|PM)/g, (all, h, m, s, half) => {
          const hour = (Number(h) % 12) + (half === "PM" ? 12 : 0)
          return hour >= 8 && hour < 18 ? all : `10:${m}${s ?? ""} AM`
        })
        .replace(/([€₱$]|PHP|USD)\s?\d[\d,]*(?:\.\d+)?|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?/g, (amount) => amount.replace(/\d/g, "•"))
      if (next !== node.nodeValue) node.nodeValue = next
    }
  })
const film = (tutorials) =>
  Object.fromEntries(
    Object.entries(tutorials).map(([id, t]) => [
      id,
      {
        action,
        ...t,
        record: async ({ shot, ...ctx }) => {
          await clean()
          odoo()
          try {
            await t.record({
              ...ctx,
              shot: async (page, name) => {
                await tidy(page)
                const left = await page.evaluate(() => /accreditation#|[0-9a-f]{32}/.test(document.body.innerText + [...document.querySelectorAll("input")].map((el) => el.value).join(" ")))
                if (left) throw new Error(`${name} still shows a link`)
                await shot(page, name)
              },
            })
          } finally {
            delete functions["odoo-po-ipas"]
            await clean()
          }
        },
      },
    ]),
  )

const list = async (open, who = "dan", text = "Invite supplier") => {
  const page = await open(who, LIST, text)
  await page.waitForTimeout(700)
  return page
}
const row = (page, name) => page.getByTestId("accreditation-row").filter({ hasText: name }).first()
/** One application, open on a person's phone. */
const record = async (open, who, app) => {
  const page = await open(who, `${LIST}/${app.id}`, "Company details")
  await page.waitForTimeout(1200)
  if (await bar(page).count()) await mark(bar(page), "movebar")
  return page
}
const bar = (page) => page.getByRole("button", { name: /^(Your|Next) move/ }).first()
const openMoves = async (page) => {
  await bar(page).click()
  await page.locator("[data-slot=drawer-content]").waitFor()
  await page.waitForTimeout(900)
}
/** The supplier's own page, on a phone nobody is signed in on. */
const supplier = async (open, app) => {
  const page = await open(null, `/accreditation#${app.token}`, "Supplier Accreditation")
  await page.waitForTimeout(1200)
  return page
}
const paperRow = (page, label) => page.locator(`[data-testid^="paper-${label}"]`).first()

/** For trying things out: see docs/help-tutorials.md. */
export const kit = { clean, invite, files, save, submit, check, application, approve, quiet, record, list, row, openMoves, supplier, paperRow, bar, start }

export default {
  seed: start,
  tutorials: film({
    "help-invite-supplier": {
      number: "23.1",
      title: "How do I invite a supplier to be accredited?",
      level: "basic",
      steps: [
        "You need Purchasing access. Open Accreditations and press Invite supplier.",
        "Type the company name. If a list opens, press the supplier in it, so the ERP knows it's the same one as in Odoo.",
        "Type their email and pick the kind: Supplier or Construction Supplier.",
        "Press Create invite. The ERP emails them their own link.",
        "The supplier is now in your list as a Draft. It changes when they send their papers.",
      ],
      lines: [
        line("To accredit a supplier, start in Accreditations. Tap Invite supplier.", [{ show: "list" }, { tap: "Invite supplier", then: "form", how: "up", on: "Invite" }]),
        line("Type the company name. Are they already in Odoo? Pick them from the list.", [{ show: "found", on: "Type", look: "css:.name" }, { ring: "css:.options", on: "Pick", pad: 3 }]),
        line("Then type their email, and pick what kind of supplier they are.", [{ show: "filled", on: "Then", look: "css:.email" }, { ring: "css:.email", on: "email", pad: 4 }, { ring: "css:.kind", on: "kind", pad: 4 }]),
        line("Tap Create invite.", [{ tap: "Create invite", then: "made", how: "up", on: "Create" }]),
        line("The ERP emails them a link of their own. They don't need an account.", [{ ring: "css:.said", on: "emails", pad: 5 }]),
        line("They're now in your list, as a Draft, until they send their papers.", [{ show: "listed", how: "down", on: "now", look: "css:.row" }, { ring: "css:.row", on: "Draft", pad: 0 }], { pause: 1 }),
      ],
      async record({ open, shot }) {
        functions["odoo-supplier-search"] = () => ({ success: true, suppliers: [{ id: 990011, name: HARBOR }, { id: 990012, name: "Harbor Paint Supply" }] })
        try {
          await application("sent", { name: "Clearwater Lighting" })
          const page = await list(open)
          await shot(page, "list")
          await button(page, "Invite supplier").click()
          const box = inWindow(page)
          const name = box.getByRole("combobox", { name: "Company name" })
          await name.waitFor()
          await page.waitForTimeout(900)
          await shot(page, "form")
          await name.fill("Harbor")
          await box.getByRole("listbox").waitFor()
          await page.waitForTimeout(400)
          await mark(name.locator("xpath=.."), "name")
          await mark(box.getByRole("listbox"), "options")
          await shot(page, "found")
          await box.getByRole("option", { name: HARBOR }).getByRole("button").dispatchEvent("mousedown")
          const email = box.locator("input[type=email]")
          await email.fill("papers@demo.local")
          await page.evaluate(() => document.activeElement?.blur())
          await mark(email.locator("xpath=ancestor::*[.//label or self::label][1]"), "email")
          await mark(box.getByRole("combobox").last().locator("xpath=ancestor::*[contains(., 'Kind')][1]"), "kind")
          await page.waitForTimeout(400)
          await shot(page, "filled")
          await box.getByRole("button", { name: "Create invite" }).click()
          const said = page.getByText(/^Invite made for/)
          await said.waitFor()
          await page.waitForTimeout(700)
          await mark(said, "said")
          await shot(page, "made")
          await inWindow(page).getByRole("button", { name: "Close" }).last().click()
          await page.waitForTimeout(1500)
          await mark(row(page, HARBOR), "row")
          await shot(page, "listed")
        } finally {
          delete functions["odoo-supplier-search"]
        }
      },
    },
    "help-copy-supplier-link": {
      number: "23.2",
      title: "How do I send a supplier their link myself?",
      level: "basic",
      steps: [
        "In Accreditations, find the supplier and press Copy link.",
        "Paste it into a text, a chat or your own email to the supplier.",
        "You can also open the application and press Copy supplier link.",
        "Send it only to that supplier. Anyone who has the link can fill in their application.",
        "Did it go to the wrong person? Open the application, press the bar at the bottom, then Cancel invite. The link stops working at once, and you can invite the supplier again.",
      ],
      lines: [
        line("The supplier says no email came. You can send them the link yourself.", [{ show: "list", look: "css:.row" }, { ring: "css:.row", on: "send", pad: 0 }]),
        line("Tap Copy link, under their name.", [{ tap: "css:.copy", then: "copied", on: "Copy" }]),
        line("It's copied. Now paste it into a text or a chat to them.", [{ ring: "Supplier link copied", on: "copied", pad: 8 }]),
        line("The link is inside their application, too.", [{ show: "record", how: "side", on: "inside", look: "css:.link" }, { ring: "css:.link", on: "application", pad: 5 }]),
        line("Send it only to that supplier. Anyone with the link can fill in their application.", [{ ring: "css:.code", on: "Anyone", pad: 4 }], { pause: 1 }),
      ],
      async record({ open, shot }) {
        await application("sent", { name: "Clearwater Lighting" })
        const app = await application("draft")
        const page = await list(open)
        await mark(row(page, HARBOR), "row")
        const copy = row(page, HARBOR).getByText("Copy link", { exact: true })
        await mark(copy, "copy")
        await shot(page, "list")
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
        await copy.click()
        await page.getByText("Supplier link copied").waitFor()
        await page.waitForTimeout(500)
        await withNotice(page)
        await shot(page, "copied")
        const his = await record(open, "dan", app)
        await mark(inWindow(his).getByRole("heading", { name: "Supplier link" }).locator("xpath=.."), "link")
        await mark(inWindow(his).getByRole("textbox", { name: "Supplier link" }).locator("xpath=.."), "code")
        await shot(his, "record")
      },
    },
    "help-supplier-sees": {
      number: "23.3",
      title: "What does the supplier see when they open the link?",
      level: "basic",
      steps: [
        "The link opens on any phone or computer. The supplier doesn't need an account.",
        "They fill in their company and bank details, and press Save details. They can come back later with the same link.",
        "For each paper, they press Choose file and add a PDF, JPG or PNG, up to 10 MB. Papers marked Optional can be skipped.",
        "Some papers also ask for their expiry date.",
        "When every required paper is in, they press Submit application. If one is missing, the page says which.",
        "After that, the same link shows how far the application is.",
      ],
      lines: [
        line("The supplier opens the link on their own phone. No account is needed.", [{ person: "Mia, the supplier", on: "supplier" }, { show: "top" }]),
        line("First, they type their company and bank details.", [{ look: "css:.first", on: "First" }, { ring: "css:.first", on: "company", pad: 5 }]),
        line("They can save, and come back later with the same link.", [{ show: "bank", on: "save", look: "css:.save" }, { ring: "css:.save", on: "come", pad: 5 }]),
        line("Then they add a file for each paper. A clear picture is fine.", [{ show: "papers", on: "Then", look: "css:.permit" }, { tap: "css:.choose", then: "added", on: "file", look: "css:.permit" }]),
        line("If the paper expires, they type the date.", [{ ring: "css:.date", on: "date", pad: 5 }]),
        line("When all the papers are in, they tap Submit application.", [{ show: "ready", on: "When", look: "css:.send" }, { tap: "css:.send", then: "sent", on: "Submit" }]),
        line("After that, the same link shows them where it stands.", [{ ring: "css:.steps", on: "where", pad: 6 }], { pause: 1 }),
      ],
      async record({ open, shot }) {
        const app = await application("draft")
        const page = await supplier(open, app)
        await mark(page.locator("main section input").first().locator("xpath=../.."), "first")
        await shot(page, "top")
        await save(app)
        await files(app, { only: /^DTI/ })
        const next = await supplier(open, app)
        const keep = next.getByRole("button", { name: "Save details" })
        await scrollTo(keep, 0.45)
        await mark(keep, "save")
        await shot(next, "bank")
        const permit = paperRow(next, "Mayor")
        await scrollTo(permit, 0.3)
        await mark(permit, "permit")
        await mark(permit.getByText("Choose file"), "choose")
        await shot(next, "papers")
        await files(app, { only: /^Mayor/ })
        await one("update accreditation_paper_files set expiry_date = $1 where file_name = 'mayors-permit.pdf' returning id", [`${new Date().getFullYear() + 1}-12-31`])
        const added = await supplier(open, app)
        const his = paperRow(added, "Mayor")
        await scrollTo(his, 0.3)
        await mark(his, "permit")
        await mark(his.locator("input[type=date]").locator("xpath=ancestor::div[2]"), "date")
        await shot(added, "added")
        await files(app)
        const ready = await supplier(open, app)
        const send = ready.getByRole("button", { name: "Submit application" })
        await scrollTo(ready.locator("[id^=papers-3]"), 0.05)
        await mark(send, "send")
        await shot(ready, "ready")
        await submit(app)
        const sent = await supplier(open, app)
        await mark(sent.getByRole("list", { name: "Progress" }), "steps")
        await shot(sent, "sent")
      },
    },
    "help-check-supplier-papers": {
      number: "23.4",
      title: "How do I check a supplier's papers?",
      level: "everyday",
      steps: [
        "Open the application in Accreditations. Purchasing gets a notice when a supplier submits.",
        "Go down to the papers. Press Open to read each file.",
        "Press Approve if it's right.",
        "If something is wrong, press Decline, type what the supplier should send instead, and press Decline paper.",
        "Purchasing checks the business papers and the company profile. Finance checks the tax and bank papers. A Super Admin can change this in Settings.",
        "Pressed the wrong one? Press Change beside your answer.",
        "When every required paper is approved, the application goes to the approver by itself.",
      ],
      lines: [
        line("A supplier sent their papers. Open the application, and go down to the papers.", [{ show: "top" }, { ring: "Submitted", on: "sent", pad: 5 }, { show: "papers", on: "down", look: "css:.dti" }]),
        line("Tap Open to read the file. Is it right? Tap Approve.", [{ ring: "css:.open", on: "Open", pad: 4 }, { tap: "css:.approve", then: "approved", on: "Approve", look: "css:.dti" }]),
        line("Is something wrong? Tap Decline.", [{ look: "css:.permit", on: "wrong" }, { tap: "css:.decline", then: "typed", on: "Decline", look: "css:.box" }]),
        line("Type what to send instead. The supplier reads this, so make it clear.", [{ ring: "css:.box", on: "Type", pad: 4 }]),
        line("Then tap Decline paper.", [{ tap: "Decline paper", then: "declined", on: "Decline", look: "css:.permit" }]),
        line("Finance checks the tax and bank papers. Purchasing checks the rest.", [{ show: "tax", on: "Finance", look: "css:.tax" }, { ring: "css:.tax", on: "tax", pad: 4 }], { pause: 1 }),
      ],
      async record({ open, shot }) {
        const app = await application("sent")
        const page = await record(open, "dan", app)
        await shot(page, "top")
        const names = async () => {
          await scrollTo(page.getByText("Legal & Business Registration", { exact: true }), 0.12)
          await mark(paperRow(page, "DTI"), "dti")
          await mark(paperRow(page, "Mayor"), "permit")
        }
        await names()
        const dti = paperRow(page, "DTI")
        await mark(dti.getByRole("button", { name: "Open" }), "open")
        await mark(dti.getByRole("button", { name: "Approve" }), "approve")
        await shot(page, "papers")
        await dti.getByRole("button", { name: "Approve" }).click()
        await dti.getByText("Approved", { exact: true }).waitFor()
        await page.waitForTimeout(900)
        await names()
        const permit = paperRow(page, "Mayor")
        await mark(permit.getByRole("button", { name: "Decline" }), "decline")
        await shot(page, "approved")
        await permit.getByRole("button", { name: "Decline" }).click()
        await permit.locator("textarea").fill(REMARK)
        await page.evaluate(() => document.activeElement?.blur())
        await mark(permit.locator("textarea").locator("xpath=.."), "box")
        await scrollTo(permit, 0.15)
        await shot(page, "typed")
        await permit.getByRole("button", { name: "Decline paper" }).click()
        await permit.getByText("Declined", { exact: true }).waitFor()
        await page.waitForTimeout(900)
        await scrollTo(permit, 0.3)
        await shot(page, "declined")
        const tax = page.getByText("Tax & Financial Documents", { exact: true }).first()
        await scrollTo(tax, 0.15)
        await mark(tax.locator("xpath=ancestor::section[1]"), "tax")
        await shot(page, "tax")
      },
    },
    "help-send-back-supplier": {
      number: "23.5",
      title: "A paper is wrong. How do I send the application back?",
      level: "everyday",
      steps: [
        "First check every paper, and decline each one that's wrong, with your remarks.",
        "On a phone, press the bar at the bottom. On a computer, the buttons are on the page.",
        "Press Send back to supplier, then Send back.",
        "The supplier gets an email. Their link now shows only the declined papers, with your remarks.",
        "They replace the files and press Send again. Purchasing gets a notice.",
        "Check only the new files. The papers you approved stay approved.",
      ],
      lines: [
        line("You declined a paper. Now the supplier must send it again.", [{ show: "declined", look: "css:.permit" }, { ring: "css:.permit", on: "declined", pad: 0 }]),
        line("Tap the bar at the bottom, then Send back to supplier.", [{ tap: "css:.movebar", then: "moves", how: "up", on: "bar", look: "css:.back" }, { tap: "css:.back", then: "ask", on: "Send" }]),
        line("Tap Send back.", [{ tap: "css:.yes", then: "returned", on: "Send" }]),
        line("On their link, the supplier sees only that paper, and what to fix.", [{ person: "Mia, the supplier", on: "link" }, { show: "theirs", how: "side", on: "link", look: "css:.fix" }, { ring: "css:.why", on: "fix", pad: 4 }]),
        line("They replace the file, and tap Send again.", [{ show: "fixed", on: "file", look: "css:.fix" }, { tap: "css:.send", then: "again", on: "Send", look: "css:.status" }]),
        line("It comes back to you. Only the new file is left to check.", [{ person: "Dan, Purchasing", on: "back" }, { show: "new", how: "side", on: "back", look: "css:.permit" }, { ring: "css:.permit", on: "new", pad: 0 }], { pause: 1 }),
      ],
      async record({ open, shot }) {
        const app = await application("checked", { declined: /^Mayor/ })
        const page = await record(open, "dan", app)
        const permit = paperRow(page, "Mayor")
        await scrollTo(permit, 0.35)
        await mark(permit, "permit")
        await shot(page, "declined")
        await openMoves(page)
        const back = page.getByRole("button", { name: "Send back to supplier" })
        await mark(back, "back")
        await shot(page, "moves")
        await back.click()
        const yes = page.getByRole("button", { name: "Send back", exact: true })
        await yes.waitFor()
        await page.waitForTimeout(700)
        await mark(yes, "yes")
        await shot(page, "ask")
        await yes.click()
        await page.waitForTimeout(2500)
        await page.getByRole("button", { name: /^Close (Your|Next) move/ }).click()
        await page.waitForTimeout(700)
        await scrollTo(page.getByText("Returned", { exact: true }).first(), 0.2)
        await shot(page, "returned")
        const theirs = await supplier(open, app)
        const fix = paperRow(theirs, "Mayor")
        await scrollTo(fix, 0.3)
        await mark(fix, "fix")
        await mark(fix.getByText("What to fix:").locator("xpath=.."), "why")
        await shot(theirs, "theirs")
        await files(app, { only: /^Mayor/ })
        const fixed = await supplier(open, app)
        await scrollTo(paperRow(fixed, "Mayor"), 0.25)
        await mark(paperRow(fixed, "Mayor"), "fix")
        await mark(fixed.getByRole("button", { name: "Send again" }), "send")
        await shot(fixed, "fixed")
        await fixed.getByRole("button", { name: "Send again" }).click()
        await fixed.getByText(/^We have your application/).waitFor()
        await fixed.waitForTimeout(900)
        await fixed.locator("main").evaluate((el) => (el.scrollTop = 0))
        await mark(fixed.locator("main header h1").locator("xpath=.."), "status")
        await shot(fixed, "again")
        const mine = await record(open, "dan", app)
        await scrollTo(paperRow(mine, "Mayor"), 0.35)
        await mark(paperRow(mine, "Mayor"), "permit")
        await shot(mine, "new")
      },
    },
    "help-approve-supplier": {
      number: "23.6",
      title: "How do I approve a supplier, and print the certificate?",
      level: "everyday",
      steps: [
        "When every required paper is approved, the application goes to For Approval by itself, and the approver is told.",
        "Only the people on the Supplier Accreditation list in Settings, under Approvers, can approve it.",
        "Open the application. On a phone, press the bar at the bottom. Then press Approve.",
        "Reject needs a reason, and the supplier reads it. A rejected supplier needs a new invite to try again.",
        "The certificate gets its number and end date: one year, or sooner if a paper expires first.",
        "To print it, press Print certificate. The supplier can print it from their own link, too.",
      ],
      lines: [
        line("Every required paper is approved. Now the approver decides.", [{ person: "Cara, approver", on: "approver" }, { show: "waiting" }, { ring: "For Approval", on: "approver", pad: 5 }]),
        line("Tap the bar at the bottom, then Approve.", [{ tap: "css:.movebar", then: "moves", how: "up", on: "bar", look: "css:.approve" }, { tap: "css:.approve", then: "approved", how: "down", on: "Approve", look: "css:.chip" }]),
        line("The supplier gets a certificate, with a number and an end date.", [{ ring: "css:.number", on: "number", pad: 4 }, { ring: "css:.until", on: "end", pad: 4 }]),
        line("That's one year, or sooner if a paper expires first.", []),
        line("To print it, tap the bar again, then Print certificate.", [{ tap: "css:.movebar", then: "printing", how: "up", on: "bar", look: "css:.print" }, { tap: "css:.print", then: "paper", how: "up", on: "Print", look: "css:.sheet" }], { pause: 1.8 }),
        line("The supplier can print it, too, from their own link.", [{ person: "Mia, the supplier", on: "supplier" }, { show: "theirs", how: "side", on: "supplier", look: "css:.print" }, { ring: "css:.print", on: "print", pad: 5 }], { pause: 1 }),
      ],
      async record({ open, shot }) {
        const app = await application("checked")
        const page = await record(open, "cara", app)
        await shot(page, "waiting")
        await openMoves(page)
        const yes = page.getByRole("button", { name: "Approve", exact: true }).last()
        await mark(yes, "approve")
        await shot(page, "moves")
        await yes.click()
        await page.getByText(/^SA-/).first().waitFor()
        await page.waitForTimeout(6500)
        await page.getByRole("button", { name: /^Close (Your|Next) move/ }).click()
        await page.waitForTimeout(900)
        await mark(bar(page), "movebar")
        await mark(page.getByText("Approved", { exact: true }).first(), "chip")
        await mark(page.getByText(/^SA-/).first().locator("xpath=.."), "number")
        await mark(page.getByText("Valid until", { exact: true }).first().locator("xpath=.."), "until")
        await shot(page, "approved")
        await openMoves(page)
        const print = page.getByRole("button", { name: "Print certificate" })
        await scrollTo(print, 0.5)
        await mark(print, "print")
        await shot(page, "printing")
        const popup = page.waitForEvent("popup")
        await print.click()
        const printed = await popup
        await printed.waitForTimeout(3000)
        const html = (await printed.content()).replace("</head>", "<style>body{zoom:.87}</style></head>")
        await shot(await paper(page, html, { x: 0, y: 0, width: 980, height: 690 }, { sheet: [20, 20, 940, 650] }), "paper")
        const theirs = await supplier(open, app)
        const own = theirs.getByRole("button", { name: "Print certificate" })
        await mark(own, "print")
        await shot(theirs, "theirs")
      },
    },
    "help-invite-many-suppliers": {
      number: "23.7",
      title: "How do I invite many suppliers at once?",
      level: "everyday",
      steps: [
        "In Accreditations, press Batch invite.",
        "The list shows the suppliers on your IPAS who haven't been invited yet.",
        "Tick each one you want. Type their email and pick their kind.",
        "Press the Invite button at the bottom. It says how many you ticked, and stays grey until each one has an email.",
        "Each supplier gets their own link by email. A supplier who isn't on any IPAS yet is invited one by one, with Invite supplier.",
      ],
      lines: [
        line("You have many suppliers to invite. Tap Batch invite.", [{ show: "list" }, { tap: "Batch invite", then: "empty", how: "up", on: "Batch" }]),
        line("These are the suppliers on your IPAS that nobody has invited yet.", [{ ring: "css:.all", on: "suppliers", pad: 4 }]),
        line("Tick the ones you want, and type an email for each.", [{ show: "one", on: "Tick" }, { ring: "css:.tick", on: "ones", pad: 5 }, { show: "both", on: "type" }, { ring: "css:.mail", on: "email", pad: 4 }]),
        line("Pick their kind, too.", [{ ring: "css:.kind", on: "kind", pad: 4 }]),
        line("Then tap Invite. The button says how many.", [{ ring: "css:.go", on: "Then", pad: 5 }, { tap: "css:.go", then: "done", on: "many" }]),
        line("Each one gets a link of their own, and they're all in your list.", [{ ring: "css:.said", on: "link", pad: 5 }, { show: "after", how: "down", on: "all" }], { pause: 1 }),
      ],
      async record({ open, shot }) {
        const page = await list(open)
        await shot(page, "list")
        await button(page, "Batch invite").click()
        const box = inWindow(page)
        await box.locator("li").first().waitFor()
        await page.waitForTimeout(900)
        await mark(box.locator("ul").first(), "all")
        await shot(page, "empty")
        const rows = box.locator("ul").first().locator(":scope > li")
        await rows.nth(0).getByRole("checkbox").click()
        await mark(rows.nth(0).getByRole("checkbox"), "tick")
        await shot(page, "one")
        await rows.nth(1).getByRole("checkbox").click()
        await rows.nth(0).locator("input[type=email]").fill("sales@demo.local")
        await rows.nth(1).locator("input[type=email]").fill("office@demo.local")
        await page.evaluate(() => document.activeElement?.blur())
        await mark(rows.nth(0).locator("input[type=email]").locator("xpath=.."), "mail")
        await mark(rows.nth(0).getByRole("combobox"), "kind")
        const go = box.getByRole("button", { name: /^Invite 2 suppliers/ })
        await mark(go, "go")
        await shot(page, "both")
        await go.click()
        const said = page.getByText(/invites made/)
        await said.waitFor()
        await page.waitForTimeout(700)
        await mark(said, "said")
        await shot(page, "done")
        await inWindow(page).getByRole("button", { name: "Close" }).last().click()
        await page.waitForTimeout(1500)
        await shot(page, "after")
      },
    },
    "help-not-accredited": {
      number: "23.8",
      title: "The supplier isn't accredited. Can I still buy from them?",
      level: "tricky",
      steps: [
        "Yes. On an IPAS, the Accreditation tag is a warning only. It doesn't stop the order, the payment or the delivery.",
        "Accredited means the supplier's papers are approved and still good. Expired means they ran out.",
        "To fix Not accredited, invite the supplier in Accreditations. Pick their name from the Odoo list, so the ERP knows it's the same supplier.",
        "Already invited, but the tag still says Not accredited? The papers may not be approved yet, or the application isn't linked to Odoo.",
        "To link it, open the application, press the bar at the bottom, then Link Odoo supplier.",
        "An IPAS with no supplier from Odoo shows no tag.",
      ],
      lines: [
        line("This IPAS says Not accredited. Can you still buy from them? Yes, you can.", [{ show: "ipas" }, { ring: "css:.pill", on: "accredited", pad: 5 }]),
        line("It's only a warning. The ERP doesn't stop the order or the payment.", []),
        line("But their papers should be checked. So invite them in Accreditations.", [{ show: "list", how: "side", on: "invite" }, { ring: "Invite supplier", on: "Accreditations", pad: 5 }]),
        line("Did you invite them already? Then link the application to Odoo.", [{ show: "app", how: "side", on: "already" }, { ring: "css:.odoo", on: "link", pad: 4 }]),
        line("Tap the bar at the bottom, then Link Odoo supplier.", [{ tap: "css:.movebar", then: "moves", how: "up", on: "bar", look: "css:.connect" }, { ring: "css:.connect", on: "Link", pad: 5 }]),
        line("Once their papers are approved, the IPAS says Accredited.", [{ show: "good", how: "side", on: "Once" }, { ring: "css:.pill", on: "Accredited", pad: 5 }], { pause: 1 }),
      ],
      async record({ open, shot }) {
        const { id, supplier: from } = await one("select id, odoo_copy->'supplier' as supplier from ipas where po_number = 'P90501'")
        // Not on the list yet when the film starts
        const page = await list(open)
        await shot(page, "list")
        const ipas = async (state) => {
          const page = await open("dan", `/purchasing/ipas/${id}`, "P90501")
          const pill = page.getByText(state, { exact: true }).first()
          await pill.waitFor()
          await page.waitForTimeout(1500)
          await mark(pill.locator("xpath=ancestor-or-self::*[contains(., 'Accreditation')][1]"), "pill")
          await hideAmounts(page)
          return page
        }
        await shot(await ipas("Not accredited"), "ipas")
        const app = await application("sent", { name: from.name })
        const theirs = await record(open, "dan", app)
        await mark(theirs.getByText("New supplier", { exact: true }).locator("xpath=.."), "odoo")
        await shot(theirs, "app")
        await openMoves(theirs)
        await mark(theirs.getByRole("button", { name: "Link Odoo supplier" }), "connect")
        await shot(theirs, "moves")
        await rpc("dan", "accreditation_set_odoo_supplier", { p_invite_id: app.invite, p_odoo_supplier_id: from.id, p_supplier_name: from.name })
        await check(app)
        await approve(app)
        await shot(await ipas("Accredited"), "good")
      },
    },
    "help-renew-accreditation": {
      number: "23.9",
      title: "An accreditation expired. How does the supplier renew it?",
      level: "tricky",
      steps: [
        "An accreditation runs for one year, or until a paper that has an expiry date runs out. The ERP emails the supplier 30 days before, and again when it expires.",
        "The supplier opens the same link as before. It asks only for the papers that ran out.",
        "They add the new file, type its expiry date, and press Send for renewal.",
        "Did they lose the link? Press Copy link beside them in Accreditations, and send it again.",
        "The application goes to Under Review. Check the new file, and the approver approves it as before.",
        "The certificate keeps its number and gets a new end date.",
      ],
      lines: [
        line("An accreditation lasts one year, or less if a paper expires first.", [{ show: "expired" }, { ring: "Expired", on: "expires", pad: 5 }]),
        line("The ERP emails the supplier thirty days before, and when it ends.", []),
        line("They open the same link as before. It asks only for the paper that ran out.", [{ person: "Mia, the supplier", on: "They" }, { show: "theirs", how: "side", on: "They" }, { look: "css:.permit", on: "only" }, { ring: "css:.permit", on: "paper", pad: 0 }]),
        line("They add the new one, type its date, and tap Send for renewal.", [{ show: "renewed", on: "new", look: "css:.permit" }, { ring: "css:.date", on: "date", pad: 5 }, { tap: "css:.send", then: "again", on: "Send", look: "css:.status" }]),
        line("Then you check that paper, and the approver approves it again.", [{ person: "Dan, Purchasing", on: "you" }, { show: "back", how: "side", on: "you", look: "css:.permit" }, { ring: "css:.permit", on: "paper", pad: 0 }]),
        line("The certificate keeps its number, with a new end date.", [{ show: "good", on: "certificate", look: "css:.number" }, { ring: "css:.number", on: "number", pad: 4 }, { ring: "css:.until", on: "end", pad: 4 }], { pause: 1 }),
      ],
      async record({ open, shot }) {
        const app = await application("approved")
        await one("update accreditation_invites set created_at = $2, first_opened_at = $3 where id = $1 returning id", [app.invite, at(-206, 10), at(-205, 10)])
        await one("update accreditation_paper_files f set verdict_at = $2, uploaded_at = $3 from accreditation_papers p where p.id = f.paper_id and p.accreditation_id = $1 returning f.id", [app.id, at(-201, 10), at(-204, 10)])
        await one("update accreditations set valid_until = $2, approved_on = $3 where id = $1 returning id", [app.id, day(-1), day(-200)])
        await one("update accreditation_paper_files f set expiry_date = $2 from accreditation_papers p where p.id = f.paper_id and p.accreditation_id = $1 and p.label like 'Mayor%' returning f.id", [app.id, day(-1)])
        await one("select accreditation_daily()")
        const page = await record(open, "dan", app)
        await shot(page, "expired")
        const theirs = await supplier(open, app)
        await mark(paperRow(theirs, "Mayor"), "permit")
        await shot(theirs, "theirs")
        await files(app, { only: /^Mayor/, dates: 365 })
        const next = await supplier(open, app)
        const permit = paperRow(next, "Mayor")
        await scrollTo(permit, 0.2)
        await mark(permit, "permit")
        await mark(permit.locator("input[type=date]").locator("xpath=ancestor::div[2]"), "date")
        const send = next.getByRole("button", { name: "Send for renewal" })
        await mark(send, "send")
        await shot(next, "renewed")
        await send.click()
        await next.getByText(/^We have your application/).waitFor()
        await next.waitForTimeout(900)
        await next.locator("main").evaluate((el) => (el.scrollTop = 0))
        await mark(next.locator("main header h1").locator("xpath=.."), "status")
        await shot(next, "again")
        const back = await record(open, "dan", app)
        await scrollTo(paperRow(back, "Mayor"), 0.35)
        await mark(paperRow(back, "Mayor"), "permit")
        await shot(back, "back")
        await check(app)
        await approve(app)
        const good = await record(open, "dan", app)
        await mark(good.getByText(/^SA-/).first().locator("xpath=.."), "number")
        await mark(good.getByText("Valid until", { exact: true }).first().locator("xpath=.."), "until")
        await shot(good, "good")
      },
    },
    "help-supplier-no-reply": {
      number: "23.10",
      title: "The supplier hasn't replied. What can I do?",
      level: "tricky",
      steps: [
        "Look at First opened in the list. Never opened means they haven't opened the link yet.",
        "Open the application, press the bar at the bottom, then Resend email. If it says an email is already waiting, give it a few minutes.",
        "Still nothing? Check the email address on the application, or press Copy link and send it to them yourself.",
        "Is the email address wrong? Press Cancel invite, and invite them again with the right one.",
        "An application you sent back shows No reply for 60 days when the supplier hasn't sent it again by then.",
        "Nothing closes by itself. It stays open until you act.",
      ],
      lines: [
        line("Has the supplier been quiet? First, see if they opened the link.", [{ show: "list", look: "css:.row" }, { ring: "css:.opened", on: "opened", pad: 5 }]),
        line("Never opened? Open the application, and tap the bar at the bottom.", [{ tap: "css:.name", then: "record", how: "side", on: "Open" }, { tap: "css:.movebar", then: "moves", how: "up", on: "bar", look: "css:.again" }]),
        line("Tap Resend email.", [{ tap: "css:.again", then: "sent", on: "Resend" }]),
        line("Or copy the link, and send it to them yourself.", [{ show: "link", how: "down", on: "copy", look: "css:.copy" }, { ring: "css:.copy", on: "link", pad: 5 }]),
        line("Did you send their papers back? After sixty days, the ERP says there's no reply.", [{ show: "list", how: "side", on: "back" }, { look: "css:.quiet", on: "sixty" }, { ring: "css:.flag", on: "no", pad: 5 }]),
        line("It never closes by itself. So call them, or cancel the invite.", [], { pause: 1 }),
      ],
      async record({ open, shot }) {
        const quietOne = await application("checked", { name: "Clearwater Lighting", declined: /^Mayor/ })
        await rpc("dan", "accreditation_send_back", { p_id: quietOne.id })
        await one("update accreditations set returned_at = $2, submitted_at = $3 where id = $1 returning id", [quietOne.id, at(-62, 10), at(-66, 10)])
        await one("update accreditation_invites set created_at = $2, first_opened_at = $3 where id = $1 returning id", [quietOne.invite, at(-70, 10), at(-68, 10)])
        const app = await application("draft")
        await one("update accreditation_invites set created_at = $2 where id = $1 returning id", [app.invite, at(-6, 10)])
        await one("update accreditation_emails set status = 'sent', created_at = $2 where accreditation_id = $1 returning id", [app.id, at(-6, 10)])
        const page = await list(open)
        const his = row(page, HARBOR)
        await mark(his, "row")
        await mark(his.getByText(HARBOR), "name")
        await mark(his.getByText("Never opened"), "opened")
        await mark(row(page, "Clearwater"), "quiet")
        await mark(page.getByText("No reply for 60 days").first(), "flag")
        await shot(page, "list")
        const mine = await record(open, "dan", app)
        await shot(mine, "record")
        await openMoves(mine)
        const again = mine.getByRole("button", { name: "Resend email" })
        await mark(again, "again")
        await shot(mine, "moves")
        await again.click()
        await mine.getByText("Invite email queued").waitFor()
        await mine.waitForTimeout(500)
        await withNotice(mine)
        await shot(mine, "sent")
        await mine.waitForTimeout(6000)
        await mine.getByRole("button", { name: /^Close (Your|Next) move/ }).click()
        await mine.waitForTimeout(900)
        await mark(mine.getByRole("button", { name: "Copy supplier link" }), "copy")
        await shot(mine, "link")
      },
    },
    "help-no-approver": {
      number: "23.11",
      title: "Every paper is approved, but nobody can approve the supplier. Why?",
      level: "tricky",
      steps: [
        "Open the application and press the bar at the bottom. If it says No approver is set, nobody is on the approver list yet.",
        "Ask a Super Admin to open Settings, then Approvers.",
        "Under Supplier Accreditation, they press Add person and pick a name. It's saved right away.",
        "The new approver can approve it now. Tell them, since the notice went out before they were on the list.",
        "You don't need to send the papers again.",
      ],
      lines: [
        line("All the papers are approved, but the supplier is still waiting for approval.", [{ show: "record" }, { ring: "For Approval", on: "waiting", pad: 5 }]),
        line("Tap the bar at the bottom. It tells you why. No approver is set.", [{ tap: "css:.movebar", then: "moves", how: "up", on: "bar", look: "css:.why" }, { ring: "css:.why", on: "why", pad: 5 }]),
        line("A Super Admin can fix this. In Settings, open Approvers.", [{ person: "Ivy, Super Admin", on: "Admin" }, { show: "lists", how: "side", on: "Admin", look: "css:.box" }, { ring: "css:.box", on: "Approvers", pad: 5 }]),
        line("Under Supplier Accreditation, tap Add person, and pick a name.", [{ tap: "css:.add", then: "names", on: "Add", look: "css:.cara" }, { tap: "css:.cara", then: "added", on: "name", look: "css:.box" }]),
        line("Now that person can approve the supplier. Let them know it's waiting.", [{ person: "Cara, approver", on: "person" }, { show: "hers", how: "side", on: "person", look: "css:.approve" }, { ring: "css:.approve", on: "approve", pad: 5 }], { pause: 1 }),
      ],
      async record({ open, shot }) {
        await db((c) => c.query("delete from ipas_signer_lists where list_key = 'accreditation_approvers'"))
        const app = await application("checked")
        const page = await record(open, "dan", app)
        await shot(page, "record")
        await openMoves(page)
        await mark(page.getByText(/^No approver is set/), "why")
        await shot(page, "moves")
        const hers = await open("ivy", "/settings?tab=approvers", "Heads and HR")
        const box = hers.getByTestId("approver-list-accreditation_approvers")
        await scrollTo(box, 0.3)
        await mark(box, "box")
        await mark(box.getByText("Add person"), "add")
        await shot(hers, "lists")
        await box.getByText("Add person").click()
        await hers.waitForTimeout(700)
        const cara = hers.getByText("Cara Demo", { exact: true }).last()
        await mark(cara, "cara")
        await shot(hers, "names")
        await cara.click()
        await hers.getByText("List saved.").waitFor()
        await hers.waitForTimeout(6500)
        await mark(box, "box")
        await shot(hers, "added")
        const approver = await record(open, "cara", app)
        await openMoves(approver)
        await mark(approver.getByRole("button", { name: "Approve", exact: true }).last(), "approve")
        await shot(approver, "hers")
      },
    },
  }),
}
