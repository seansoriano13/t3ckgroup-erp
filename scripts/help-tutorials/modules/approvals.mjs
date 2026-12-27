import { buying, cost, sales } from "../business.mjs"
import { inWindow, menu, scrollTo, withNotice } from "../screen.mjs"
import { as, at, db, leave, noRequests, pdf, people, put, remove, rpc, seed, task, ticks, upload, workday } from "../seed.mjs"

const all = { label: "Open All Approvals", to: "/approvals/all" }
const tasks = { label: "Open Task Approvals", to: "/approvals/tasks" }
const timeOff = { label: "Open Time Off & Overtime", to: "/approvals/leaves" }
const hrPage = { label: "Open Time Off & Overtime", to: "/hr/offsets" }
const ROOF = "Measure the roof at Sample Tower"

/** Nothing waits for anyone, so a video starts with only its own requests. */
const clear = async () => {
  await noRequests()
  for (const table of ["task_activity", "tasks"]) await remove(table)
}
/** A task someone submitted `ago` days ago, in the afternoon. */
const submitted = async (who, title, { ago = 1, hour = 15, ...rest } = {}) => {
  const id = await task(who, title, rest)
  await put("tasks set created_at = $1, start_at = $2, end_at = $3 where id = $4", [at(-ago, hour), at(-ago, 9), at(-ago, hour - 1), id])
  return id
}
/** Time off someone filed yesterday afternoon. */
const filed = async (who, options) => {
  await leave(who, options)
  await put(`${options?.table ?? "sil_leaves"} set created_at = $1 where status = 'PENDING'`, [at(-1, 16)])
}
/** What was answered so far was answered yesterday afternoon, not in the middle of the night. */
const answeredYesterday = async (table) => {
  if (table) await put(`${table} set head_decided_at = $1 where head_decided_at is not null`, [at(-1, 17)])
  await put("approval_answers set answered_at = $1", [at(-1, 17)])
}
/** A working evening of last week. */
const LATELY = [4, 5, 6].find((n) => ![0, 6].includes(new Date(at(-n, 12)).getUTCDay()))
/** Two working days in a row, soon. */
const MIDWEEK = [1, 2, 3, 4, 5].find((n) => [1, 2, 3].includes(new Date(at(n, 12)).getUTCDay()))
/** Three hours of overtime of Ana that her head approved, so it waits for HR. */
const overtime = async () => {
  await clear()
  const id = await db(people)
  await as("ana", "POST", "overtime_requests", { employee_id: id.ana, date: at(-LATELY).slice(0, 10), start_time: "18:00", end_time: "21:00", hours: 3, reason: "Finished the quotation for Sample Harbor.", status: "PENDING", head_id: id.hugo })
  await put("overtime_requests set created_at = $1", [at(-1, 9)])
  await headSaysYes("overtime")
  await answeredYesterday("overtime_requests")
}
/** This month's tasks of Cara's team, each in its own status. */
const teamWeek = async () => {
  const early = (days) => -Math.min(days, Number(at(0).slice(8, 10)) - 1)
  for (const [who, title, ago, status, grade, checked] of [
    ["ben", "Count the harness stock", 6, "COMPLETED", 5, true],
    ["ben", "Load the early delivery", 5, "COMPLETED", 4, true],
    ["ben", "Check the new helmets", 4, "COMPLETED", 4],
    ["ben", "Clean the storage racks", 3, "NOT APPROVED"],
    ["ben", "Pack the booth", 1, "AWAITING APPROVAL"],
    ["ben", "Label the shelves", 1, "INCOMPLETE"],
    ["leo", "Inspect the anchors", 4, "COMPLETED", 5, true],
    ["leo", "Test the rescue kit", 1, "AWAITING APPROVAL"],
  ]) {
    const id = await task(who, title, { words: "Done with the team.", head: "cara", category: "S-DEL", status: status === "INCOMPLETE" ? status : "AWAITING APPROVAL" })
    const head = (await db(people)).cara
    const day = early(ago)
    const graded = ["COMPLETED", "NOT APPROVED"].includes(status)
    await put("tasks set status = $1, grade = $2, hr_verified = $3, evaluated_by = $4, evaluated_at = $5, created_at = $6, start_at = $7, end_at = $8 where id = $9", [status, grade ?? 0, Boolean(checked), graded ? head : null, graded ? at(day, 17) : null, at(day, 15), at(day, 9), status === "INCOMPLETE" ? null : at(day, 14), id])
  }
}
/** Hugo approves the request that waits for him. */
const headSaysYes = async (type) => {
  const [one] = (await rpc("hugo", "approval_waiting_for_me")).filter((r) => r.type_key === type)
  await rpc("hugo", "approval_answer", { p_type: type, p_record: one.record_id, p_step: "head", p_answer: "approved" })
}
/** One of the approval pages, once its rows are in. */
const page = async (open, who, path, words = "Ana Demo") => {
  const phone = await open(who, path, words)
  await phone.waitForTimeout(1300)
  return phone
}
/** Opens a row of the list. */
const openRow = async (phone, words) => {
  await phone.getByText(words).first().click()
  await phone.waitForTimeout(1500)
}
/** A recording starts a row of tabs at its left end, so the scroll of these becomes a place of its own. */
const stillTabs = (phone) =>
  phone.evaluate(() => {
    for (const box of document.querySelectorAll("main *, [role=tablist]"))
      if (box.scrollLeft > 0 && box.firstElementChild) {
        const by = box.scrollLeft
        box.scrollLeft = 0
        box.style.scrollBehavior = "auto"
        box.firstElementChild.style.marginLeft = `${-by}px`
        box.scrollLeft = 0
      }
  })
