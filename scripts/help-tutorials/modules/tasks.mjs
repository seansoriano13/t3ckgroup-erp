import { button, inWindow, picture, plus } from "../screen.mjs"
import { seed } from "../seed.mjs"

const openForm = async (page) => {
  await plus(page).click()
  await page.getByText("Log Task", { exact: true }).last().click()
  await page.getByPlaceholder("Project / Campaign Title").waitFor()
  await page.waitForTimeout(500)
}

export default {
  seed,
  tutorials: {
    "help-log-a-task": {
      number: "3.1",
      title: "How do I log a task?",
      level: "basic",
      cover: 2,
      action: { label: "Open My Tasks", to: "/tasks" },
      steps: [
        "Press the + at the top, then Log Task.",
        "Type a title, and what you did or will do.",
        "Pick a Category. The list is for your department.",
        "Check Report To. Your department head is already there.",
        "Press Log Task. It starts as Incomplete, so you can still change it.",
      ],
      recap: ["Plus, then Log Task", "Title and what you did", "Category, and your head", "Log Task"],
      lines: [
        { text: "A task is a record of your work. Your head reads it, and grades it.", do: [{ show: "list" }] },
        { text: "Tap the plus, then Log Task.", do: [{ tap: "css:header button:has(.lucide-plus)", then: "plus", on: "plus" }, { tap: "Log Task", then: "form", how: "up", on: "Log" }] },
        { text: "Give it a short title. Then write what you did, or what you will do.", do: [{ show: "title", on: "title" }, { show: "words", on: "write" }] },
        { text: "Pick a category. You see the ones for your department.", do: [{ tap: "Category*", then: "categories", on: "Pick", look: "S-QUOTE*" }, { tap: "S-VISIT*", then: "category", on: "ones" }] },
        { text: "Report To is the head who will grade it. Yours is already filled in.", do: [{ ring: "Report to*", on: "Report", up: 1, pad: 8 }] },
        { text: "Tap Log Task, and it's saved. It starts as Incomplete, so you can still change it.", do: [{ tap: "Log Task", then: "logged", on: "Tap" }, { ring: "first:Incomplete", on: "Incomplete" }] },
        { text: "So: tap the plus, type a title, pick a category, and tap Log Task.", recap: true, pause: 1 },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/tasks", "Quotation for Sample Harbor")
        await shot(page, "list")
        await plus(page).click()
        await shot(page, "plus")
        await page.getByText("Log Task", { exact: true }).last().click()
        await page.waitForTimeout(900)
        await shot(page, "form")
        await page.getByPlaceholder("Project / Campaign Title").fill("Visit to Sample Bridge")
        await shot(page, "title")
        await page.getByPlaceholder(/Add description/).fill("Meet the engineer and measure the walkway.")
        await shot(page, "words")
        await page.getByText("Category").first().click()
        await shot(page, "categories")
        await page.getByText(/Client visit/).last().click()
        await shot(page, "category")
        await inWindow(page).getByRole("button", { name: "Log Task" }).click()
        await page.getByText("Visit to Sample Bridge").first().waitFor()
        await page.waitForTimeout(1500)
        await shot(page, "logged")
      },
    },
    "help-task-pictures": {
      number: "3.2",
      title: "How do I add pictures to a task?",
      level: "basic",
      action: { label: "Open My Tasks", to: "/tasks" },
      steps: [
        "In Log Task, press Attach images. In a task that you already logged, press Add Images.",
        "Pick from your phone or computer, or take a photo. On a PC, you can also paste a screenshot with Ctrl+V.",
        "A task can have up to 5 pictures, 5 MB each.",
        "Press the X on a picture to take it out.",
      ],
      lines: [
        { text: "A picture is the easiest proof of your work.", pause: 0.5, do: [{ show: "form" }, { look: "Attach images", on: "picture" }] },
        { text: "When you log a task, tap Attach images, and pick one or take a photo.", do: [{ tap: "Attach images", then: "one", on: "Attach", look: "css:img:nth(0)" }] },
        { text: "Add more if you need them. You can have up to five, and each can be five megabytes.", do: [{ show: "two", on: "more" }, { ring: "css:[role=dialog] img:nth(1)", on: "five", up: 1, pad: 8 }] },
        { text: "On a PC, you can paste a screenshot too, with Control and V.", do: [{ ring: "or paste", on: "paste", pad: 8 }] },
        { text: "Already logged the task? Open it, and tap Add Images.", pause: 1, do: [{ show: "task", how: "side", on: "Open" }, { ring: "Add Images*", on: "Add", up: 1, pad: 4 }] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/tasks", "Quotation for Sample Harbor")
        await openForm(page)
        await page.getByPlaceholder("Project / Campaign Title").fill("Visit to Sample Tower")
        await shot(page, "form")
        const files = inWindow(page).locator("input[type=file]").first()
        await files.setInputFiles(await picture(page, "tower", "Sample Tower.jpg"))
        await page.waitForTimeout(2000)
        await shot(page, "one")
        await files.setInputFiles(await picture(page, "roof", "Roof.jpg"))
        await page.waitForTimeout(2000)
        await shot(page, "two")
        const task = await open("ana", "/tasks", "Quotation for Sample Harbor")
        await task.getByText("Quotation for Sample Harbor").click()
        await task.getByText(/Add Images/).waitFor()
        await task.waitForTimeout(600)
        await shot(task, "task")
      },
    },
    "help-submit-a-task": {
      number: "3.3",
      title: "How do I submit my task?",
      level: "basic",
      action: { label: "Open My Tasks", to: "/tasks" },
      steps: [
        "Open the task from My Tasks.",
        "Check that it says what you did, and that its pictures are there.",
        "Press Submit for Review.",
        "It goes to the head under Reported To. Its status becomes Awaiting Approval.",
      ],
      lines: [
        { text: "Finished your task? Send it to your head.", pause: 0.5, do: [{ show: "list" }] },
        { text: "Open it from My Tasks. Check that it says what you did.", do: [{ tap: "Quotation for Sample Harbor", then: "task", how: "up", on: "Open" }] },
        { text: "Reported To shows who gets it. For Ana, that's Hugo, her department head.", do: [{ ring: ["Reported to", "Hugo Demo"], on: "Reported", pad: 10 }] },
        { text: "Tap Submit for Review.", do: [{ tap: "Submit for Review", then: "sent", how: "down", on: "Submit", look: "Quotation for Sample*" }] },
        { text: "Its status is now Awaiting Approval. Hugo gets it in his approvals.", do: [{ ring: "first:Awaiting Approval", on: "Awaiting" }, { person: "Hugo, department head", show: "hugo", how: "side", on: "Hugo", look: "Quotation for Sample*" }] },
        { text: "You'll get a notice when he answers.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/tasks", "Quotation for Sample Harbor")
        await shot(page, "list")
        await page.getByText("Quotation for Sample Harbor").click()
        await button(page, /Submit for Review/).waitFor()
        await page.waitForTimeout(700)
        await shot(page, "task")
        await button(page, /Submit for Review/).click()
        await page.waitForTimeout(6500)
        await shot(page, "sent")
        const hugo = await open("hugo", "/approvals/all", /Quotation for Sample/)
        await shot(hugo, "hugo")
      },
    },
    "help-task-status": {
      number: "3.4",
      title: "What does each task status mean?",
      level: "basic",
      action: { label: "Open My Tasks", to: "/tasks" },
      steps: [
        "Incomplete: only logged. You can still change it, and nobody grades it yet.",
        "Awaiting Approval: your head has it, and will grade it from 1 to 5.",
        "Not Approved: your head returned it, with a reason. Fix it and submit it again.",
        "Completed: your head graded it. HR checks it next.",
        "Completed and Verified: HR checked it too. It's finished.",
      ],
      lines: [
        { text: "Every task has a status, so you always know whose turn it is.", do: [{ show: "list" }, { look: "Weekly pipeline report", on: "always" }] },
        { text: "Incomplete means it's still with you. Nobody grades it until you submit it.", do: [{ ring: "Incomplete", on: "Incomplete" }] },
        { text: "Awaiting Approval means that your head has it.", do: [{ ring: "Awaiting Approval", on: "Awaiting" }] },
        { text: "Not Approved means your head returned it. Read the reason, fix it, and submit it again.", do: [{ ring: "Not Approved", on: "Not" }] },
        { text: "Completed means your head gave it a grade, from one to five.", do: [{ show: "graded", how: "up", on: "Completed", look: "Performance grade" }, { ring: "Performance grade", on: "grade", up: 2 }] },
        { text: "Last, HR checks it. When you see Verified, it's finished.", do: [{ show: "verified", on: "HR" }, { ring: "first:Verified", on: "Verified" }] },
        { text: "You, your head, then HR. That's the whole way.", pause: 1, do: [{ rows: [["You", "Incomplete"], ["Your head", "Awaiting Approval, then Completed"], ["HR", "Verified"]], says: ["You", "head", "HR"], on: "You" }] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/tasks", "Quotation for Sample")
        await shot(page, "list")
        await page.getByText("Follow up with Sample Clinic").click()
        await page.getByText(/performance grade/i).waitFor()
        await page.waitForTimeout(600)
        await shot(page, "graded")
        const other = await open("ana", "/tasks", "Client visit in the north")
        await other.getByText("Client visit in the north").click()
        await other.getByText(/performance grade/i).waitFor()
        await other.waitForTimeout(600)
        await shot(other, "verified")
      },
    },
  },
}
