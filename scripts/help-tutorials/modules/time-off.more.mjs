import { inWindow, paper, scrollTo, withNotice } from "../screen.mjs"
import { approveLeave, as, at, db, leave, noRequests, people, put, seed, workday } from "../seed.mjs"
import { fileLeave, printedForm, SLIP } from "./profile.more.mjs"
import { category, openForm, times } from "./time-off.mjs"

const action = { label: "Open My Requests", to: "/offsets" }
const day = (days) => at(days).slice(0, 10)
const SOON = workday(1)
/** A working day a few days ago. */
const LATELY = [4, 5, 6].find((n) => ![0, 6].includes(new Date(`${day(-n)}T12:00:00+08:00`).getUTCDay()))
const YEAR = Number(day(0).slice(0, 4)) + 1

/** My Requests of one person, with the form open on one kind. */
const form = async (open, who, kind) => {
  const page = await open(who, "/offsets", "File Time Off")
  await openForm(page, kind)
  return page
}
const reason = async (page, placeholder, words) => {
  await page.getByPlaceholder(placeholder).fill(words)
  await scrollTo(page.getByPlaceholder(placeholder), 0.5)
}
/** The open form at its top, so nothing stands half under its tabs. */
const toTop = async (page) => {
  await scrollTo(inWindow(page).getByText("Undertime", { exact: true }).first(), 1)
  await page.waitForTimeout(200)
}
const press = (page, name) => inWindow(page).getByRole("button", { name }).last().click()
/** The first request on the page, on the screen. */
const show = async (page, words, share = 0.45) => {
  await page.getByText(words).first().waitFor()
  await page.waitForTimeout(700)
  await scrollTo(page.getByText(words).first(), share)
}

