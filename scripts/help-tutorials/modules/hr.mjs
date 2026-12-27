import { CAST, demoEmail } from "../../release-reels/cast.mjs"
import { functions } from "../../release-reels/recorder.mjs"
import { inWindow, scrollTo } from "../screen.mjs"
import { approveLeave, at, db, leave, noRequests, put, remove, seed, workday } from "../seed.mjs"

const employees = { label: "Open HR Management", to: "/hr/management" }
const timeOff = { label: "Open Time Off & Overtime", to: "/hr/offsets" }
const NINA = "nina@demo.local"

/** The made-up new employee leaves again, and everyone has the job, status and menu they started with. */
export const asBefore = async () => {
  await remove("employees where email = $1", [NINA])
  await db(async (client) => {
    await client.query("set session_replication_role = replica")
    for (const [who, person] of Object.entries(CAST))
      await client.query("update public.employees set role = $2, is_head = $3, employment_status = 'Regular', hidden_nav_keys = '{}', sil_hours_balance = $4, offset_hours_balance = $5 where email = $1", [demoEmail(who), person.role, Boolean(person.head), person.sil, person.offset ?? 0])
  })
}
/** Answers given at night were given in the morning. */
const inTheMorning = () => put("sil_leaves set employee_signature_timestamp = $1, head_decided_at = $2, hr_signature_timestamp = case when status = 'APPROVED' then $3::timestamptz end, hr_processed_at = case when status = 'APPROVED' then $3::timestamptz end", [at(-1, 9, 5), at(-1, 9, 40), at(-1, 10, 15)])
/** Gives something a name for `css:.name`. */
const mark = (locator, name) => locator.evaluate((el, n) => el.classList.add(n), name)
const field = (page, label) => inWindow(page).getByText(label, { exact: true }).first()
/** The list that switches between Pending, Calendar and the others, on a phone. */
const views = async (page, name) => {
  await page.getByRole("combobox").first().click()
  await page.waitForTimeout(500)
  if (!name) return
  await page.getByRole("option", { name }).click()
  await page.waitForTimeout(1300)
}

