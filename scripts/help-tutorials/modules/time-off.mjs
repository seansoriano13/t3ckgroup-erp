import { button, inWindow, scrollTo } from "../screen.mjs"
import { as, at, db, people, seed } from "../seed.mjs"

const day = (days) => at(days).slice(0, 10)
/** The next Tuesday that is still this month, or else tomorrow: a plain working day to file for. */
const soon = () => [2, 1, 3].find((n) => ![0, 6].includes(new Date(`${day(n)}T12:00:00+08:00`).getUTCDay())) ?? 1

export async function openForm(page, kind) {
  await button(page, /File Time Off/).click()
  await page.getByText("Date worked").waitFor()
  await page.waitForTimeout(500)
  if (kind) await inWindow(page).getByText(kind, { exact: true }).last().click()
  await page.waitForTimeout(300)
}
export const category = async (page, name) => {
  await page.getByText("Select category...").click()
  await page.waitForTimeout(300)
  return page.getByRole("option", { name }).click()
}
export const times = async (page, from, to) => {
  await page.locator("input[type=time]").nth(0).fill(from)
  await page.locator("input[type=time]").nth(1).fill(to)
}

export default {
  seed,
  tutorials: {
    "help-which-time-off": {
      number: "5.1",
      title: "Which time off should I file?",
      level: "basic",
      cover: 5,
      action: { label: "Open My Requests", to: "/offsets" },
      steps: [
        "Leave with pay (SIL): a day off that uses your paid leave hours.",
        "Leave without pay (LWOP): a day off with no pay. No hours are used.",
        "Offset: a day off that you pay for with overtime HR saved for you.",
        "Undertime: you came late or left early.",
        "Overtime: you worked more than your hours.",
      ],
      lines: [
        { text: "There are five things you can file. Here is how to choose.", do: [{ show: "page" }, { ring: "first:File Time Off / Overtime", on: "file", pad: 8 }] },
        { text: "Taking a day off, and you have paid leave left? File Leave, with pay. It's called SIL.", do: [{ show: "leave", how: "up", on: "off" }, { ring: "With pay (SIL)", on: "pay", up: 1 }] },
        { text: "No paid leave left? Choose Without pay. That's LWOP.", do: [{ ring: "Without pay (LWOP)", on: "Without" }] },
        { text: "Did HR save your overtime as hours off? Use them with an Offset.", do: [{ show: "offset", on: "Did" }, { ring: "Available:*", on: "hours", pad: 8 }] },
        { text: "Came late, or left early? That's undertime. Worked longer than your hours? That's overtime.", do: [{ show: "undertime", on: "Came" }, { ring: "Undertime", on: "undertime", up: 1 }, { show: "overtime", on: "Worked" }, { ring: "Overtime", on: "overtime", up: 1 }] },
        { text: "So: leave with pay, leave without pay, offset, undertime, or overtime.", pause: 1.2, do: [{ rows: [["Leave with pay", "SIL: uses your paid leave"], ["Leave without pay", "LWOP: no hours used"], ["Offset", "Uses overtime you saved"], ["Undertime", "Late in, or early out"], ["Overtime", "More than your hours"]], on: "leave" }] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/offsets", "File Time Off")
        await shot(page, "page")
        await openForm(page)
        await shot(page, "overtime")
        for (const [name, kind] of [["leave", "Leave"], ["offset", "Offset"], ["undertime", "Undertime"]]) {
          await inWindow(page).getByText(kind, { exact: true }).last().click()
          await shot(page, name)
        }
      },
    },
    "help-one-day-leave": {
      number: "5.2",
      title: "How do I file one day of leave?",
      level: "basic",
      action: { label: "Open My Requests", to: "/offsets" },
      steps: [
        "In My Requests, press File Time Off / Overtime, then Leave.",
        "Choose With pay or Without pay. Available shows the paid hours you have left.",
        "Pick a category, the date, and the start and end time. On a day of five hours or more, your lunch hour is taken out for you.",
        "Check the Department Head, and type your reason.",
        "Press File leave. It goes to your head first, then HR.",
      ],
      recap: ["File Time Off, then Leave", "Category, date and time", "Your reason", "File leave"],
      lines: [
        { text: "Need a day off? File it in My Requests.", pause: 0.5, do: [{ show: "page" }] },
        { text: "Tap File Time Off, then Leave.", do: [{ tap: "first:File Time Off / Overtime", then: "overtime", how: "up", on: "Tap" }, { tap: "Leave", then: "leave", on: "Leave" }] },
        { text: "Available shows how many paid hours you have left.", do: [{ ring: "Available:*", on: "hours", pad: 8 }] },
        { text: "Pick a category. Then set the date, and your start and end time.", do: [{ show: "category", on: "category", look: "Category*" }, { show: "times", on: "date", look: "Leave date*" }] },
        { text: "The ERP takes out your lunch hour, and counts eight hours.", do: [{ ring: "Derived:*", on: "lunch", pad: 8 }] },
        { text: "Type your reason, and tap File leave.", do: [{ show: "reason", on: "reason", look: "Reason*" }, { tap: "File leave", then: "filed", how: "down", on: "File" }] },
        { text: "It's on your list now. Your head answers first, then HR.", do: [{ ring: "Waiting on*", on: "head", pad: 6 }] },
        { text: "So: Leave, the date and time, your reason, then File leave.", recap: true, pause: 1 },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/offsets", "File Time Off")
        await shot(page, "page")
        await openForm(page)
        await shot(page, "overtime")
        await inWindow(page).getByText("Leave", { exact: true }).last().click()
        await shot(page, "leave")
        await category(page, "Vacation Leave")
        await shot(page, "category")
        await page.locator("input[type=date]").fill(day(soon()))
        await times(page, "08:30", "17:30")
        await shot(page, "times")
        await page.getByPlaceholder("Reason for taking leave").fill("Family errand")
        await scrollTo(page.getByText(/^reason/i).last(), 0.4)
        await shot(page, "reason")
        await button(page, "File leave").click()
        await page.waitForTimeout(6500)
        await shot(page, "filed")
      },
    },
    "help-several-days-leave": {
      number: "5.3",
      title: "How do I file several days of leave?",
      level: "basic",
      cover: 3,
      action: { label: "Open My Requests", to: "/offsets" },
      steps: [
        "In File Time Off, press Leave, then Date range.",
        "Pick the first day and the last day.",
        "Weekends and company holidays are skipped for you. Each skipped day shows why.",
        "Check the number of days. Only those use your paid leave.",
        "Type your reason and press File leave. It's one request for all the days.",
      ],
      lines: [
        { text: "Going away for a week? You don't have to file each day.", do: [{ show: "leave" }] },
        { text: "In the Leave form, tap Date range.", do: [{ tap: "Date range", then: "range", on: "Date" }] },
        { text: "Pick the first day, and the last day.", do: [{ show: "dates", on: "first", look: "From*" }] },
        { text: "The ERP lists every day in between. Weekends and holidays are skipped for you.", do: [{ show: "days", on: "lists", look: "first:Skipped*" }, { ring: "first:Skipped*", on: "skipped", up: 1, pad: 5 }] },
        { text: "Then it counts the days left. Only those use your paid leave.", do: [{ ring: "4 days*", on: "counts", pad: 8 }] },
        { text: "Type your reason, and file it. It's one request, so your head answers once.", pause: 1, do: [{ show: "reason", on: "reason", look: "Reason*" }, { tap: "File leave", on: "file" }] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/offsets", "File Time Off")
        await openForm(page, "Leave")
        await category(page, "Vacation Leave")
        await shot(page, "leave")
        await page.getByText("Date range").click()
        await shot(page, "range")
        // Holy Week, with its three holidays
        const year = Number(day(0).slice(0, 4)) + 1
        const dates = page.locator("input[type=date]")
        await dates.nth(0).fill(`${year}-03-23`)
        await dates.nth(1).fill(`${year}-03-30`)
        await page.waitForTimeout(800)
        await shot(page, "dates")
        await scrollTo(page.getByText(/^Skipped/).first(), 0.4)
        await shot(page, "days")
        await page.getByPlaceholder("Reason for taking leave").fill("Family trip for Holy Week")
        await scrollTo(page.getByText(/^reason/i).last(), 0.4)
        await shot(page, "reason")
      },
    },
    "help-file-overtime": {
      number: "5.4",
      title: "How do I file overtime?",
      level: "basic",
      action: { label: "Open My Requests", to: "/offsets" },
      steps: [
        "In My Requests, press File Time Off / Overtime. It opens on Overtime.",
        "Set the date you worked, and when the overtime started and ended.",
        "The ERP counts the hours for you.",
        "Type what you did. Add a file if you have one, like the approval email.",
        "Press File overtime. HR decides if it's paid, or saved as Offset hours.",
      ],
      recap: ["File Time Off, Overtime", "Date, start and end", "What you did", "File overtime"],
      lines: [
        { text: "Worked longer than your hours? File it, so it counts.", pause: 0.5, do: [{ show: "page" }] },
        { text: "Tap File Time Off. The form opens on Overtime.", do: [{ tap: "first:File Time Off / Overtime", then: "form", how: "up", on: "Tap" }, { ring: "Overtime", on: "Overtime", up: 1 }] },
        { text: "Set the day you worked, when you started, and when you stopped.", do: [{ show: "day", on: "day", look: "Date worked*" }, { show: "times", on: "started", look: "Start time*" }] },
        { text: "It counts the hours for you.", do: [{ ring: "Derived:*", on: "counts", pad: 8 }] },
        { text: "Say what you did. You can attach a file too, like the approval email.", do: [{ show: "reason", on: "Say", look: "Reason*" }, { ring: "Attach files", on: "attach", up: 1 }] },
        { text: "Tap File overtime. Your head answers first. Then HR pays it, or saves it as hours off.", do: [{ tap: "File overtime", then: "filed", how: "down", on: "Tap" }, { ring: "Waiting on*", on: "head", pad: 6 }] },
        { text: "So: the day, the time, what you did, then File overtime.", recap: true, pause: 1 },
      ],
      async record({ open, shot }) {
        const page = await open("ben", "/offsets", "File Time Off")
        await shot(page, "page")
        await openForm(page)
        await shot(page, "form")
        await page.locator("input[type=date]").fill(day(-4))
        await shot(page, "day")
        await times(page, "18:00", "21:00")
        await shot(page, "times")
        await page.getByPlaceholder(/Reason for the overtime/).fill("Loaded the truck for the early delivery.")
        await shot(page, "reason")
        await button(page, "File overtime").click()
        await page.waitForTimeout(6500)
        await shot(page, "filed")
      },
    },
    "help-follow-request": {
      number: "5.5",
      title: "Where is my request now?",
      level: "basic",
      action: { label: "Open My Requests", to: "/offsets" },
      steps: [
        "Open My Requests. Each request says who it waits on.",
        "Your department head answers first, then HR.",
        "When HR approves, the hours are taken from your balance, and you get a notice.",
        "Pick another month at the top to see older or later requests.",
      ],
      lines: [
        { text: "You filed a request. Who has it now?", pause: 0.5, do: [{ show: "head" }] },
        { text: "Open My Requests. The status tells you who it's waiting on. Here, it's Hugo, Ana's head.", do: [{ ring: "Waiting on*", on: "status", pad: 6 }] },
        { text: "When Hugo approves it, it moves on, and waits for HR.", do: [{ show: "hr", on: "moves" }, { ring: "With HR", on: "waits", pad: 6 }] },
        { text: "When HR approves, it's done. The hours come off your balance.", do: [{ show: "done", on: "done" }, { ring: "first:SIL", on: "balance", up: 1, pad: 6 }] },
        { text: "You get a notice each time someone answers.", do: [] },
        { text: "Looking for another month? Change it here.", pause: 1, do: [{ ring: ["Month", "css:main button:has(.lucide-layout-grid)"], on: "Change", pad: 8 }] },
      ],
      async record({ open, shot }) {
        const filed = await db(async (client) => {
          await client.query("set session_replication_role = replica")
          await client.query("delete from public.sil_leaves")
          await client.query("delete from public.approval_answers")
          await client.query("delete from public.approvals")
          await client.query("set session_replication_role = default")
          return { id: await people(client), kind: (await client.query("select id from public.hr_leave_categories where label = 'Vacation Leave'")).rows[0].id }
        })
        await as("ana", "POST", "sil_leaves", { employee_id: filed.id.ana, date: day(soon()), hours: 8, start_time: "08:30", end_time: "17:30", reason: "Family errand", status: "PENDING", category_id: filed.kind, head_id: filed.id.hugo })
        const page = await open("ana", "/offsets", /waiting on/i)
        await shot(page, "head")
        for (const [who, name] of [["hugo", "hr"], ["finn", "done"]]) {
          const approver = await open(who, "/approvals/all", "Ana Demo")
          await approver.getByText("Ana Demo").first().click()
          await approver.waitForTimeout(1500)
          await inWindow(approver).getByRole("button", { name: /^Approve/ }).last().click()
          await approver.waitForTimeout(2500)
          await page.reload()
          await page.waitForTimeout(3500)
          await shot(page, name)
        }
      },
    },
  },
}
