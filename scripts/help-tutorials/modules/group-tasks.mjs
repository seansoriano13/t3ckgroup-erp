import { button, scrollTo } from "../screen.mjs"
import { at, groupTasks, seed } from "../seed.mjs"

export const tick = (page, words) => page.getByText(words, { exact: true }).locator("xpath=preceding::button[1]").click()
/** Picks a day, and a time when it asks for one, in the form's own date window. */
export async function pickDate(page, placeholder, day, time) {
  await page.getByPlaceholder(placeholder).click()
  await page.waitForTimeout(400)
  if (new Date(day).getMonth() !== new Date().getMonth()) await page.locator(".react-datepicker__navigation--next").click()
  await page.locator(`.react-datepicker__day--0${day.slice(8, 10)}:not(.react-datepicker__day--outside-month)`).click()
  if (time) await page.locator(".react-datepicker__time-list-item", { hasText: time }).first().click()
  // Escape would close the whole form
  await page.waitForTimeout(300)
  if (await page.locator(".react-datepicker").isVisible()) await page.getByPlaceholder("Group Task Title").click()
  await page.waitForTimeout(300)
}
export async function fillNew(page) {
  await page.locator("main").getByRole("button", { name: /create|new|add/i }).first().click()
  await page.getByPlaceholder("Group Task Title").waitFor()
  await page.waitForTimeout(600)
}