export default {
  async seed() {
    await seed()
    await noRequests()
    await asBefore()
  },
  tutorials: {
    "help-add-employee": {
      number: "25.1",
      title: "How do I add a new employee?",
      level: "basic",
      cover: 3,
      action: employees,
      steps: [
        "In HR Management, press Add Employee.",
        "Type the full name and the email they will sign in with. Both are required.",
        "Add the job title, department, company and employment status. Choosing Regular adds leave hours by itself, so check the SIL number.",
        "Under System Access Rights, switch on only what they need. A right with a lock is one you can't give.",
        "Press Add Employee. Their first password shows once. Copy it before you close it, and give it only to them.",
      ],
      lines: [
        { text: "Is someone new starting? Add them in HR Management.", do: [{ show: "page" }] },
        { text: "Tap Add Employee.", do: [{ tap: "first:Add Employee", then: "form", how: "up", on: "Add" }] },
        { text: "Type their full name, the email they'll sign in with, and their job.", do: [{ show: "who", on: "name", look: ["Full Name*", "Job Role*"] }, { ring: "css:input[type=email]", on: "email", pad: 5 }] },
        { text: "Choose their department and employment status.", do: [{ show: "work", on: "department", look: ["Department", "Employment Status"] }] },
        { text: "Then their access. Switch on only what their work needs.", do: [{ show: "rights", on: "access", look: ["System Access Rights", "Sales"] }] },
        { text: "Tap Add Employee. The ERP shows their first password only once.", do: [{ tap: "Add Employee", then: "added", how: "down", on: "Add" }] },
        { text: "So copy it right away, and give it only to them.", pause: 1.2, do: [{ rows: [["First password", "Shown once, right after you add them"], ["Copy it", "Before you close the message"], ["Give it to them", "And to no one else"]], on: "copy" }] },
      ],
      async record({ open, shot }) {
        await asBefore()
        functions["manage-employee-password"] = () => ({ success: true, password: "(hidden)" })
        try {
          const page = await open("finn", "/hr/management", "Ana Demo")
          await page.waitForTimeout(800)
          await shot(page, "page")
          await page.getByRole("button", { name: /Add Employee/ }).first().click()
          await page.getByText("System Access Rights").waitFor()
          await page.waitForTimeout(800)
          await shot(page, "form")
          const form = inWindow(page)
          await form.getByPlaceholder("Employee Full Name").fill("Nina Demo")
          await form.locator("input[type=email]").fill(NINA)
          await form.getByPlaceholder("e.g. Marketing Assistant").fill("SALES ASSISTANT")
          await shot(page, "who")
          await form.getByText("Set Department").click()
          await page.getByRole("button", { name: "SALES", exact: true }).last().click()
          await form.getByText("-- Select Status --").click()
          await page.getByRole("button", { name: "Probationary" }).last().click()
          await page.waitForTimeout(500)
          await scrollTo(field(page, "Department"), 0.1)
          await page.waitForTimeout(300)
          await shot(page, "work")
          await scrollTo(field(page, "System Access Rights"), 0.03)
          await form.getByText("Sales", { exact: true }).last().click()
          await page.waitForTimeout(500)
          await shot(page, "rights")
          await form.getByRole("button", { name: "Add Employee" }).last().click()
          await page.getByText("Nina Demo", { exact: true }).last().waitFor()
          await page.waitForTimeout(1500)
          await scrollTo(page.getByText("Nina Demo", { exact: true }).last(), 0.5)
          await page.waitForTimeout(300)
          await shot(page, "added")
        } finally {
          delete functions["manage-employee-password"]
          await asBefore()
        }
      },
    },
    "help-change-employee": {
      number: "25.2",
      title: "How do I find someone and change their details?",
      level: "basic",
      cover: 3,
      action: employees,
      steps: [
        "In HR Management, type a name or an email in the search box.",
        "Or press Filters, to see one department, role or status.",
        "Press the person's card. Their details open.",
        "Change what you need, then press Update Employee.",
      ],
      lines: [
        { text: "Did someone get a new job title? You can change it in HR Management.", do: [{ show: "page" }] },
        { text: "Type their name in the search box.", do: [{ show: "found", on: "name" }, { ring: "css:input[placeholder*='Search by name']", on: "search", pad: 5 }] },
        { text: "You can also use Filters, to see just one department.", do: [{ ring: "Filters", on: "Filters", pad: 5 }] },
        { text: "Tap the person, and their details open.", do: [{ tap: "Leo Demo", then: "form", how: "up", on: "Tap" }] },
        { text: "Change what you need. Here, it's the job title.", do: [{ show: "changed", on: "Here" }, { ring: "css:.job", on: "job", pad: 5 }] },
        { text: "Then tap Update Employee, and it's saved.", pause: 1, do: [{ tap: "Update Employee", then: "done", how: "down", on: "Update", look: "Leo Demo" }] },
      ],
      async record({ open, shot }) {
        await asBefore()
        const page = await open("finn", "/hr/management", "Ana Demo")
        await page.waitForTimeout(800)
        await shot(page, "page")
        await page.getByPlaceholder("Search by name or email").first().fill("Leo")
        await page.waitForTimeout(900)
        await shot(page, "found")
        await page.getByText("leo@demo.local").first().click()
        await page.getByText("System Access Rights").waitFor()
        await page.waitForTimeout(800)
        await shot(page, "form")
        const job = inWindow(page).getByPlaceholder("e.g. Marketing Assistant")
        await job.fill("SENIOR TECHNICIAN")
        await mark(job, "job")
        await shot(page, "changed")
        await inWindow(page).getByRole("button", { name: "Update Employee" }).click()
        await page.getByText("SENIOR TECHNICIAN").last().waitFor()
        await page.waitForTimeout(1200)
        await shot(page, "done")
        await asBefore()
      },
    },
    "help-time-off-page": {
      number: "25.3",
      title: "How do I read the Time Off & Overtime page?",
      level: "basic",
      cover: 2,
      action: timeOff,
      steps: [
        "Pending is what waits for HR. A request comes here after the department head approves it.",
        "Press a request to read it. Decline and Approve are at the bottom.",
        "The button at the top says how many are out today. Press it for the names, today and tomorrow.",
        "Press the list at the top to switch to Calendar, Request History, Document Center or Employee Balances.",
        "Employee Balances shows each person's Offset and SIL hours. Press a person for more.",
      ],
      lines: [
        { text: "This page has everyone's time off and overtime.", do: [{ show: "page" }] },
        { text: "Pending is what waits for HR. The department head already approved these.", do: [{ ring: "css:.request", on: "waits", pad: 6 }] },
        { text: "Tap one to read it. The buttons to answer are at the bottom.", do: [{ tap: "Ana Demo", then: "request", how: "side", on: "Tap" }, { ring: ["Decline", "Approve 8 hrs"], on: "buttons", pad: 6 }] },
        { text: "Who is out today? Tap here for the names.", do: [{ show: "page", how: "side", on: "Who" }, { tap: "1 out today", then: "out", how: "up", on: "Tap", look: "Out today" }] },
        { text: "Need the leave balances? Open this list, and choose Employee Balances.", do: [{ show: "page", how: "down", on: "Need" }, { tap: "css:.views", then: "menu", on: "Open", look: "Calendar" }, { tap: "Employee Balances", then: "balances", on: "Employee" }] },
        { text: "Here is what each person has left, in hours.", pause: 1, do: [{ ring: "css:.ben", on: "each", pad: 4 }] },
      ],
      async record({ open, shot }) {
        await noRequests()
        await leave("ben", { day: 0, head: "cara" })
        await approveLeave(open, "Ben Demo", ["cara", "finn"])
        await leave("ana", { day: workday(2), reason: "Trip to the province" })
        await approveLeave(open, "Ana Demo", ["hugo"])
        await inTheMorning()
        const page = await open("finn", "/hr/offsets", "1 out today")
        await page.getByText("Ana Demo").first().waitFor()
        await page.waitForTimeout(800)
        await mark(page.getByRole("combobox").first(), "views")
        await mark(page.getByText("Ana Demo").first().locator("xpath=ancestor::tr"), "request")
        await shot(page, "page")
        await page.getByText("Ana Demo").first().click()
        await page.getByText("Approve 8 hrs").waitFor()
        await page.waitForTimeout(700)
        await shot(page, "request")
        await page.keyboard.press("Escape")
        await page.waitForTimeout(700)
        await page.getByText("1 out today").first().click()
        await page.waitForTimeout(900)
        await shot(page, "out")
        await page.keyboard.press("Escape")
        await page.waitForTimeout(700)
        await views(page)
        await shot(page, "menu")
        await page.getByRole("option", { name: "Employee Balances" }).click()
        await page.waitForTimeout(1300)
        await mark(page.getByText("Ben Demo").first().locator("xpath=ancestor::tr"), "ben")
        await shot(page, "balances")
      },
    },
  },
}
