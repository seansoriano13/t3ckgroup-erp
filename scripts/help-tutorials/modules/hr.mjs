import { CAST, demoEmail } from "../../release-reels/cast.mjs"
import { functions } from "../../release-reels/recorder.mjs"
import { inWindow, scrollTo, withNotice } from "../screen.mjs"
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

/** The form HR files with, open on Leave. */
const fileFor = async (page, name) => {
  await page.getByRole("button", { name: "File for Employee" }).click()
  await page.getByText("Date worked").waitFor()
  await page.waitForTimeout(500)
  await inWindow(page).getByText("Leave", { exact: true }).last().click()
  await page.waitForTimeout(400)
  if (!name) return
  await page.getByText("Select employee...").click()
  await page.getByRole("option", { name }).click()
  await page.getByText(/^Available:/).waitFor()
  await page.waitForTimeout(500)
}
const pickCategory = async (page, name) => {
  await page.getByText("Select category...").click()
  await page.waitForTimeout(300)
  await page.getByRole("option", { name }).click()
}
/** A recording leaves the paper in the Document Center's preview out, so a picture of it stands in its place. */
const previewShown = async (page) => {
  const frame = page.locator("iframe").first()
  const data = (await frame.screenshot({ type: "jpeg", quality: 80 })).toString("base64")
  await frame.evaluate((el, picture) => {
    const { width, height } = el.getBoundingClientRect()
    const shown = document.createElement("div")
    shown.style.cssText = `width:${width}px;height:${height}px`
    shown.attachShadow({ mode: "open" }).innerHTML = `<img src="data:image/jpeg;base64,${picture}" style="width:100%;display:block">`
    el.style.display = "none"
    el.after(shown)
  }, data)
  await page.waitForTimeout(300)
}
/** A plain working day before today, `n` weeks ago at most. */
const before = (n) => [n, n + 1, n + 2].find((d) => ![0, 3, 6].includes(new Date(`${at(-d).slice(0, 10)}T12:00:00+08:00`).getUTCDay()))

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
        { text: "Then their access. Switch on only what their work needs.", do: [{ show: "rights", on: "access", look: ["System Access Rights", "Access to the SOR Register"] }] },
        { text: "Tap Add Employee. The ERP shows their first password only once.", do: [{ tap: "Add Employee", then: "added", how: "down", on: "Add", look: "Nina Demo" }] },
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
          await form.getByText("Access to the SOR Register").click()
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
        await page.getByText("Leo Demo").first().click()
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
    "help-file-for-someone": {
      number: "25.4",
      title: "How do I file time off for an employee?",
      level: "everyday",
      cover: 3,
      action: timeOff,
      steps: [
        "On Time Off & Overtime, press File for Employee. On a phone, the button says File.",
        "Pick the kind: Overtime, Offset, Leave or Undertime. Then choose the employee.",
        "The form shows the hours they have left, and picks their department head by itself. You can change the head.",
        "Fill in the rest and press the File button at the bottom.",
        "Their department head answers first, then HR approves it, like any other request.",
      ],
      lines: [
        { text: "Someone can't file their own leave? HR can file it for them.", do: [{ show: "page" }] },
        { text: "Tap File, then choose Leave.", do: [{ tap: "css:.file", then: "leave", how: "up", on: "File" }, { ring: "Leave", on: "Leave", pad: 5 }] },
        { text: "Choose the employee.", do: [{ tap: "Select employee...", then: "names", on: "Choose" }] },
        { text: "The ERP shows the hours they have left, and picks their department head.", do: [{ show: "chosen" }, { ring: "Available:*", on: "hours", pad: 8 }, { ring: ["Department head*", "Auto-routed*"], on: "head", pad: 6 }] },
        { text: "Fill in the rest: the category, the date, and the reason.", do: [{ show: "filled", on: "category", look: ["Category*", "Leave date*"] }, { look: ["Leave date*", "Reason*"], on: "reason" }] },
        { text: "Tap File leave. The department head answers first, then HR.", pause: 1, do: [{ tap: "File leave", then: "filed", how: "down", on: "File" }] },
      ],
      async record({ open, shot }) {
        await noRequests()
        const page = await open("finn", "/hr/offsets", "Everyone’s in")
        await page.waitForTimeout(1200)
        await mark(page.getByRole("button", { name: "File for Employee" }), "file")
        await shot(page, "page")
        await fileFor(page)
        await shot(page, "leave")
        await page.getByText("Select employee...").click()
        await page.waitForTimeout(500)
        await shot(page, "names")
        await page.getByRole("option", { name: "Ben Demo" }).click()
        await page.getByText(/^Available:/).waitFor()
        await page.waitForTimeout(600)
        await shot(page, "chosen")
        await pickCategory(page, /Vacation/)
        await inWindow(page).locator("input[type=date]").first().fill(at(workday(3)).slice(0, 10))
        await page.getByPlaceholder("Reason for taking leave").fill("Family matter in the province")
        await page.waitForTimeout(500)
        await scrollTo(inWindow(page).getByText(/^Pay/).first(), 0.1)
        await shot(page, "filled")
        await page.getByRole("button", { name: "File leave" }).click()
        await page.getByText(/application submitted/).waitFor()
        await page.waitForTimeout(500)
        await withNotice(page)
        await shot(page, "filed")
      },
    },
    "help-record-absence": {
      number: "25.5",
      title: "Someone was absent. How does HR record it?",
      level: "everyday",
      cover: 3,
      action: timeOff,
      steps: [
        "On Time Off & Overtime, press File for Employee, then Leave, and choose the employee.",
        "Press Without pay (LWOP). LWOP means leave without pay.",
        "Pick the day they were absent, the category and the reason.",
        "Tick Record as absent (already approved). It's then approved right away, with no department head to ask.",
        "Press File leave. The employee gets a notice, and it shows in Request History.",
      ],
      lines: [
        { text: "Was someone absent, with no leave filed? HR can record it as leave without pay.", do: [{ show: "page" }] },
        { text: "Tap File, then Leave, and choose the employee.", do: [{ tap: "css:.file", then: "chosen", how: "up", on: "File" }, { ring: "Ben Demo", on: "employee", pad: 6 }] },
        { text: "Tap Without pay, and pick the day they were absent.", do: [{ tap: "Without pay (LWOP)", then: "without", on: "Without" }, { show: "day", on: "day", look: "Leave date*" }] },
        { text: "Now tick Record as absent. It's approved right away, and no head has to answer.", do: [{ tap: "Record as absent*", then: "ticked", on: "Record" }, { ring: "Record as absent*", on: "approved", pad: 8 }] },
        { text: "Type the reason, and tap File leave.", do: [{ show: "ready", on: "reason", look: "Reason*" }, { tap: "File leave", then: "filed", how: "down", on: "File" }] },
        { text: "It's now in Request History, and the employee gets a notice.", pause: 1, do: [{ show: "record", how: "side", on: "History", look: "Ben Demo" }, { show: "bell", how: "side", on: "notice", look: "LWOP Recorded" }] },
      ],
      async record({ open, shot }) {
        await noRequests()
        const page = await open("finn", "/hr/offsets", "Everyone’s in")
        await page.waitForTimeout(1200)
        await mark(page.getByRole("button", { name: "File for Employee" }), "file")
        await shot(page, "page")
        await fileFor(page, "Ben Demo")
        await shot(page, "chosen")
        await page.getByText("Without pay (LWOP)").click()
        await page.waitForTimeout(500)
        await shot(page, "without")
        await inWindow(page).locator("input[type=date]").first().fill(at(-before(4)).slice(0, 10))
        await pickCategory(page, /Emergency/)
        await page.waitForTimeout(400)
        await scrollTo(inWindow(page).getByText(/^Leave date/i).first(), 0.13)
        await shot(page, "day")
        await page.getByText("Record as absent (already approved)").click()
        await page.waitForTimeout(500)
        await shot(page, "ticked")
        await page.getByPlaceholder("Reason for taking leave").fill("Did not come to work and did not call")
        await page.waitForTimeout(300)
        await shot(page, "ready")
        await page.getByRole("button", { name: "File leave" }).click()
        await page.getByText(/recorded as approved/).waitFor()
        await page.waitForTimeout(500)
        await withNotice(page)
        await shot(page, "filed")
        await page.waitForTimeout(1500)
        await views(page, "Request History")
        await page.getByText("Recorded by HR").first().click()
        await page.waitForTimeout(1200)
        await shot(page, "record")
        const ben = await open("ben", "/offsets", "File Time Off")
        await ben.locator("header").getByRole("button", { name: /notification/i }).first().click()
        await ben.getByText("LWOP Recorded").first().waitFor()
        await ben.waitForTimeout(700)
        await shot(ben, "bell")
      },
    },
    "help-print-many-forms": {
      number: "25.6",
      title: "How do I print many leave forms at once?",
      level: "everyday",
      cover: 3,
      action: timeOff,
      steps: [
        "On Time Off & Overtime, open Document Center. It lists the approved requests of the month you choose.",
        "Step 1: tick each form you want to print.",
        "Step 2: set the order. Four forms fit on one sheet. Drag a form by its dots to move it.",
        "Step 3: check the paper, then press Print. For a file, choose Save as PDF in the print window.",
        "A printed form then says Already printed. You can still print it again.",
      ],
      lines: [
        { text: "You can print many leave and overtime forms in one go.", do: [{ show: "page" }] },
        { text: "Open this list, and choose Document Center.", do: [{ tap: "css:.views", then: "menu", on: "Open", look: "Calendar" }, { tap: "Document Center", then: "center", on: "Document" }] },
        { text: "First, tick the forms you want. Only approved ones are here.", do: [{ tap: "css:.tick", then: "ticked", on: "tick", look: ["Ana Demo", "Leo Demo"] }] },
        { text: "Next is the order. Four forms fit on one sheet, and you can drag them.", do: [{ show: "order", on: "order", look: "css:.order" }, { ring: "css:.tray", on: "drag", pad: 5 }] },
        { text: "Then check the paper, and tap Print.", do: [{ show: "check", on: "check", look: "css:.check" }, { tap: "Print", on: "Print" }] },
        { text: "Each form then says Already printed, so you know it's done.", pause: 1, do: [{ show: "printed", how: "down", on: "form", look: ["Ana Demo", "Leo Demo"] }, { ring: "first:Already printed", on: "Already", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await noRequests()
        await leave("ana", { day: -before(5) })
        await leave("ben", { day: -before(6), head: "cara", reason: "Trip to the province" })
        await leave("leo", { day: -before(7), head: "cara", reason: "Dentist" })
        await put("sil_leaves set status = 'APPROVED', head_status = 'APPROVED'", [])
        await inTheMorning()
        const page = await open("finn", "/hr/offsets", "Everyone’s in")
        await page.waitForTimeout(1200)
        await mark(page.getByRole("combobox").first(), "views")
        await shot(page, "page")
        await views(page)
        await shot(page, "menu")
        await page.getByRole("option", { name: "Document Center" }).click()
        await page.getByText("Leo Demo").first().waitFor()
        await page.waitForTimeout(700)
        await mark(page.getByRole("checkbox").first(), "tick")
        await shot(page, "center")
        for (const i of [0, 1, 2]) await page.getByRole("checkbox").nth(i).click()
        await page.waitForTimeout(3000)
        await shot(page, "ticked")
        await scrollTo(page.getByText("Set the order"), 0.12)
        await mark(page.locator("ol").last(), "tray")
        await mark(page.getByText("Set the order"), "order")
        await shot(page, "order")
        await mark(page.getByText("Check and print"), "check")
        await scrollTo(page.getByText("Check and print"), 0.25)
        await previewShown(page)
        await shot(page, "check")
        await page.getByRole("button", { name: "Print", exact: true }).click()
        await page.waitForTimeout(4000)
        await page.bringToFront()
        await scrollTo(page.getByText("Choose records"), 0.15)
        await page.getByText("Already printed").first().waitFor()
        await page.waitForTimeout(500)
        await shot(page, "printed")
      },
    },
    "help-hr-categories": {
      number: "25.7",
      title: "How do I add a task or leave category?",
      level: "everyday",
      cover: 2,
      action: employees,
      steps: [
        "For tasks: in HR Management, open Categories Config and press Add Category.",
        "Type a short Category ID and a description, and set the department. You can't change the ID later.",
        "For leave: go to Settings, then HR & Schedule. Type the name under Leave categories and press Add.",
        "A leave category you don't need? Press Deactivate. People can't choose it for new leave, and you can press Reactivate later.",
        "A task category can be deleted only when no task uses it.",
      ],
      lines: [
        { text: "People pick a category when they log a task or file a leave. HR keeps both lists.", do: [{ show: "page" }] },
        { text: "For tasks, open this list, and choose Categories Config.", do: [{ tap: "css:.views", then: "menu", on: "Open", look: "Employees" }, { tap: "Categories Config", then: "tasks", on: "Categories" }] },
        { text: "Tap Add Category. Give it a short ID, a description, and a department.", do: [{ tap: "Add Category", then: "new", how: "up", on: "Add" }, { show: "typed", on: "ID" }] },
        { text: "For leave, go to Settings, then HR and Schedule.", do: [{ show: "settings", how: "side", on: "Settings" }, { ring: "css:.views", on: "HR", pad: 5 }] },
        { text: "Type the name of the new category, and tap Add.", do: [{ show: "name", on: "name", look: "css:.leavename" }, { tap: "css:.addleave", then: "added", on: "Add", look: "Study Leave" }] },
        { text: "Don't need one anymore? Tap Deactivate, and no one can choose it.", pause: 1, do: [{ ring: "css:.off", on: "Deactivate", pad: 5 }] },
      ],
      async record({ open, shot }) {
        const clean = () => remove("hr_leave_categories where label = 'Study Leave'").then(() => remove("categories where category_id = 'S-SITE'"))
        await clean()
        const page = await open("finn", "/hr/management", "Ana Demo")
        await page.waitForTimeout(800)
        await mark(page.getByRole("combobox").first(), "views")
        await shot(page, "page")
        await views(page)
        await shot(page, "menu")
        await page.getByRole("option", { name: "Categories Config" }).click()
        await page.getByText("S-VISIT").waitFor()
        await page.waitForTimeout(700)
        await shot(page, "tasks")
        await page.getByRole("button", { name: /Add Category/ }).first().click()
        await page.waitForTimeout(900)
        await shot(page, "new")
        const form = inWindow(page)
        await form.locator("input").nth(0).fill("S-SITE")
        await form.locator("input").nth(1).fill("Site inspection")
        await form.getByText("Set Department").click()
        await page.getByRole("button", { name: "OPERATIONS", exact: true }).last().click()
        await page.waitForTimeout(500)
        await shot(page, "typed")
        await form.getByRole("button", { name: "Add Category" }).last().click()
        await page.waitForTimeout(1500)
        const settings = await open("finn", "/settings?tab=hr", "Sick Leave")
        await settings.waitForTimeout(900)
        await mark(settings.getByRole("combobox").first(), "views")
        await shot(settings, "settings")
        const name = settings.getByPlaceholder("New category name...")
        await mark(name, "leavename")
        await name.fill("Study Leave")
        await mark(settings.locator("form").getByRole("button", { name: /Add/ }).first(), "addleave")
        await settings.waitForTimeout(300)
        await shot(settings, "name")
        await settings.locator("form").getByRole("button", { name: /Add/ }).first().click()
        await settings.getByText("Study Leave").waitFor()
        await settings.waitForTimeout(900)
        await scrollTo(settings.getByText("Study Leave"), 0.55)
        await mark(settings.getByText("Study Leave").locator("xpath=following::button[contains(., 'Deactivate')][1]"), "off")
        await shot(settings, "added")
        await clean()
      },
    },
    "help-holiday-list": {
      number: "25.8",
      title: "How do I add a company holiday?",
      level: "everyday",
      cover: 2,
      action: { label: "Open HR & Schedule", to: "/settings?tab=hr" },
      steps: [
        "Go to Settings, then HR & Schedule, and find Holidays. Choose the year at the top of the list.",
        "Type the date and the name, and choose the kind.",
        "Is it for one city or province only? Type it under Place.",
        "Press Add. It shows on everyone's Calendar.",
        "Leave filed over several days skips it. A special working day, or one with a place, is shown but not skipped.",
      ],
      lines: [
        { text: "The company's holiday list is in Settings, under HR and Schedule.", do: [{ show: "list" }, { ring: "Holidays", on: "holiday", pad: 8 }] },
        { text: "When someone files a week of leave, the ERP skips these days, so no hours are used.", do: [{ show: "days", on: "skips", look: ["Fri, Jan 1", "Christmas*"] }] },
        { text: "To add one, type the date and the name.", do: [{ show: "typed", on: "type", look: ["css:.date", "css:.name"] }] },
        { text: "Choose the kind. If it's only for one place, type the place, too.", do: [{ ring: "css:.kind", on: "kind", pad: 5 }, { ring: "css:.place", on: "place", pad: 5 }] },
        { text: "Tap Add. It's now on the list, and on everyone's Calendar.", do: [{ tap: "css:.add", then: "added", on: "Tap", look: "Sample Company Day" }, { ring: "css:.new", on: "list", pad: 5 }] },
      ],
      async record({ open, shot }) {
        const clean = () => remove("company_holidays where name = 'Sample Company Day'")
        await clean()
        const page = await open("finn", "/settings?tab=hr", "Sick Leave")
        await page.getByPlaceholder("Holiday name").waitFor()
        await page.waitForTimeout(700)
        const title = page.getByText("Holidays", { exact: true }).last()
        await scrollTo(title, 0.15)
        await shot(page, "list")
        await scrollTo(page.getByText("New Year's Day"), 0.2)
        await shot(page, "days")
        await scrollTo(title, 0.1)
        const date = page.getByLabel("Holiday date")
        await date.fill(`${Number(at(0).slice(0, 4)) + 1}-01-11`)
        await page.getByPlaceholder("Holiday name").fill("Sample Company Day")
        await mark(date, "date")
        await mark(page.getByPlaceholder("Holiday name"), "name")
        await mark(page.getByLabel("Kind of holiday"), "kind")
        await mark(page.getByPlaceholder("Place (optional)"), "place")
        const add = page.locator("form").last().getByRole("button", { name: /Add/ })
        await mark(add, "add")
        await page.waitForTimeout(300)
        await shot(page, "typed")
        await add.click()
        await page.getByText("Sample Company Day").waitFor()
        await page.waitForTimeout(900)
        await mark(page.getByText("Sample Company Day").locator("xpath=ancestor::li"), "new")
        await shot(page, "added")
        await clean()
      },
    },
    "help-work-week": {
      number: "25.9",
      title: "How do I set work hours and meal breaks?",
      level: "everyday",
      cover: 2,
      action: { label: "Open HR & Schedule", to: "/settings?tab=hr" },
      steps: [
        "Go to Settings, then HR & Schedule.",
        "Under Meal Break, switch a meal on or off, and set its hour. HR and Super Admins can change this.",
        "Working week is just below it. Only a Super Admin sees it.",
        "Type a day's start and end time, or switch off a day nobody works. It saves by itself.",
        "Leave forms fill in these hours. Requests that are already filed don't change.",
      ],
      lines: [
        { text: "Leave forms fill in your normal work hours. They come from Settings, under HR and Schedule.", do: [{ show: "week" }] },
        { text: "Working week has the start and end of each day. Only a Super Admin can see it.", do: [{ ring: "css:.monday", on: "start", pad: 2 }] },
        { text: "Type a new time, and it saves by itself.", do: [{ show: "changed", on: "saves" }, { ring: "css:.monday", on: "saves", pad: 2 }] },
        { text: "Above it is Meal Break. When it's on, one hour comes off a leave that covers the whole meal hour.", do: [{ show: "meal", on: "Above", look: "Meal Break" }, { ring: "css:.lunch", on: "one", pad: 2 }] },
        { text: "Your change counts from now on. Requests that are already filed stay the same.", pause: 1, do: [{ wide: true, on: "Requests" }] },
      ],
      async record({ open, shot }) {
        const hours = (await db((client) => client.query("select * from public.hr_day_shift_config where weekday = 1"))).rows[0]
        try {
          const page = await open("ivy", "/settings?tab=hr", "Working week")
          await page.getByText("Monday").waitFor()
          await page.waitForTimeout(900)
          const row = page.getByText("Monday", { exact: true }).locator("xpath=../..")
          await mark(row, "monday")
          await scrollTo(page.getByText("Working week", { exact: true }).first(), 0.2)
          await shot(page, "week")
          await page.getByLabel("Monday end time").fill("17:30")
          await page.getByLabel("Monday end time").blur()
          await page.getByText("Working week updated.").waitFor()
          await page.waitForTimeout(700)
          await mark(page.getByText("Monday", { exact: true }).locator("xpath=../.."), "monday")
          await shot(page, "changed")
          await mark(page.getByText("Lunch", { exact: true }).locator("xpath=ancestor::li"), "lunch")
          await scrollTo(page.getByText("Meal Break", { exact: true }).first(), 0.2)
          await shot(page, "meal")
        } finally {
          await put("hr_day_shift_config set end_time = $1 where weekday = 1", [hours.end_time])
        }
      },
    },
  },
}