/** Names something for the finger or the ring. */
const mark = (target, name) => target.evaluate((el, as) => el.classList.add(as), name)
/** The row that holds these words. */
const row = (phone, words, name) => mark(phone.getByRole("row").filter({ hasText: words }).first(), name)
const press = (phone, name) => inWindow(phone).getByRole("button", { name }).last().click()

export default {
  async seed() {
    await seed()
    await clear()
  },
  tutorials: {
    "help-approvals-list": {
      number: "12.1",
      title: "What is waiting for my approval?",
      level: "basic",
      action: all,
      steps: [
        "Open the menu and press All, under Approvals. You see it if you're a head, in HR, or on a list of approvers.",
        "Everything that waits for your answer is there. The one that has waited longest is first.",
        "Each row says what it is, who asked, and how long it has been waiting.",
        "To see one kind only, press Type. On a phone, it's under Filters.",
        "Press a row to read it and answer.",
      ],
      lines: [
        { text: "Are people waiting for your answer? They're all in one list.", do: [{ show: "list" }, { person: "Hugo, department head", on: "people" }] },
        { text: "Open the menu, and go down to Approvals. Tap All.", do: [{ show: "menu", how: "side", on: "menu" }, { look: "Approvals", on: "Approvals" }, { tap: "All", then: "list", on: "Tap" }] },
        { text: "The one that has waited longest is first.", do: [{ ring: "css:.oldest", on: "longest", pad: 0 }] },
        { text: "Each one says what it is, who asked, and how long it's been waiting.", do: [{ ring: "css:.leave", on: "what", pad: 0 }] },
        { text: "Want to see only one kind? Tap Filters, and then Type.", do: [{ tap: "Filters", then: "filters", how: "up", on: "Filters" }, { tap: "Type", then: "types", how: "up", on: "Type" }] },
        { text: "Tap one to open it, read it, and answer.", pause: 1, do: [{ show: "list", on: "Tap" }, { tap: "8 hrs SIL leave", then: "open", how: "up", on: "open" }] },
      ],
      async record({ open, shot }) {
        await clear()
        await submitted("ana", ROOF)
        await filed("ana", { day: workday(2) })
        const phone = await page(open, "hugo", "/approvals/all")
        await row(phone, ROOF, "oldest")
        await row(phone, "SIL leave", "leave")
        await shot(phone, "list")
        await phone.getByRole("button", { name: /Filters/ }).first().click()
        await phone.waitForTimeout(700)
        await shot(phone, "filters")
        await inWindow(phone).getByText("Type", { exact: true }).last().click()
        await phone.waitForTimeout(700)
        await shot(phone, "types")
        const second = await page(open, "hugo", "/approvals/all")
        await menu(second).click()
        await second.waitForTimeout(800)
        await scrollTo(second.getByText("Approvals", { exact: true }).last(), 0.4)
        await second.waitForTimeout(300)
        await shot(second, "menu")
        const third = await page(open, "hugo", "/approvals/all")
        await openRow(third, "8 hrs SIL leave")
        await shot(third, "open")
      },
    },
    "help-grade-a-task": {
      number: "12.2",
      title: "How do I grade a task?",
      level: "basic",
      action: tasks,
      steps: [
        "In Task Approvals, press the task to open it.",
        "Read what was done, and check the checklist and the pictures.",
        "Press a grade from 1 to 5. 5 is the best.",
        "You can add remarks. The person who did the task can read them.",
        "Press Approve. The task goes to HR, who verifies it.",
        "To send it back instead, type what to fix and press Return.",
      ],
      lines: [
        { text: "Someone on your team finished a task, and it needs your grade.", do: [{ show: "list" }, { person: "Hugo, department head", on: "team" }] },
        { text: "Open Task Approvals, and tap the task.", do: [{ ring: "css:.this", on: "Approvals", pad: 0 }, { tap: ROOF, then: "work", how: "up", on: "tap" }] },
        { text: "First, read what was done, and check each step.", do: [{ ring: ["Checked the anchors*", "Take pictures"], on: "read", pad: 10 }] },
        { text: "Then pick a grade from one to five. Five is the best.", do: [{ ring: ["1", "5"], on: "one", pad: 10 }, { tap: "4", then: "graded", on: "best" }] },
        { text: "Add your remarks. They tell the person what was good, or what to do better.", do: [{ show: "remarks", on: "Add", look: "css:textarea" }, { ring: "css:textarea", on: "tell", pad: 6 }] },
        { text: "Tap Approve. Now it goes to HR, who verifies it.", pause: 1, do: [{ tap: "Approve", then: "done", how: "down", on: "Approve", look: "Success" }] },
      ],
      async record({ open, shot }) {
        await clear()
        await submitted("ana", ROOF, { checklist: ticks(["Measure the roof", true], ["Take pictures", true]) })
        const phone = await page(open, "hugo", "/approvals/tasks")
        await row(phone, ROOF, "this")
        await shot(phone, "list")
        await openRow(phone, ROOF)
        await scrollTo(phone.getByText("Work logged").first(), 0.06)
        await phone.waitForTimeout(400)
        await shot(phone, "work")
        await phone.getByRole("button", { name: "4", exact: true }).last().click()
        await phone.waitForTimeout(400)
        await shot(phone, "graded")
        await phone.locator("textarea").last().fill("Clear pictures. Good work.")
        await phone.waitForTimeout(400)
        await shot(phone, "remarks")
        await press(phone, /^Approve/)
        await phone.getByText("Task approved.").waitFor()
        await phone.waitForTimeout(900)
        await withNotice(phone)
        await shot(phone, "done")
      },
    },
    "help-answer-time-off": {
      number: "12.3",
      title: "How do I approve or decline time off?",
      level: "basic",
      action: timeOff,
      steps: [
        "Under Approvals, open Time Off & Overtime, and press the request.",
        "Read the day, the hours and the reason.",
        "To say yes, press Approve. It then goes to HR.",
        "To say no, type your reason first, then press Decline. The person sees your reason.",
        "HR gives the last answer, also after a decline.",
      ],
      lines: [
        { text: "Someone on your team wants a day off. They need your answer first.", do: [{ show: "list" }, { person: "Hugo, department head", on: "team" }] },
        { text: "Open Time Off and Overtime, and tap the request.", do: [{ tap: "8 hrs SIL leave", then: "open", how: "up", on: "tap" }] },
        { text: "Check the day, the hours, and the reason.", do: [{ ring: "Request", up: 1, on: "day", pad: 8 }, { ring: "Family errand", on: "reason", pad: 8 }] },
        { text: "If it's fine, tap Approve.", do: [{ ring: "Approve", on: "Approve", pad: 6 }] },
        { text: "Is it a no? Type your reason first. Then you can tap Decline.", do: [{ show: "why", on: "Type", look: "css:textarea" }, { ring: "css:textarea", on: "reason", pad: 6 }, { ring: "Decline", on: "Decline", pad: 6 }] },
        { text: "Either way, it goes to HR next. HR gives the last answer.", pause: 1, do: [{ show: "hr", how: "side", on: "HR", look: "Steps" }, { person: "Finn, HR", on: "HR" }, { ring: "Department head", up: 1, on: "last", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await clear()
        await filed("ana", { day: workday(2) })
        const phone = await page(open, "hugo", "/approvals/leaves")
        await shot(phone, "list")
        await openRow(phone, "8 hrs SIL leave")
        await shot(phone, "open")
        const no = await page(open, "hugo", "/approvals/leaves")
        await openRow(no, "8 hrs SIL leave")
        await no.locator("textarea").last().fill("Two of us are already away that day.")
        await no.waitForTimeout(400)
        await shot(no, "why")
        await press(phone, /^Approve/)
        await phone.waitForTimeout(2500)
        await answeredYesterday("sil_leaves")
        const hr = await page(open, "finn", "/approvals/leaves")
        await openRow(hr, "8 hrs SIL leave")
        await scrollTo(hr.getByText("Steps", { exact: true }).first(), 0.3)
        await hr.waitForTimeout(400)
        await shot(hr, "hr")
      },
    },
    "help-verify-a-task": {
      number: "12.4",
      title: "HR: how do I verify a graded task?",
      level: "basic",
      action: tasks,
      steps: [
        "In Task Approvals, HR sees the tasks that a head has already graded.",
        "Open one. Head grade and Head remarks show what the head said.",
        "Check the work, the checklist and the pictures.",
        "Press Verify & sign. The task is finished.",
        "If something is wrong, type what to fix and press Return. The task goes back to the person who did it.",
      ],
      lines: [
        { text: "When a head grades a task, it comes to HR to be verified.", do: [{ show: "list" }, { person: "Finn, HR", on: "HR" }] },
        { text: "Open Task Approvals, and tap the task.", do: [{ tap: ROOF, then: "open", how: "up", on: "tap" }] },
        { text: "Here's the grade the head gave, and the remarks.", do: [{ ring: "css:.grade", on: "grade", pad: 6 }, { ring: "css:.remarks", on: "remarks", pad: 6 }] },
        { text: "Go down, and check what was done.", do: [{ show: "work", on: "down" }, { ring: ["Checked the anchors*", "Take pictures"], on: "check", pad: 10 }] },
        { text: "Is it all right? Tap Verify and sign. The task is finished.", do: [{ tap: "Verify & sign", then: "done", how: "down", on: "Verify", look: "Success" }] },
        { text: "If something's wrong, type what to fix, and tap Return instead.", pause: 1, do: [{ show: "wrong", how: "up", on: "wrong", look: "css:textarea" }, { ring: "css:textarea", on: "type", pad: 6 }, { ring: "Return", on: "Return", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await clear()
        const id = await submitted("ana", ROOF, { checklist: ticks(["Measure the roof", true], ["Take pictures", true]) })
        const head = await page(open, "hugo", "/approvals/tasks")
        await openRow(head, ROOF)
        await head.getByRole("button", { name: "4", exact: true }).last().click()
        await head.locator("textarea").last().fill("Clear pictures. Good work.")
        await press(head, /^Approve/)
        await head.waitForTimeout(2500)
        await put("tasks set evaluated_at = $1 where id = $2", [at(-1, 17), id])
        const phone = await page(open, "finn", "/approvals/tasks")
        await shot(phone, "list")
        await openRow(phone, ROOF)
        await mark(phone.getByText("Head grade", { exact: true }).first().locator("xpath=.."), "grade")
        await mark(phone.getByText("Head remarks", { exact: true }).first().locator("xpath=.."), "remarks")
        await shot(phone, "open")
        const no = await page(open, "finn", "/approvals/tasks")
        await openRow(no, ROOF)
        await no.locator("textarea").last().fill("The pictures don't show the anchors.")
        await no.waitForTimeout(400)
        await shot(no, "wrong")
        await scrollTo(phone.getByText("Work logged").first(), 0.06)
        await phone.waitForTimeout(400)
        await shot(phone, "work")
        await press(phone, /^Verify/)
        await phone.getByText("Task verified and signed.").waitFor()
        await phone.waitForTimeout(900)
        await withNotice(phone)
        await shot(phone, "done")
      },
    },
    "help-check-time-off": {
      number: "12.5",
      title: "What should I check before I approve time off?",
      level: "everyday",
      action: timeOff,
      steps: [
        "Open the request. Under Request, see each day, its times and its hours.",
        "If there's a file, press it to read it, such as a medical certificate.",
        "Read the reason.",
        "For SIL and Offset, look at Balance. Available is what the person can still use, and After this is what's left if you approve.",
        "Other pending shows hours that the person's other requests already ask for.",
        "Then answer at the bottom.",
      ],
      lines: [
        { text: "Before you approve time off, read the whole request. It's all on one page.", do: [{ show: "open" }, { person: "Hugo, department head", on: "read" }] },
        { text: "First, the days. Each one has its times and its hours.", do: [{ ring: "css:.days", on: "days", pad: 8 }] },
        { text: "Is there a file? Tap it to read it.", do: [{ ring: "Medical certificate*", on: "file", pad: 8 }] },
        { text: "Then read the reason.", do: [{ show: "lower", on: "read" }, { ring: "Dental operation*", on: "reason", pad: 8 }] },
        { text: "Look at the balance, too. This is what the person has, and what's left if you approve.", do: [{ ring: "Available", up: 1, on: "has", pad: 6 }, { ring: "After this", up: 1, on: "left", pad: 6 }] },
        { text: "Now you know enough. Tap Approve, or type a reason and decline.", pause: 1, do: [{ ring: "Approve", on: "Approve", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await clear()
        await filed("ana", { day: MIDWEEK, days: 2, kind: "Sick Leave", reason: "Dental operation, then a day of rest." })
        const file = await upload("ana", "attachments", "Medical certificate.pdf", "application/pdf", pdf("Medical certificate", "Two days of rest"))
        await put("sil_leaves set attachments = $1", [JSON.stringify([{ name: "Medical certificate.pdf", url: file.url, type: "application/pdf" }])])
        const phone = await page(open, "hugo", "/approvals/leaves")
        await openRow(phone, "SIL leave")
        await phone.getByText(/^Medical certificate/).waitFor()
        await mark(phone.getByText(/^Days/).first().locator("xpath=.."), "days")
        await scrollTo(phone.getByText("Request", { exact: true }).first(), 0.08)
        await phone.waitForTimeout(400)
        await shot(phone, "open")
        await scrollTo(phone.getByText("Reason", { exact: true }).first(), 0.02)
        await phone.waitForTimeout(400)
        await shot(phone, "lower")
      },
    },
    "help-approve-many": {
      number: "12.6",
      title: "Can I approve many tasks at once?",
      level: "everyday",
      action: tasks,
      steps: [
        "In Task Approvals, tick the box of each task.",
        "Press one grade at the bottom. Every task you ticked gets that grade.",
        "Press Approve. Use Return to send them all back with one reason.",
        "Press Undo in the notice if it was a mistake.",
        "Later, open Recently Approved, tick the tasks and press Undo. It works until HR verifies them.",
      ],
      lines: [
        { text: "Do many tasks wait for the same grade? Don't open them one by one.", do: [{ show: "list" }, { person: "Hugo, department head", on: "many" }] },
        { text: "Tick the box of each one.", do: [{ tap: "css:.box", then: "ticked", on: "Tick", look: "css:.box" }] },
        { text: "At the bottom, pick one grade for all of them. Then tap Approve.", do: [{ tap: "css:.four", then: "graded", on: "grade", look: "Approve 3" }, { tap: "Approve 3", then: "done", how: "down", on: "Approve", look: "Success" }] },
        { text: "Was it a mistake? Tap Undo right away.", do: [{ ring: "Undo", on: "Undo", pad: 6 }] },
        { text: "Too late for that? Open Recently Approved, tick the task, and tap Undo there.", do: [{ show: "recent", how: "side", on: "Recently" }, { ring: "Recently Approved*", on: "Approved", pad: 6 }, { tap: "css:.undo-box", then: "picked", on: "tick" }, { ring: "Undo", on: "Undo", pad: 6 }] },
        { text: "You can undo it until HR has verified the task.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await clear()
        await submitted("ana", "Weekly client calls", { ago: 1, hour: 11 })
        await submitted("ana", "Clean up the client list", { ago: 1, hour: 13 })
        await submitted("ana", ROOF)
        const phone = await page(open, "hugo", "/approvals/tasks")
        const boxes = phone.locator("tbody [role=checkbox]")
        await mark(boxes.first(), "box")
        await shot(phone, "list")
        for (let i = 0; i < 3; i++) await boxes.nth(i).click()
        await phone.waitForTimeout(500)
        const four = phone.getByRole("button", { name: "4", exact: true }).last()
        await mark(four, "four")
        await shot(phone, "ticked")
        await four.click()
        await phone.waitForTimeout(400)
        await shot(phone, "graded")
        await phone.getByRole("button", { name: /^Approve 3/ }).click()
        await phone.getByText("3 tasks approved.").waitFor()
        await phone.waitForTimeout(1500)
        await withNotice(phone)
        await shot(phone, "done")
        const later = await page(open, "hugo", "/approvals/tasks", "Queue is clear")
        await later.getByText("Recently Approved").first().click()
        await later.waitForTimeout(900)
        await stillTabs(later)
        await mark(later.locator("tbody [role=checkbox]").first(), "undo-box")
        await shot(later, "recent")
        await later.locator("tbody [role=checkbox]").first().click()
        await later.waitForTimeout(500)
        await shot(later, "picked")
      },
    },
    "help-other-hours": {
      number: "12.7",
      title: "HR: can I approve fewer or more hours than asked?",
      level: "everyday",
      action: timeOff,
      steps: [
        "This works for overtime, undertime and Offset, when the request is at HR's step.",
        "Open the request. When has the times the person asked for.",
        "Under Approved hours, type the hours you approve. Leave it empty to approve all the hours asked for.",
        "For overtime, also choose how the hours are credited.",
        "Press Approve. The person sees the approved hours in My Requests, except for undertime.",
      ],
      lines: [
        { text: "Ana asked for three hours of overtime, but an hour of it was dinner.", do: [{ show: "open", look: "Request" }, { person: "Finn, HR", on: "asked" }] },
        { text: "HR can approve other hours than the person asked for. It can be fewer, or more.", do: [{ ring: "css:.hours", on: "other", pad: 6 }] },
        { text: "Go to Approved hours, and type the right number.", do: [{ show: "typed", on: "type", look: "css:.hours" }, { ring: "css:.hours", on: "right", pad: 6 }] },
        { text: "If you leave it empty, all the hours are approved.", do: [] },
        { text: "Choose pay or Offset, and tap Approve.", do: [{ tap: "Pay as overtime", then: "paid", on: "pay" }, { tap: "Approve", on: "Approve", then: "seen", how: "side", look: "css:.mine" }] },
        { text: "Ana sees both. What she asked for is crossed out, with the approved hours beside it.", pause: 1, do: [{ person: "Ana, who filed it", on: "both" }, { ring: "css:.mine", on: "crossed", pad: 8 }] },
      ],
      async record({ open, shot }) {
        await overtime()
        const phone = await page(open, "finn", "/approvals/leaves")
        await openRow(phone, "3 hrs Overtime")
        const box = inWindow(phone).locator("input[type=number]")
        await mark(box.locator("xpath=.."), "hours")
        await scrollTo(phone.getByText("Request", { exact: true }).first(), 0.08)
        await phone.waitForTimeout(400)
        await shot(phone, "open")
        await box.fill("2")
        await phone.waitForTimeout(400)
        await shot(phone, "typed")
        await phone.getByText("Pay as overtime").click()
        await phone.waitForTimeout(500)
        await shot(phone, "paid")
        await press(phone, /^Approve/)
        await phone.waitForTimeout(2500)
        const ana = await open("ana", "/offsets", "File Time Off")
        await ana.locator(".line-through").first().waitFor()
        await ana.waitForTimeout(1000)
        await scrollTo(ana.locator(".line-through").first(), 0.45)
        await mark(ana.locator(".line-through").first().locator("xpath=.."), "mine")
        await shot(ana, "seen")
      },
    },
    "help-pay-or-bank": {
      number: "12.8",
      title: "HR: do I pay the overtime, or save it as Offset?",
      level: "everyday",
      action: timeOff,
      steps: [
        "Open the overtime request. It's at HR's step after the department head answers.",
        "Under Hours are, press Pay as overtime if the hours will be paid. No balance changes.",
        "Press Credit as Offset if the person will use the hours as time off later. They're added to the person's Offset balance.",
        "Approve works only after you choose one.",
        "Press Approve.",
      ],
      lines: [
        { text: "An overtime request came to you. Will it be paid, or used as time off?", do: [{ show: "open" }, { person: "Finn, HR", on: "you" }] },
        { text: "You choose here. Until you do, you can't tap Approve.", do: [{ ring: "css:.choice", on: "here", pad: 6 }, { ring: "Approve", on: "Approve", pad: 6 }] },
        { text: "Pay as overtime means the hours are paid. No balance changes.", do: [{ ring: "Pay as overtime", on: "Pay", pad: 6 }] },
        { text: "Credit as Offset saves the hours, so the person can take time off later.", do: [{ tap: "Credit as Offset", then: "offset", on: "Credit" }, { ring: "Credit as Offset", on: "saves", pad: 6 }] },
        { text: "Tap Approve, and they're added to the person's Offset balance.", pause: 1, do: [{ tap: "Approve", then: "seen", how: "side", on: "Approve", look: "css:dl[data-balances]" }, { person: "Ana, who filed it", on: "added" }, { ring: "css:dl[data-balances]", on: "balance", pad: 8 }] },
      ],
      async record({ open, shot }) {
        await overtime()
        const phone = await page(open, "finn", "/approvals/leaves")
        await openRow(phone, "3 hrs Overtime")
        await mark(phone.getByText("Credit as Offset").first().locator("xpath=ancestor::*[contains(., 'Pay as overtime')][1]"), "choice")
        await scrollTo(phone.getByText("Request", { exact: true }).first(), 0.08)
        await phone.waitForTimeout(400)
        await shot(phone, "open")
        await phone.getByText("Credit as Offset").first().click()
        await phone.waitForTimeout(500)
        await shot(phone, "offset")
        await press(phone, /^Approve/)
        await phone.waitForTimeout(2500)
        const ana = await open("ana", "/offsets", "File Time Off")
        await ana.waitForTimeout(1500)
        await ana.locator("dl[aria-label=Balances]").evaluate((el) => (el.dataset.balances = ""))
        await shot(ana, "seen")
      },
    },
    "help-other-approvals": {
      number: "12.9",
      title: "Why do purchase requests and bids wait in my list too?",
      level: "everyday",
      action: all,
      steps: [
        "All shows every kind of approval that asks for you: time off, tasks, Activities, purchase requests, IPAS sign-offs and bids.",
        "What you see depends on your job. Activities go to HR. Purchase requests, sign-offs and bids go to the people on their lists of approvers.",
        "Press one to open it. The window shows its details and the reason you're asked.",
        "For a purchase request, see the items, then press Approve, or type a reason and press Decline.",
        "A bid is decided in its S0 Evaluation. Open it from the S0 Evaluation page, or press Open full on a PC.",
      ],
      lines: [
        { text: "Your list isn't only for tasks and time off.", do: [{ show: "list" }, { person: "Cara, department head", on: "list" }] },
        { text: "A purchase request can be here, and a bid, too.", do: [{ ring: "css:.request", on: "purchase", pad: 0 }, { ring: "css:.bid", on: "bid", pad: 0 }] },
        { text: "You only get the ones that need you. Someone else may see other kinds.", do: [{ show: "list", on: "Someone" }] },
        { text: "Tap one. It shows what it's for, and why you're asked.", do: [{ tap: "Request approval", then: "request", how: "up", on: "Tap" }, { ring: "css:.items", on: "for", pad: 8 }, { ring: "Why you’re seeing this.", up: 1, on: "why", pad: 6 }] },
        { text: "Then answer it, the same way as the others.", do: [{ ring: "Approve", on: "answer", pad: 6 }] },
        { text: "A bid is different. You decide it on its S0 Evaluation page.", pause: 1, do: [{ show: "bid", how: "side", on: "bid", look: "Steps" }, { ring: "Why you’re seeing this.", up: 1, on: "decide", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await clear()
        await buying()
        await cost("Sample Harbor")
        await filed("ben", { head: "cara", day: workday(2) })
        await put("approvals set opened_at = $1", [at(-1, 14)])
        await put("purchase_requests set created_at = $1", [at(-1, 14)])
        const phone = await page(open, "cara", "/approvals/all")
        await row(phone, "Request approval", "request")
        await row(phone, "Rescue kit for the pier", "bid")
        await shot(phone, "list")
        await openRow(phone, "Request approval")
        await mark(phone.getByText("Items", { exact: true }).first().locator("xpath=ancestor::section[1]"), "items").catch(() => mark(phone.getByText("Items", { exact: true }).first().locator("xpath=.."), "items"))
        await shot(phone, "request")
        const bid = await page(open, "cara", "/approvals/all")
        await openRow(bid, "Rescue kit for the pier")
        await shot(bid, "bid")
      },
    },
    "help-grade-closed-sor": {
      number: "12.13",
      title: "The task is on an SOR I can't open. Can I still grade it?",
      level: "tricky",
      action: tasks,
      steps: [
        "Yes. If the task waits for your grade, it's in Task Approvals, and you can read it.",
        "Read what was done, and check the checklist and the pictures.",
        "Pick a grade and press Approve, or type what to fix and press Return.",
        "The SOR itself stays closed to you. If you need more, ask the person who did the task.",
        "To see the SOR, ask its Deal Owner to mention you in its notes.",
      ],
      lines: [
        { text: "Sometimes a task on your list is for an SOR that you can't open.", do: [{ show: "closed" }, { person: "Cara, department head", on: "list" }, { ring: "You're not on this SOR.", on: "open", pad: 8 }] },
        { text: "You can still grade the task. It's in Task Approvals, like the others.", do: [{ show: "list", how: "side", on: "grade" }, { tap: "Check the roof before the delivery", then: "open", how: "up", on: "others" }] },
        { text: "You can read what was done, and see each step.", do: [{ ring: ["Checked the anchors*", "Take pictures"], on: "read", pad: 10 }] },
        { text: "Pick a grade, and tap Approve, as always.", do: [{ tap: "4", then: "graded", on: "grade" }, { ring: "Approve", on: "Approve", pad: 6 }] },
        { text: "The SOR stays closed to you. Do you need to know more? Ask the person who did the task.", pause: 1, do: [{ show: "closed", how: "side", on: "closed" }, { ring: "You're not on this SOR.", on: "you", pad: 8 }, { show: "person", how: "side", on: "Ask" }, { ring: "css:.who", on: "person", pad: 6 }] },
      ],
      async record({ open, shot, db }) {
        await clear()
        await sales()
        const sor = await db(async (client) => (await client.query("select id from public.sales_opportunities where client_name = 'Sample Tower'")).rows[0].id)
        const id = await submitted("ben", "Check the roof before the delivery", { head: "cara", category: "S-DEL", checklist: ticks(["Check every anchor", true], ["Take pictures", true]) })
        await put("tasks set opportunity_id = $1 where id = $2", [sor, id])
        const closed = await open("cara", `/sors?record=${sor}`, "You're not on this SOR.")
        await closed.waitForTimeout(1500)
        await shot(closed, "closed")
        const phone = await page(open, "cara", "/approvals/tasks", "Ben Demo")
        await shot(phone, "list")
        await openRow(phone, "Check the roof before the delivery")
        await mark(inWindow(phone).getByText("Ben Demo", { exact: true }).first().locator("xpath=../.."), "who")
        await shot(phone, "person")
        await scrollTo(phone.getByText("Work logged").first(), 0.06)
        await phone.waitForTimeout(400)
        await shot(phone, "open")
        await phone.getByRole("button", { name: "4", exact: true }).last().click()
        await phone.waitForTimeout(400)
        await shot(phone, "graded")
      },
    },
    "help-approval-keys": {
      number: "12.18",
      title: "Can I grade tasks with the keyboard?",
      level: "everyday",
      action: tasks,
      steps: [
        "This is for a PC, in Task Approvals.",
        "Press J to go down the list and K to go up. Press Enter to open a task.",
        "With a task open, press 1 to 5 for the grade, then Enter to approve.",
        "To return it, type what to fix, click outside the box, and press X.",
        "HR: press V or Enter to verify.",
        "While you're typing remarks, press Ctrl and Enter to approve or verify.",
      ],
      lines: [
        { text: "On a PC, you can grade tasks without the mouse.", do: [{ show: "list" }] },
        { text: "In Task Approvals, J goes down the list, and K goes up. Enter opens the task.", do: [{ rows: [["J", "Down the list"], ["K", "Up the list"], ["Enter", "Open the task"]], says: ["J", "K", "Enter"] }] },
        { text: "Now press a number from one to five. That's the grade.", do: [{ show: "open", on: "Now", look: "css:.four" }, { ring: "Keys 1–5", on: "number", pad: 8 }, { tap: "css:.four", then: "graded", on: "That's", look: "css:.four" }] },
        { text: "Press Enter, and it's approved. The next task opens by itself.", do: [{ show: "next", how: "side", on: "next" }] },
        { text: "Do you want to return it? Type the reason, click outside the box, and press X.", do: [{ rows: [["Type what to fix", "In the remarks"], ["Click outside the box", "So X isn't typed"], ["X", "Return the task"]], says: ["Type", "outside", "X"] }] },
        { text: "HR can press V to verify.", pause: 1, do: [{ rows: [["V", "HR verifies the task"]], says: ["V"] }] },
      ],
      async record({ open, shot }) {
        await clear()
        await submitted("ana", "Weekly client calls", { ago: 1, hour: 11 })
        await submitted("ana", ROOF)
        const phone = await page(open, "hugo", "/approvals/tasks")
        await shot(phone, "list")
        await openRow(phone, "Weekly client calls")
        const four = phone.getByRole("button", { name: "4", exact: true }).last()
        await mark(four, "four")
        await shot(phone, "open")
        await phone.keyboard.press("4")
        await phone.waitForTimeout(400)
        await mark(four, "four")
        await shot(phone, "graded")
        await phone.keyboard.press("Enter")
        await phone.getByText("Task approved.").waitFor()
        await phone.waitForTimeout(1500)
        await shot(phone, "next")
      },
    },
    "help-team-pipeline": {
      number: "12.19",
      title: "How are my team's tasks doing?",
      level: "everyday",
      action: { label: "Open Dashboard", to: "/" },
      steps: [
        "On your Dashboard, go down to Team pipeline radar. Heads see their department, and HR sees everyone.",
        "It counts the tasks logged in the month at the top. Change the month there.",
        "Each person has one bar. Every color is a status: Incomplete, Returned, Awaiting Approval, Completed and HR Verified.",
        "The star is the average grade. Completion Rate is how many tasks are already graded, out of all their tasks.",
        "Press a status under the bar to see those tasks, or press the person to see all of them.",
      ],
      lines: [
        { text: "Do you want to see how each person's tasks are going?", do: [{ show: "top" }, { person: "Cara, department head", on: "see" }] },
        { text: "On your Dashboard, go down to Team pipeline radar.", do: [{ show: "radar", how: "up", on: "down" }, { ring: "Team pipeline radar", on: "Team", pad: 6 }] },
        { text: "Every person has a bar. Each color is a status, with how many tasks are there.", do: [{ ring: "css:.first-person", on: "person", pad: 0 }, { ring: "css:.bar", on: "color", pad: 6 }] },
        { text: "The star is the average grade.", do: [{ ring: "css:.star", on: "star", pad: 6 }] },
        { text: "Completion rate is how many of the tasks already have a grade.", do: [{ ring: "css:.rate", on: "rate", pad: 6 }] },
        { text: "Want to see those tasks? Tap the status, and the list opens.", pause: 1, do: [{ tap: "css:.waiting", then: "tasks", how: "side", on: "Tap" }] },
      ],
      async record({ open, shot }) {
        await clear()
        await teamWeek()
        const phone = await open("cara", "/", "Team pipeline radar")
        await phone.waitForTimeout(1500)
        await shot(phone, "top")
        await scrollTo(phone.getByText("Team pipeline radar"), 0.12)
        const card = phone.locator("h3", { hasText: "Ben Demo" }).first().locator("xpath=ancestor::div[contains(@class, 'cursor-pointer')][1]")
        await mark(card, "first-person")
        await mark(card.getByText("Task Pipeline").locator("xpath=../.."), "bar")
        await mark(card.locator("svg").first().locator("xpath=.."), "star")
        await mark(card.getByText("Completion Rate").locator("xpath=.."), "rate")
        const waiting = card.getByText(/Awaiting Approval$/).first()
        await mark(waiting, "waiting")
        await phone.waitForTimeout(500)
        await shot(phone, "radar")
        await waiting.click()
        await phone.waitForTimeout(2500)
        await shot(phone, "tasks")
      },
    },
  },
}