export default {
  async seed() {
    await seed()
    await noRequests()
  },
  tutorials: {
    "help-file-offset": {
      number: "5.6",
      title: "How do I use my overtime hours as time off?",
      level: "everyday",
      action,
      steps: [
        "First, HR must have saved your overtime as Offset hours. Available shows how many you have.",
        "In File Time Off, press Offset.",
        "Pick the date, and the start and end time. You can use only part of a day.",
        "Type your reason and press File Offset.",
        "The hours come off when HR approves it.",
      ],
      lines: [
        { text: "You worked overtime, and HR saved it as hours off. Now you can use them.", do: [{ show: "page" }] },
        { text: "Tap File Time Off, then Offset.", do: [{ tap: "first:File Time Off / Overtime", then: "first", how: "up", on: "Tap" }, { tap: "Offset", then: "offset", on: "Offset" }] },
        { text: "Available shows the hours you have saved.", do: [{ ring: "Available:*", on: "hours", pad: 8 }] },
        { text: "Pick the day, and the times you'll be away. It can be just an afternoon.", do: [{ show: "times", on: "day", look: "Offset date*" }, { ring: "Derived:*", on: "afternoon", pad: 8 }] },
        { text: "Type your reason, and tap File Offset.", do: [{ show: "reason", on: "reason", look: "Reason*" }, { tap: "File Offset", then: "filed", how: "down", on: "File" }] },
        { text: "Your head answers first, then HR. The hours come off when HR approves.", pause: 1, do: [{ ring: "Waiting on*", on: "head", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await noRequests()
        const page = await open("ben", "/offsets", "File Time Off")
        await shot(page, "page")
        await openForm(page)
        await shot(page, "first")
        await inWindow(page).getByText("Offset", { exact: true }).last().click()
        await shot(page, "offset")
        await page.locator("input[type=date]").fill(day(SOON))
        await times(page, "14:30", "17:30")
        await shot(page, "times")
        await reason(page, "Reason for the Offset", "Bank errand")
        await shot(page, "reason")
        await press(page, /File Offset/i)
        await page.waitForTimeout(6500)
        await show(page, /waiting on/i)
        await shot(page, "filed")
      },
    },
    "help-file-undertime": {
      number: "5.7",
      title: "How do I file undertime?",
      level: "everyday",
      action,
      steps: [
        "In File Time Off, press Undertime.",
        "Pick the date. Your usual schedule fills itself in under Original Work Schedule.",
        "Under Actual Work Schedule, type when you really came in and left.",
        "The ERP counts the hours you missed.",
        "Type the purpose and press File undertime.",
      ],
      lines: [
        { text: "Did you come in late, or leave early? File it as undertime.", do: [{ show: "form" }] },
        { text: "Pick the date. Your usual hours fill themselves in.", do: [{ show: "date", on: "date", look: "Original work schedule" }, { ring: "Original work schedule", on: "hours", up: 1, pad: 6 }] },
        { text: "Below that, type when you really came in, and when you left.", do: [{ show: "actual", on: "type", look: "Actual work schedule" }, { ring: "Actual work schedule", on: "really", up: 1, pad: 6 }] },
        { text: "The ERP counts the hours you missed.", do: [{ ring: "Derived shortfall*", on: "missed", pad: 8 }] },
        { text: "Type why, and tap File undertime.", do: [{ show: "why", on: "why", look: "Purpose*" }, { tap: "File undertime", then: "filed", how: "down", on: "File", look: "Waiting on*" }] },
        { text: "It doesn't use your leave hours.", pause: 1, do: [{ ring: "Waiting on*", on: "leave", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await noRequests()
        const page = await form(open, "ana", "Undertime")
        await shot(page, "form")
        await page.locator("input[type=date]").fill(day(-LATELY))
        await page.waitForTimeout(400)
        await shot(page, "date")
        const time = page.locator("input[type=time]")
        await time.nth(2).fill("08:30")
        await time.nth(3).fill("15:30")
        await scrollTo(page.getByText(/^Derived shortfall/), 0.6)
        await shot(page, "actual")
        await reason(page, "Purpose of the undertime", "Picked up my child from school")
        await shot(page, "why")
        await press(page, /File undertime/i)
        await page.waitForTimeout(6500)
        await show(page, /waiting on/i)
        await shot(page, "filed")
      },
    },
    "help-leave-balance": {
      number: "5.8",
      title: "How many leave hours do I have left?",
      level: "everyday",
      action,
      steps: [
        "Your balances are at the top of My Requests: SIL and Offset, in hours.",
        "It's in hours, not days. When you file, the form counts how many hours your leave uses.",
        "The number goes down when HR approves a request, not when you file it.",
        "In the form, Available is your balance minus what is still waiting for an answer.",
      ],
      lines: [
        { text: "How much leave do you have left? It's at the top of My Requests.", do: [{ show: "page" }, { ring: "css:dl[data-balances]", on: "top", pad: 8 }] },
        { text: "SIL is your paid leave. Offset is overtime that HR saved for you.", do: [{ ring: "css:dl[data-balances]", on: "SIL", pad: 8 }] },
        { text: "It's in hours, not days. The form counts how many your leave uses.", do: [] },
        { text: "This number goes down when HR approves your request, not when you file it.", do: [] },
        { text: "So look in the form, too. Available already takes off what's still waiting.", pause: 1, do: [{ show: "form", how: "up", on: "form" }, { ring: "Available:*", on: "Available", pad: 8 }] },
      ],
      async record({ open, shot }) {
        await noRequests()
        await leave("ana", { day: workday(2) })
        const page = await open("ana", "/offsets", "File Time Off")
        await page.waitForTimeout(1200)
        await page.locator("dl[aria-label=Balances]").evaluate((el) => (el.dataset.balances = ""))
        await shot(page, "page")
        await openForm(page, "Leave")
        await page.getByText(/already committed/).waitFor()
        await shot(page, "form")
      },
    },
    "help-medical-certificate": {
      number: "5.9",
      title: "Who can open my medical certificate?",
      level: "everyday",
      action,
      steps: [
        "In the leave form, go down to Supporting Files and attach your certificate. A photo or a PDF is fine.",
        "Up to 5 files, 10 MB each.",
        "Only you, the head you sent the request to, and HR can open it. A Super Admin can too.",
        "Other people see that you're away, not the file.",
      ],
      lines: [
        { text: "You were sick, and you have a medical certificate. Attach it to your leave.", do: [{ show: "form" }] },
        { text: "Go down to Supporting Files, and tap here. A photo is fine.", do: [{ show: "files", on: "Supporting", look: "Supporting files" }, { ring: "css:.attach-here", on: "here", pad: 6 }] },
        { text: "It goes with your request when you tap File leave.", do: [{ show: "added", on: "request" }] },
        { text: "Who can open it? You, the head you sent it to, and HR. Your coworkers can't.", do: [{ rows: [["You", "It's your request"], ["Your head", "The one you picked"], ["HR", "They check it"], ["Your coworkers", "They can't"]], says: ["You", "head", "HR", "coworkers"] }], pause: 1 },
      ],
      async record({ open, shot }) {
        await noRequests()
        const page = await form(open, "ana", "Leave")
        await category(page, "Sick Leave")
        await page.locator("input[type=date]").fill(day(-LATELY))
        await shot(page, "form")
        await page.getByPlaceholder("Reason for taking leave").fill("Fever")
        const input = page.locator("[role=dialog] input[type=file]").first()
        await input.evaluate((el) => el.closest("label, div")?.classList.add("attach-here"))
        await scrollTo(page.getByText(/^supporting files$/i).last(), 0.35)
        await shot(page, "files")
        await input.setInputFiles({ name: "medical-certificate.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF") })
        await page.waitForTimeout(800)
        await scrollTo(page.getByText("medical-certificate.pdf").last(), 0.5)
        await shot(page, "added")
      },
    },
    "help-printed-form": {
      number: "5.10",
      title: "How do I check a printed leave form?",
      level: "everyday",
      cover: 1,
      action,
      steps: [
        "HR prints the form after it's approved. It has your signature, your head's and HR's.",
        "Point your phone's camera at the QR code on the paper, and open the page it finds.",
        "The page shows what the ERP has: the name, the date and the total hours, and if the signatures match. For a leave of several days, it shows the first day only.",
        "Without the paper: in My Requests, press the shield on your request to open the same page.",
      ],
      lines: [
        { text: "After your leave is approved, HR can print the form.", do: [{ show: "paper" }] },
        { text: "It has a QR code. Point your phone's camera at it.", do: [{ ring: "css:.qr", on: "code", pad: 4 }] },
        { text: "It opens this page. Here the ERP says if the signatures are real.", do: [{ show: "verify", how: "up", on: "opens" }, { ring: ["Valid Employee*", "Valid HR*"], on: "signatures", pad: 8 }] },
        { text: "Compare the name, the date, and the hours with the paper.", do: [{ ring: ["Ana Demo", "Total Hours"], on: "name", up: 1, pad: 6 }] },
        { text: "No paper with you? Tap the shield in My Requests. It's the same page.", pause: 1, do: [{ show: "mine", how: "side", on: "shield" }, { ring: "css:a:has(.lucide-shield-check)", on: "shield", pad: 4 }] },
      ],
      async record({ open, shot, db }) {
        await noRequests()
        const page = await open("ana", "/offsets", "File Time Off")
        await fileLeave(page, day(workday(2)))
        await approveLeave(open, "Ana Demo")
        await put("sil_leaves set employee_signature_timestamp = $1, head_decided_at = $2, hr_signature_timestamp = $3, hr_processed_at = $3", [at(0, 9, 5), at(0, 9, 40), at(0, 10, 15)])
        const { page: hr, html } = await printedForm(open, "Ana Demo")
        await shot(await paper(hr, html, SLIP, { qr: [105, 451, 46, 46] }), "paper")
        const token = (await db((client) => client.query("select verification_token as token from public.sil_leaves limit 1"))).rows[0].token
        const verify = await open("ana", `/verify/${token}`, "Leave Record")
        await verify.waitForTimeout(1000)
        await shot(verify, "verify")
        const mine = await open("ana", "/offsets", "File Time Off")
        await mine.locator("a:has(.lucide-shield-check)").first().waitFor()
        await scrollTo(mine.locator("a:has(.lucide-shield-check)").first(), 0.6)
        await shot(mine, "mine")
      },
    },
    "help-withdraw-request": {
      number: "5.11",
      title: "How do I take back a request?",
      level: "everyday",
      action,
      steps: [
        "In My Requests, find the request. While it's waiting for an answer, it has a trash can.",
        "Press it, then Withdraw request.",
        "Its hours are free again for another request.",
        "This can't be undone. If you change your mind, file a new one.",
      ],
      lines: [
        { text: "Your plans changed, and you don't need the day off anymore.", do: [{ show: "list" }] },
        { text: "In My Requests, find it, and tap the trash can.", do: [{ tap: "css:button:has(> .lucide-trash-2)", then: "sure", on: "trash", look: "Withdraw SIL Request" }] },
        { text: "It asks if you're sure. Tap Withdraw request.", do: [{ tap: "Withdraw request", then: "gone", on: "request" }] },
        { text: "It's withdrawn, and its hours are free to use again.", do: [{ ring: "Withdrawn", on: "withdrawn", pad: 6 }] },
        { text: "Changed your mind again? File a new one.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await noRequests()
        await leave("ana", { day: SOON })
        const page = await open("ana", "/offsets", "File Time Off")
        const bin = page.getByRole("button", { name: "Withdraw Request" }).first()
        await bin.waitFor()
        await scrollTo(bin, 0.6)
        await shot(page, "list")
        await bin.click()
        await page.waitForTimeout(700)
        await withNotice(page)
        await shot(page, "sure")
        await page.getByText("Withdraw request", { exact: true }).last().click()
        await page.waitForTimeout(6500)
        await show(page, "Withdrawn", 0.6)
        await shot(page, "gone")
      },
    },
    "help-not-enough-hours": {
      number: "5.12",
      title: "Why does it say I don't have enough hours?",
      level: "tricky",
      action,
      steps: [
        "Requests that are still waiting for an answer already hold their hours.",
        "In the form, Available is what is left after those. It says how many hours are committed.",
        "Don't need the other request? Withdraw it, and its hours are free again.",
        "Or file fewer hours, or choose Without pay (LWOP).",
        "If your head declined a request, it no longer holds hours.",
      ],
      lines: [
        { text: "The form says you don't have enough hours, and File leave is gray.", do: [{ show: "gray" }, { ring: "You have*", on: "enough", pad: 6 }, { ring: "File leave", on: "gray", pad: 4 }] },
        { text: "Look at Available. Some of your hours are already in another request.", do: [{ ring: "Available:*", on: "Available", pad: 8 }] },
        { text: "Nobody has answered that one yet, but its hours are kept for it.", do: [] },
        { text: "Don't need it? Withdraw it in My Requests, and the hours come back.", do: [{ show: "list", how: "side", on: "Withdraw" }, { ring: "css:button:has(> .lucide-trash-2)", on: "Requests", pad: 6 }] },
        { text: "Or file a shorter leave, or one without pay.", pause: 1, do: [{ show: "gray", how: "side", on: "shorter" }, { ring: "Without pay (LWOP)", on: "without", pad: 4 }] },
      ],
      async record({ open, shot }) {
        await noRequests()
        await put("employees set sil_hours_balance = 12 where name = 'Ana Demo'")
        await leave("ana", { day: workday(3), reason: "Year-end errand" })
        const page = await form(open, "ana", "Leave")
        await category(page, "Vacation Leave")
        await page.locator("input[type=date]").fill(day(SOON))
        await times(page, "08:30", "17:30")
        await page.waitForTimeout(500)
        await shot(page, "gray")
        const mine = await open("ana", "/offsets", "File Time Off")
        const bin = mine.getByRole("button", { name: "Withdraw Request" }).first()
        await bin.waitFor()
        await scrollTo(bin, 0.6)
        await shot(mine, "list")
      },
    },
    "help-lunch-hour": {
      number: "5.13",
      title: "Why is one hour missing from my leave?",
      level: "tricky",
      action,
      steps: [
        "When your times cover the whole lunch hour, 12 to 1, the ERP takes that hour out.",
        "So 8:30 to 5:30 is nine hours on the clock, and eight hours of leave.",
        "A morning or an afternoon alone has no lunch in it, so nothing is taken out.",
        "It's the same for leave, Offset, undertime and overtime.",
      ],
      lines: [
        { text: "You filed from 8:30 to 5:30. That's nine hours, but the ERP says eight.", do: [{ show: "day" }, { ring: "Derived:*", on: "eight", pad: 8 }] },
        { text: "The missing hour is your lunch. You don't use leave for it.", do: [] },
        { text: "It comes off only when your times cover all of lunch, from twelve to one.", do: [{ rows: [["8:30 to 5:30", "Covers lunch: 8 hours"], ["1:00 to 5:30", "After lunch: 4.5 hours"]], says: ["covers", "twelve"] }] },
        { text: "So when you're away only in the afternoon, nothing is taken out.", pause: 1, do: [{ show: "half", on: "So" }, { ring: "Derived:*", on: "nothing", pad: 8 }] },
      ],
      async record({ open, shot }) {
        await noRequests()
        const page = await form(open, "ana", "Leave")
        await category(page, "Vacation Leave")
        await page.locator("input[type=date]").fill(day(SOON))
        await times(page, "08:30", "17:30")
        await toTop(page)
        await shot(page, "day")
        await times(page, "13:00", "17:30")
        await toTop(page)
        await shot(page, "half")
      },
    },
    "help-range-day-out": {
      number: "5.14",
      title: "Can I take one day out of a long leave?",
      level: "tricky",
      action,
      steps: [
        "Before you file: in the list of days, press the X beside a day you'll work. It moves to Removed.",
        "Took out the wrong one? Press it under Removed, and it comes back.",
        "To be away for only part of a day, change its hours in the box.",
        "Already filed? You can't change one day. Withdraw the request and file it again.",
      ],
      lines: [
        { text: "You're away from Tuesday to Friday, but you'll work on Wednesday.", do: [{ show: "days" }] },
        { text: "In the list of days, tap the X beside it.", do: [{ tap: "css:button.wednesday", then: "removed", on: "X" }] },
        { text: "It's under Removed now. Tap it there to put it back.", do: [{ ring: "Removed:", on: "Removed", up: 1, pad: 4 }] },
        { text: "Only half a day on Friday? Change its hours here.", do: [{ show: "half", on: "Friday" }, { ring: "css:input.friday", on: "hours", pad: 6 }] },
        { text: "Do this before you file. After that, you withdraw the whole request, and file again.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await noRequests()
        const page = await form(open, "ana", "Leave")
        await category(page, "Vacation Leave")
        await page.getByText("Date range").click()
        await page.locator("input[type=date]").nth(0).fill(`${YEAR}-01-19`)
        await page.locator("input[type=date]").nth(1).fill(`${YEAR}-01-22`)
        await page.waitForTimeout(700)
        await scrollTo(page.getByText(/^From/i).last(), 0.12)
        const wednesday = page.getByRole("button", { name: "Remove Wed, Jan 20" })
        await wednesday.evaluate((el) => el.classList.add("wednesday"))
        await shot(page, "days")
        await wednesday.click()
        await page.waitForTimeout(500)
        await shot(page, "removed")
        const friday = page.getByLabel("Hours for Fri, Jan 22")
        await friday.fill("4")
        await friday.evaluate((el) => el.classList.add("friday"))
        await shot(page, "half")
      },
    },
    "help-overtime-midnight": {
      number: "5.15",
      title: "My overtime went past midnight. How do I file it?",
      level: "tricky",
      action,
      steps: [
        "Use the date you started. Put the start time, and the end time after midnight.",
        "The form says This ends the next day, with the hours.",
        "When you press File overtime, it asks once more. Press Yes, file it.",
        "If the hours look wrong, press Fix the times. AM and PM are easy to mix up.",
      ],
      lines: [
        { text: "You started at ten in the evening, and finished at two in the morning.", do: [{ show: "form" }] },
        { text: "Pick the day you started, and type both times.", do: [{ show: "times", on: "type", look: "Start time*" }] },
        { text: "The form sees that it ends the next day, and counts four hours.", do: [{ ring: "This ends the next day*", on: "ends", pad: 8 }] },
        { text: "When you file it, it asks you again. If four hours is right, tap Yes, file it.", do: [{ show: "ask", how: "up", on: "asks" }, { tap: "Yes, file it", on: "Yes" }] },
        { text: "Are the hours too long? You may have mixed up AM and PM. Tap Fix the times.", pause: 1, do: [{ ring: "Fix the times", on: "Fix", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await noRequests()
        const page = await form(open, "ben")
        await shot(page, "form")
        await page.locator("input[type=date]").fill(day(-4))
        await times(page, "22:00", "02:00")
        await page.waitForTimeout(400)
        await shot(page, "times")
        await page.getByPlaceholder(/Reason for the overtime/).fill("Loaded the truck for the early delivery.")
        await press(page, /File overtime/i)
        await page.getByText("Yes, file it").waitFor()
        await page.waitForTimeout(600)
        await shot(page, "ask")
      },
    },
    "help-sil-regular-only": {
      number: "5.16",
      title: "Why can't I file leave with pay?",
      level: "tricky",
      action,
      steps: [
        "Leave with pay (SIL) is for Regular employees. If you're Probationary or on OJT, the ERP refuses it.",
        "Choose Without pay (LWOP) instead. Or use Offset, if you have saved overtime hours.",
        "Are you Regular already? Then HR's record is not up to date. Tell HR.",
      ],
      lines: [
        { text: "You're new, and the ERP doesn't let you file leave with pay.", do: [{ show: "zero" }, { ring: "Available:*", on: "pay", pad: 8 }] },
        { text: "Paid leave, SIL, is only for Regular employees.", do: [{ ring: "With pay (SIL)", on: "SIL", pad: 4 }] },
        { text: "Until then, choose Without pay.", do: [{ tap: "Without pay (LWOP)", then: "without", on: "Without" }] },
        { text: "Or tap Offset, if HR saved overtime hours for you.", do: [{ ring: "Offset", on: "Offset", pad: 5 }] },
        { text: "Are you Regular already? Then tell HR, so they can correct your record.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await noRequests()
        await put("employees set employment_status = 'Probationary', sil_hours_balance = 0 where name = 'Leo Demo'")
        try {
          const page = await form(open, "leo", "Leave")
          await category(page, "Vacation Leave")
          await page.locator("input[type=date]").fill(day(SOON))
          await times(page, "08:30", "17:30")
          await page.waitForTimeout(500)
          await shot(page, "zero")
          await page.getByText("Without pay (LWOP)").click()
          await page.waitForTimeout(400)
          await shot(page, "without")
        } finally {
          await put("employees set employment_status = 'Regular' where name = 'Leo Demo'")
          await noRequests()
        }
      },
    },
    "help-two-heads": {
      number: "5.17",
      title: "My team has two heads. Who do I pick?",
      level: "tricky",
      action,
      steps: [
        "When your team has one head, the form picks that person for you.",
        "With two heads, the box stays empty. Your team's heads are first in the list.",
        "Pick the one you report to. The request goes to that person first, and then to HR.",
        "Is that head away? Pick the other one.",
      ],
      lines: [
        { text: "Usually the form picks your head for you. This time, the box is empty.", do: [{ show: "empty" }, { ring: "Department head*", on: "box", up: 1, pad: 8 }] },
        { text: "That's because your team has two heads, and the ERP doesn't guess.", do: [{ ring: "Your team has*", on: "two", pad: 6 }] },
        { text: "Tap it. Your team's heads are at the top. Pick the one you report to.", do: [{ tap: "Select head...", then: "list", on: "Tap", look: "Cara Demo*" }] },
        { text: "The request goes to that person, and then to HR.", do: [{ show: "picked", on: "request", look: "Cara Demo*" }] },
        { text: "Is your head on leave? Pick the other one.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await noRequests()
        await put("employees set is_head = true where name = 'Gina Demo'")
        await put("employees set department = 'OPERATIONS', sub_department = null where name = 'Gina Demo'")
        try {
          const page = await form(open, "ben", "Leave")
          await page.getByText(/Your team has/).waitFor()
          await toTop(page)
          await shot(page, "empty")
          await page.getByText("Select head...").click()
          await page.waitForTimeout(500)
          await shot(page, "list")
          await page.getByRole("option", { name: /Cara Demo/ }).click()
          await page.waitForTimeout(400)
          await shot(page, "picked")
        } finally {
          await put("employees set is_head = false, department = 'ADMIN', sub_department = 'ADMIN' where name = 'Gina Demo'")
        }
      },
    },
    "help-already-filed": {
      number: "5.18",
      title: "It says my time overlaps. What does that mean?",
      level: "tricky",
      action,
      steps: [
        "You already have a request on that day for the same hours. It can be leave, Offset, undertime or overtime.",
        "Look for it in My Requests. It may be in another month, or still waiting.",
        "Withdraw the old one, or file for other hours.",
        "Declined and withdrawn requests don't count.",
        "Does it say A full-day application already exists? Then you filed that day in a leave of several days.",
      ],
      lines: [
        { text: "You tap File leave, and the ERP says your time overlaps.", do: [{ show: "form" }, { tap: "File leave", then: "refused", on: "says" }] },
        { text: "It means you already filed something for those hours.", do: [{ ring: "This time window*", on: "already", pad: 8 }] },
        { text: "Look in My Requests. Here it is, on the same day.", do: [{ show: "list", how: "side", on: "Look" }, { ring: "Waiting on*", on: "day", pad: 6 }] },
        { text: "If the old one is wrong, withdraw it, and file the new one.", do: [{ ring: "css:button:has(> .lucide-trash-2)", on: "withdraw", pad: 6 }] },
        { text: "You can still file two on one day, if the hours are different.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await noRequests()
        await leave("ana", { day: SOON })
        const page = await form(open, "ana", "Leave")
        await category(page, "Sick Leave")
        await page.locator("input[type=date]").fill(day(SOON))
        await times(page, "08:30", "17:30")
        await reason(page, "Reason for taking leave", "Not feeling well")
        await toTop(page)
        await shot(page, "form")
        await press(page, "File leave")
        await page.getByText(/This time window overlaps/).waitFor()
        await page.waitForTimeout(300)
        await withNotice(page)
        await shot(page, "refused")
        const mine = await open("ana", "/offsets", "File Time Off")
        const bin = mine.getByRole("button", { name: "Withdraw Request" }).first()
        await bin.waitFor()
        await scrollTo(bin, 0.6)
        await shot(mine, "list")
      },
    },
    "help-different-hours": {
      number: "5.19",
      title: "Why did HR approve fewer hours?",
      level: "tricky",
      action,
      steps: [
        "HR can approve other hours than you asked for, on overtime, undertime and Offset.",
        "For overtime and Offset, My Requests crosses out your hours and shows the approved hours beside them. For undertime, it still shows only the hours you asked for.",
        "To know why, ask HR. Tell them the date of the request.",
        "Only the approved hours count, for pay or for your Offset balance.",
      ],
      lines: [
        { text: "You filed three hours of overtime, but the ERP shows two.", do: [{ show: "list" }, { ring: "css:.line-through", on: "three", up: 1, pad: 8 }] },
        { text: "The crossed out number is what you asked for. The other one is what HR approved.", do: [{ ring: "css:.line-through", on: "crossed", up: 1, pad: 8 }] },
        { text: "It can happen when a break was inside your hours. Only the approved hours count.", do: [] },
        { text: "Do you think it's wrong? Ask HR, and tell them the date.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await noRequests()
        const id = await db(people)
        await as("ben", "POST", "overtime_requests", { employee_id: id.ben, date: day(-4), start_time: "18:00", end_time: "21:00", hours: 3, reason: "Loaded the truck for the early delivery.", status: "PENDING", head_id: id.cara })
        await put("overtime_requests set status = 'APPROVED_PAID', head_status = 'APPROVED', approved_hours = 2, hr_processed_by = $1", [id.finn])
        const page = await open("ben", "/offsets", "File Time Off")
        await show(page, "Approved", 0.6)
        await shot(page, "list")
      },
    },
    "help-withdraw-approved": {
      number: "5.20",
      title: "Can I withdraw a leave that's already approved?",
      level: "tricky",
      action,
      steps: [
        "Yes, up to and including its first day.",
        "In My Requests, open the Calendar tab. Press the day, then press your leave.",
        "Press Withdraw, then Withdraw request. Your hours come back.",
        "For a leave of several days, the first day decides. After it has started, ask HR to undo the approval.",
      ],
      lines: [
        { text: "Your leave is approved, but now you want to work that day.", do: [{ show: "list" }, { ring: "first:Approved", on: "approved", pad: 6 }] },
        { text: "There's no trash can here anymore. Open the Calendar tab instead.", do: [{ tap: "css:.calendar-tab", then: "calendar", on: "Calendar" }] },
        { text: "Tap the day of your leave.", do: [{ tap: "css:.leave-day", then: "day", on: "day", look: "css:.my-leave" }] },
        { text: "Your leave is under it. Tap it to open it.", do: [{ tap: "css:.my-leave", then: "entry", how: "up", on: "Tap" }] },
        { text: "At the bottom, tap Withdraw.", do: [{ tap: "Withdraw", then: "sure", how: "down", on: "Withdraw", look: "Withdraw SIL Request" }] },
        { text: "It asks if you're sure. Tap Withdraw request, and your hours come back.", do: [{ tap: "Withdraw request", then: "gone", on: "request" }, { ring: "css:dl[data-balances]", on: "hours", pad: 8 }] },
        { text: "You can do this up to the first day of the leave. After that, ask HR.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await noRequests()
        await leave("ana", { day: SOON })
        await approveLeave(open, "Ana Demo")
        const page = await open("ana", "/offsets", "File Time Off")
        await show(page, "Approved", 0.6)
        const tab = page.locator("main").getByText("Calendar", { exact: true }).first()
        await tab.evaluate((el) => el.classList.add("calendar-tab"))
        await page.locator("main").first().evaluate((el) => el.scrollTo(0, 0))
        await shot(page, "list")
        await tab.click()
        await page.waitForTimeout(2500)
        await page.getByTestId(`day-${day(SOON)}`).evaluate((el) => el.classList.add("leave-day"))
        await shot(page, "calendar")
        await page.getByTestId(`day-${day(SOON)}`).click()
        const mine = page.getByRole("list", { name: "Entries" }).getByRole("button").first()
        await mine.evaluate((el) => el.classList.add("my-leave"))
        await shot(page, "day")
        await mine.click()
        await page.waitForTimeout(1200)
        await shot(page, "entry")
        await page.getByText("Withdraw", { exact: true }).last().click()
        await page.waitForTimeout(700)
        await withNotice(page)
        await shot(page, "sure")
        await page.getByText("Withdraw request", { exact: true }).last().click()
        await page.waitForTimeout(6500)
        await page.locator("dl[aria-label=Balances]").evaluate((el) => (el.dataset.balances = ""))
        await shot(page, "gone")
      },
    },
    "help-regional-holiday": {
      number: "5.21",
      title: "Why wasn't my city's holiday skipped?",
      level: "tricky",
      action,
      steps: [
        "The form skips holidays for the whole company. A city or region holiday isn't skipped, because the ERP doesn't know where each person works.",
        "In the list of days, press the X beside that day before you file.",
        "Already filed? Withdraw it and file again without that day.",
        "Not sure if your office is closed? Ask HR.",
      ],
      lines: [
        { text: "It's a holiday in your city, but the ERP still counts it as leave.", do: [{ show: "days" }] },
        { text: "The form only skips holidays for the whole company.", do: [] },
        { text: "It doesn't know which city you work in. So take that day out yourself.", do: [{ tap: "css:button.holiday", then: "removed", on: "take" }] },
        { text: "Now it isn't counted, and you keep those hours.", do: [{ ring: "Removed:", on: "counted", up: 1, pad: 4 }] },
        { text: "Not sure if your office is closed? Ask HR first.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await noRequests()
        const page = await form(open, "ana", "Leave")
        await category(page, "Vacation Leave")
        await page.getByText("Date range").click()
        await page.locator("input[type=date]").nth(0).fill(`${YEAR}-03-15`)
        await page.locator("input[type=date]").nth(1).fill(`${YEAR}-03-17`)
        await page.waitForTimeout(700)
        await scrollTo(page.getByText(/^From/i).last(), 0.12)
        const holiday = page.getByRole("button", { name: "Remove Tue, Mar 16" })
        await holiday.evaluate((el) => el.classList.add("holiday"))
        await shot(page, "days")
        await holiday.click()
        await page.waitForTimeout(500)
        await shot(page, "removed")
      },
    },
    "help-lwop-recorded": {
      number: "5.22",
      title: "There's an LWOP I didn't file. Why?",
      level: "tricky",
      action,
      steps: [
        "HR can record an absence for you. It's saved as leave without pay, already approved, and says Recorded by HR.",
        "It happens when you were away and no request was filed for that day.",
        "You also get a notice about it.",
        "Is it wrong? Tell HR, and show them what you filed or your certificate. You can't change it yourself.",
      ],
      lines: [
        { text: "There's a leave without pay in your list, and you never filed it.", do: [{ show: "list" }, { ring: "LWOP", on: "leave", pad: 5 }] },
        { text: "It says Recorded by HR. They marked you absent on that day.", do: [{ ring: "Recorded by HR", on: "Recorded", pad: 6 }] },
        { text: "This happens when you were away, and nobody filed anything.", do: [] },
        { text: "Were you at work, or on another leave? Tell HR which day.", do: [{ look: "LWOP", on: "day" }] },
        { text: "Next time you're sick, file it as soon as you can.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await noRequests()
        await leave("ana", { day: -LATELY, reason: "Absent, no request filed.", table: "lwop_leaves", kind: "Sick Leave" })
        await put("lwop_leaves set status = 'APPROVED', head_status = 'APPROVED', recorded_by_hr = true, head_id = null")
        const page = await open("ana", "/offsets", "File Time Off")
        await show(page, "Recorded by HR", 0.6)
        await shot(page, "list")
        await noRequests()
      },
    },
  },
}
