import { buying } from "../business.mjs"
import { functions } from "../../release-reels/recorder.mjs"
import { at, db, people, rpc, seed } from "../seed.mjs"
import { button, inWindow, paper, picture, scrollTo, withNotice } from "../screen.mjs"

const LIST = "/purchasing/accreditations"
const action = { label: "Open Accreditations", to: LIST }
const HARBOR = "Harbor Rope and Rigging"
const REMARK = "This copy has expired. Please send this year's permit."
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
const save = (app) => rpc("dan", "accreditation_supplier_save", { p_token: app.token, p_details: DETAILS })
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
    await save(app)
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
        .replace(/([€₱$]|PHP|USD)\s?\d[\d,]*(?:\.\d+)?/g, (amount) => amount.replace(/\d/g, "•"))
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
  }),
}