export default {
  async seed() {
    await seed()
    await groupTasks()
  },
  tutorials: {
    "help-group-task-part": {
      number: "4.1",
      title: "How do I do my part in a Group Task?",
      level: "basic",
      action: { label: "Open Group Tasks", to: "/group-tasks" },
      steps: [
        "Open Group Tasks, and press the task.",
        "Your part is under your name, marked You.",
        "Tick each item on your checklist when it's done.",
        "Add a file if there is something to show.",
        "Press Submit for Review. When everyone is done, the Evaluator rates the work.",
      ],
      recap: ["Open the Group Task", "Tick your checklist", "Submit for Review"],
      lines: [
        { text: "A Group Task is one job that several people share. Each person has a part.", do: [{ show: "list" }, { look: "Prepare the client day", on: "Each" }] },
        { text: "Open Group Tasks, and tap the one you're in.", do: [{ tap: "Prepare the client day", then: "task", how: "up", on: "tap" }] },
        { text: "Your part is under your name. Ana's part is to invite the clients.", do: [{ ring: ["Specific task", "Invite the clients"], on: "part", pad: 12 }] },
        { text: "Tick each item as you finish it. Everyone in the task can see how far you are.", do: [{ show: "one", on: "Tick", look: "Checklist" }, { show: "two", on: "item" }, { show: "three", on: "finish" }] },
        { text: "All done? Tap Submit for Review. It stays gray until every item is ticked.", do: [{ show: "bottom", on: "All" }, { tap: "Submit for Review", on: "Submit" }] },
        { text: "Your part now says Done. When everyone is done, the work gets rated.", do: [{ show: "done", on: "Your", look: "first:Done" }, { ring: "first:Done", on: "Done" }] },
        { text: "So: open it, tick your checklist, and submit your part.", recap: true, pause: 1 },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/group-tasks", "Prepare the client day")
        await shot(page, "list")
        await page.getByText("Prepare the client day").click()
        await page.getByText("Write the invitation").waitFor()
        await page.waitForTimeout(800)
        await shot(page, "task")
        for (const [name, words] of [["one", "Write the invitation"], ["two", "Send it to five clients"], ["three", "Confirm who is coming"]]) {
          await tick(page, words)
          await page.waitForTimeout(900)
          await shot(page, name)
        }
        const submit = button(page, /Submit for Review/)
        await scrollTo(submit, 0.6)
        await shot(page, "bottom")
        await submit.click()
        await page.waitForTimeout(6500)
        await scrollTo(page.getByText("Ana Demo").nth(1), 0.3)
        await shot(page, "done")
      },
    },
    "help-group-task-new": {
      number: "4.2",
      title: "How do I create a Group Task?",
      level: "basic",
      action: { label: "Open Group Tasks", to: "/group-tasks" },
      steps: [
        "This is for department heads, HR and Super Admins.",
        "In Group Tasks, press the red +. On a PC, it says Create Group Task.",
        "Type a title, and what the group should finish.",
        "Set the Target Due Date and the Start Date.",
        "Under Members, choose a person, then type what their part is. Press Add for each next person.",
        "Press Create. Every member gets a notice.",
      ],
      recap: ["The red plus", "Title and dates", "Each member, and their part", "Create"],
      lines: [
        { text: "Heads and HR can give one job to several people.", pause: 0.5, do: [{ show: "list" }, { person: "Hugo, department head", on: "HR" }] },
        { text: "In Group Tasks, tap the red plus.", do: [{ tap: "css:main button:has(.lucide-plus)", then: "form", how: "up", on: "plus" }] },
        { text: "Type a title. Then set when it's due, and when it starts.", do: [{ show: "title", on: "title" }, { show: "due", on: "due", look: "Target due date*" }, { show: "start", on: "starts", look: "Start date*" }] },
        { text: "Now add the members. Choose a person, and type exactly what they should do.", do: [{ show: "member", on: "members", look: "Assignee*" }, { show: "part", on: "type", look: "Specific task" }] },
        { text: "Tap Add for the next person. Each one gets a part of their own.", do: [{ tap: "Add", then: "second", on: "Add", look: "Members*" }] },
        { text: "Tap Create. Everyone gets a notice, and sees it in Group Tasks.", do: [{ tap: "Create", then: "made", how: "down", on: "Create" }] },
        { text: "So: the red plus, a title and dates, then a part for each person.", recap: true, pause: 1 },
      ],
      async record({ open, shot }) {
        const page = await open("hugo", "/group-tasks", "Prepare the client day")
        await shot(page, "list")
        await fillNew(page)
        await shot(page, "form")
        await page.getByPlaceholder("Group Task Title").fill("Open the new showroom")
        await page.getByPlaceholder(/overview of the group task/).fill("Get the room ready for the first visitors.")
        await shot(page, "title")
        await pickDate(page, "Required due date & time", at(4).slice(0, 10), "5:00 PM")
        await shot(page, "due")
        await pickDate(page, "Required start date", at(0).slice(0, 10))
        await shot(page, "start")
        const member = async (who, what) => {
          await page.getByText(/^Select Employee/).last().click()
          await page.waitForTimeout(400)
          await page.getByRole("option", { name: new RegExp(who) }).first().click().catch(() => page.getByText(who).last().click())
          await page.waitForTimeout(300)
          return page.getByPlaceholder("What exactly are they responsible for?").last().fill(what)
        }
        await member("Ana Demo", "Invite the first clients.")
        await scrollTo(page.getByText(/^assignee/i).last(), 0.3)
        await shot(page, "member")
        await scrollTo(page.getByText(/^specific task$/i).last(), 0.4)
        await shot(page, "part")
        await page.getByText("Add", { exact: true }).last().click()
        await page.waitForTimeout(500)
        await member("Ben Demo", "Move the display racks.")
        await scrollTo(page.getByText(/^members/i).last(), 0.15)
        await shot(page, "second")
        await page.getByRole("button", { name: "Create", exact: true }).last().click()
        await page.waitForTimeout(7000)
        await shot(page, "made")
      },
    },
    "help-group-task-evaluator": {
      number: "4.3",
      title: "Who rates a Group Task?",
      level: "basic",
      action: { label: "Open Group Tasks", to: "/group-tasks" },
      steps: [
        "The Evaluator rates the members when the work is done.",
        "When you create the Group Task, press Add Evaluator and choose a person.",
        "If you choose nobody, you are the one who rates it.",
        "The task shows the name after Evaluated by.",
        "When every member is done, the Evaluator gets a notice and finds it under To evaluate.",
      ],
      lines: [
        { text: "When a Group Task is done, one person rates the work. That's the Evaluator.", do: [{ show: "list" }, { look: "Prepare the client day", on: "rates" }] },
        { text: "You choose that person when you create the task. Tap Add Evaluator, and pick a name.", do: [{ show: "form", how: "up", on: "create", look: "Add Evaluator" }, { tap: "Add Evaluator", then: "names", on: "Add", look: "Add Evaluator" }, { show: "picked", on: "name", look: "Cara Demo" }] },
        { text: "Leave it empty, and it's you. The one who creates the task rates it.", do: [{ show: "form", on: "empty" }, { ring: "Evaluator: who*", on: "you", up: 1, pad: 8 }] },
        { text: "Not sure who it is? Open the task. The name is after Evaluated by.", do: [{ show: "task", how: "side", on: "Open" }, { ring: "Evaluated by", on: "after", up: 1, pad: 6 }] },
        { text: "When every member is done, the Evaluator gets a notice, and finds it under To evaluate.", pause: 1, do: [{ show: "list", on: "notice" }, { ring: "To evaluate", on: "To", pad: 4 }] },
      ],
      async record({ open, shot }) {
        const page = await open("hugo", "/group-tasks", "Prepare the client day")
        await shot(page, "list")
        await fillNew(page)
        await page.getByPlaceholder("Group Task Title").fill("Open the new showroom")
        await shot(page, "form")
        await page.getByText("Add Evaluator").click()
        await page.waitForTimeout(500)
        await shot(page, "names")
        await page.getByText("Cara Demo", { exact: true }).last().click()
        await page.waitForTimeout(500)
        if (await page.getByPlaceholder(/Search people/).isVisible()) await page.getByPlaceholder("Group Task Title").click({ force: true })
        await shot(page, "picked")
        const task = await open("ana", "/group-tasks", "Prepare the client day")
        await task.getByText("Prepare the client day").click()
        await task.getByText(/evaluated by/i).waitFor()
        await task.waitForTimeout(800)
        await shot(task, "task")
      },
    },
  },
}
