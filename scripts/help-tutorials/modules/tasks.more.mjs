import { button, inWindow, plus, scrollTo } from "../screen.mjs"
import { tick } from "./group-tasks.mjs"
import { answer, as, at, db, people, put, remove, seed, task, ticks } from "../seed.mjs"

const action = { label: "Open My Tasks", to: "/tasks" }
const openForm = async (page) => {
  await plus(page).click()
  await page.getByText("Log Task", { exact: true }).last().click()
  await page.getByPlaceholder("Project / Campaign Title").waitFor()
  await page.waitForTimeout(500)
}
/** My Tasks of one person, with one task open. */
const openTask = async (open, who, title) => {
  const page = await open(who, "/tasks", title)
  await page.getByText(title).first().click()
  await page.getByText(/^priority$/i).last().waitFor()
  await page.waitForTimeout(1300)
  return page
}
/** Marks the round box of a step, so a video can tap it. */
const lastStep = (page, words) => page.getByText(words, { exact: true }).last().locator("xpath=preceding::button[1]").evaluate((el) => el.classList.add("last-step"))
const history = async (page) => {
  await inWindow(page).getByText("History", { exact: true }).click()
  await page.waitForTimeout(900)
  await scrollTo(inWindow(page).getByText("History", { exact: true }), 0.3)
}
const pickCategory = async (page) => {
  await page.getByText("Category").first().click()
  await page.getByText(/Client visit/).last().click()
}

export default {
  async seed() {
    await seed()
    await task("ana", "Inspect the Sample Bridge anchors", { status: "INCOMPLETE", checklist: ticks(["Measure the walkway", true], ["Take pictures", true], ["Send the report", false]) })
  },
  tutorials: {
    "help-task-checklist": {
      number: "3.5",
      title: "How do I use a checklist in a task?",
      level: "everyday",
      cover: 2,
      action,
      steps: [
        "In Log Task, press Add checklist and type the first item.",
        "Press Enter for the next one. You can also paste a list: each line becomes an item.",
        "An item can have its own due date and a remark.",
        "Is it long? Press Add section to split it in parts, like Phase 1 and Phase 2.",
        "Tick the items in the task as you finish them. Tick them all before you submit it.",
      ],
      lines: [
        { text: "Does your task have many small steps? Give it a checklist.", do: [{ show: "form" }] },
        { text: "In Log Task, tap Add checklist, and type the first step.", do: [{ tap: "+ Add checklist", then: "one", on: "tap", look: "css:input[data-item-input]:nth(0)" }] },
        { text: "Press Enter for the next one. If you paste a list, each line becomes a step.", do: [{ show: "three", on: "next", look: "css:input[data-item-input]:nth(1)" }] },
        { text: "Is it a long one? Tap Add section to split it into parts.", do: [{ ring: "Add section*", on: "Add", pad: 6 }] },
        { text: "Later, open the task, and tick each step when it's done.", do: [{ show: "task", how: "side", on: "open" }, { tap: "css:button.last-step", then: "ticked", on: "tick", look: "Send the report" }] },
        { text: "You can submit the task when every step has its tick.", pause: 1, do: [{ ring: "Submit for Review", on: "submit", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/tasks", "Quotation for Sample Harbor")
        await openForm(page)
        await page.getByPlaceholder("Project / Campaign Title").fill("Prepare the Sample Tower visit")
        await shot(page, "form")
        await page.getByText("Add checklist").click()
        await page.locator("input[data-item-input]:visible").first().fill("Call the engineer")
        await shot(page, "one")
        for (const step of ["Pack the harness", "Bring the drawings"]) {
          await page.locator("input[data-item-input]:visible").last().press("Enter")
          await page.waitForTimeout(300)
          await page.locator("input[data-item-input]:visible").last().fill(step)
        }
        await shot(page, "three")
        const own = await openTask(open, "ana", "Inspect the Sample Bridge anchors")
        await lastStep(own, "Send the report")
        await shot(own, "task")
        await tick(own, "Send the report")
        await own.waitForTimeout(1800)
        await shot(own, "ticked")
        await put("tasks set checklist = $1 where project_title = 'Inspect the Sample Bridge anchors'", [JSON.stringify(ticks(["Measure the walkway", true], ["Take pictures", true], ["Send the report", false]))])
      },
    },
    "help-task-create-more": {
      number: "3.6",
      title: "How do I log many tasks quickly?",
      level: "everyday",
      action,
      steps: [
        "In Log Task, tick Create more at the bottom.",
        "Fill in the first task and press Log Task. It's saved, and the form stays open, empty again.",
        "Report To stays the same. Fill in the next one.",
        "On your last one, untick Create more before you press Log Task, or just press Cancel after it.",
      ],
      lines: [
        { text: "Did you do five things today? You don't have to open the form five times.", do: [{ show: "form" }] },
        { text: "At the bottom of Log Task, tick Create more.", do: [{ tap: "Create more", then: "more", on: "Create" }] },
        { text: "Fill in the first one, and tap Log Task.", do: [{ show: "filled", on: "first", look: "css:[role=dialog] input" }, { tap: "Log Task", then: "empty", on: "Log" }] },
        { text: "It's saved, and the form is empty again for the next one.", do: [{ look: "New task", on: "empty" }] },
        { text: "Your head stays filled in. Just type, pick a category, and go on.", do: [{ ring: "Report to*", on: "head", up: 1, pad: 8 }] },
        { text: "Finished? Close the form. Each task is in your list.", pause: 1, do: [{ show: "list", how: "down", on: "list" }] },
      ],
      async record({ open, shot, db }) {
        const page = await open("ana", "/tasks", "Quotation for Sample Harbor")
        await openForm(page)
        await shot(page, "form")
        await page.getByText("Create more").click()
        await shot(page, "more")
        for (const [i, title] of ["Visit to Sample Bridge", "Call Sample Clinic"].entries()) {
          await page.getByPlaceholder("Project / Campaign Title").fill(title)
          await page.getByPlaceholder(/Add description/).fill("Talked about the delivery date.")
          await pickCategory(page)
          if (!i) await shot(page, "filled")
          await inWindow(page).getByRole("button", { name: "Log Task" }).click()
          await page.waitForTimeout(2500)
          if (!i) await shot(page, "empty")
        }
        const list = await open("ana", "/tasks", "Call Sample Clinic")
        await shot(list, "list")
        await remove("tasks where project_title in ('Visit to Sample Bridge', 'Call Sample Clinic')")
      },
    },
    "help-dictate": {
      number: "3.7",
      title: "Can I speak instead of typing?",
      level: "everyday",
      action,
      steps: [
        "In Log Task, press Dictate under the description. If your browser asks for the microphone, allow it.",
        "Speak in English, up to one minute. Your words are added after what is already there.",
        "Press Stop, then read it and fix what it heard wrong.",
        "The first time, the ERP tells you when your browser sends the sound to its own speech service to turn it into words.",
        "No Dictate button? Your browser can't do it. Try Chrome or Edge.",
      ],
      lines: [
        { text: "Your hands are full, or typing is slow? Say it.", do: [{ show: "form" }] },
        { text: "Under the description, tap Dictate. Allow the microphone if your browser asks.", do: [{ tap: "Dictate", then: "listening", on: "Dictate", look: "Stop" }] },
        { text: "Say what you did, in English. You have up to one minute.", do: [{ ring: "css:button:has(.lucide-square)", on: "Say", up: 1, pad: 6 }] },
        { text: "Tap Stop. Your words are in the description, after anything you typed.", do: [{ tap: "Stop", then: "done", on: "Stop", look: "Met the engineer*" }] },
        { text: "Read it before you save. Names and numbers can come out wrong.", do: [{ ring: "Met the engineer*", on: "Read", pad: 8 }] },
        { text: "No Dictate button? Your browser can't do it. Try Chrome or Edge.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/tasks", "Quotation for Sample Harbor")
        // A stand-in for the browser's own listener, which needs a microphone
        await page.addInitScript(() => {
          const said = "Met the engineer at the site and measured the walkway."
          const hears = (final) => Object.assign([{ transcript: said }], { isFinal: final })
          window.webkitSpeechRecognition = window.SpeechRecognition = class {
            start() {
              setTimeout(() => this.onstart?.(), 50)
              setTimeout(() => this.onresult?.({ resultIndex: 0, results: [hears(false)] }), 200)
            }
            stop() {
              this.onresult?.({ resultIndex: 0, results: [hears(true)] })
              this.onend?.()
            }
            abort() {}
          }
        })
        await page.reload()
        await page.getByText("Quotation for Sample Harbor").waitFor()
        await openForm(page)
        await page.getByPlaceholder("Project / Campaign Title").fill("Visit to Sample Bridge")
        await shot(page, "form")
        await page.getByText("Dictate", { exact: true }).click()
        await page.waitForTimeout(1200)
        await shot(page, "listening")
        await page.getByText("Stop", { exact: true }).click()
        await page.waitForTimeout(800)
        await shot(page, "done")
      },
    },
    "help-find-old-task": {
      number: "3.8",
      title: "How do I find an old task?",
      level: "everyday",
      action,
      steps: [
        "In My Tasks, type a word in Search tasks. It looks at the title and the description.",
        "Not there? Press Filters. The list shows one year at first, so pick another year, or a month or a day.",
        "You can also choose a status or a priority there.",
        "At the bottom of a long list, press Load older tasks.",
        "Still nothing? Press Clear all in Filters. A filter may be hiding it.",
      ],
      lines: [
        { text: "You logged it months ago, and now you need it again.", do: [{ show: "list" }] },
        { text: "Type one word of it in Search tasks. It looks in the title and in the text.", do: [{ show: "found", on: "Type", look: "css:main input" }, { ring: "Follow up with Sample Clinic", on: "looks", up: 2 }] },
        { text: "Not there? Tap Filters. The list only shows this year.", do: [{ tap: "css:main button:has(.lucide-sliders-horizontal)", then: "filters", how: "up", on: "Filters" }, { ring: "Yearly", on: "year", up: 2, pad: 6 }] },
        { text: "Pick another year there, or a status, like Completed.", do: [{ ring: "Any status", on: "status", up: 1, pad: 6 }] },
        { text: "With a long list, go to the bottom, and tap Load older tasks.", do: [{ show: "older", how: "down", on: "bottom", look: "Load older tasks" }, { ring: "Load older tasks", on: "Load", pad: 6 }] },
        { text: "Still nothing? Tap Clear all in Filters. One of them may be hiding it.", pause: 1, do: [{ show: "filters", on: "Still", look: "Clear all" }, { ring: "Clear all", on: "Clear", pad: 6 }] },
      ],
      async record({ open, shot, db }) {
        const page = await open("ana", "/tasks", "Quotation for Sample Harbor")
        await shot(page, "list")
        await page.getByPlaceholder("Search tasks").fill("clinic")
        await page.waitForTimeout(1200)
        await shot(page, "found")
        await page.locator("main button:has(.lucide-sliders-horizontal)").first().click()
        await page.getByText("Save filters as default").waitFor()
        await shot(page, "filters")
        // A long list, for its last button
        await db(async (client) => {
          const id = await people(client)
          await client.query("set session_replication_role = replica")
          await client.query(
            "insert into public.tasks (logged_by, reported_to, category_id, project_title, task_description, priority, status, start_at, created_at) select $1, $2, 'S-CALL', 'Client call ' || n, 'Asked about the delivery.', 'LOW', 'COMPLETED', now() - n * interval '1 day', now() - n * interval '1 day' from generate_series(1, 130) n",
            [id.ana, id.hugo],
          )
        })
        const long = await open("ana", "/tasks", /Client call/)
        await scrollTo(long.getByText("Load older tasks"), 0.6)
        await shot(long, "older")
        await remove("tasks where project_title like 'Client call %'")
      },
    },
    "help-task-chat": {
      number: "3.9",
      title: "How do I ask my head about a task?",
      level: "everyday",
      action,
      steps: [
        "Open the task and press the chat icon at the top, or go down to Activity. On a PC, the chat is beside the task.",
        "Type your message and press Send. The person who logged the task and the head can both read it.",
        "Attach a file if it helps.",
        "Each message is a notice for the other side, so you don't need to call.",
        "Under History, see every step of the task: who submitted it, returned it or graded it.",
      ],
      lines: [
        { text: "You have a question about one task. Ask it inside the task.", do: [{ show: "task" }] },
        { text: "Tap the chat icon at the top.", do: [{ tap: "css:[role=dialog] button:has(.lucide-message-circle)", then: "chat", how: "up", on: "chat" }] },
        { text: "Type your question, and tap Send. Your head gets a notice.", do: [{ show: "typed", on: "Type", look: "css:textarea" }, { tap: "Send", then: "sent", on: "Send", look: "Do you want*" }] },
        { text: "Hugo answers in the same place. So everything about the task stays with the task.", do: [{ show: "answered", on: "answers", look: "Yes, please*" }] },
        { text: "Under History, you can see who did what, and when.", pause: 1, do: [{ show: "history", on: "History", look: "css:.what-happened" }] },
      ],
      async record({ open, shot, db }) {
        const id = await task("ana", "Visit to Sample Bridge")
        await put("tasks set end_at = null where id = $1", [id])
        await db(async (client) => {
          const ana = (await people(client)).ana
          for (const [words, event, when] of [
            ["Task submitted by Ana Demo. Reported to: Hugo Demo.", { event: "TASK_CREATED", submittedById: ana, submittedByName: "Ana Demo" }, at(0, 9)],
            ["Ana Demo submitted task for review.", { event: "STATUS_CHANGE", old_status: "INCOMPLETE", new_status: "AWAITING APPROVAL" }, at(0, 10)],
          ]) await client.query("insert into public.task_activity (task_id, type, content, metadata, created_at) values ($1, 'SYSTEM', $2, $3, $4)", [id, words, JSON.stringify(event), when])
        })
        const page = await openTask(open, "ana", "Visit to Sample Bridge")
        await shot(page, "task")
        await page.locator("[role=dialog] button:has(.lucide-message-circle)").first().click()
        await page.waitForTimeout(1500)
        await shot(page, "chat")
        const box = page.locator("textarea").last()
        await box.fill("Do you want the drawings too?")
        await shot(page, "typed")
        await box.press("Enter")
        await page.waitForTimeout(2000)
        await shot(page, "sent")
        await db(async (client) => client.query("insert into public.task_activity (task_id, author_id, type, content) values ($1, $2, 'COMMENT', 'Yes, please. Send them before Friday.')", [id, (await people(client)).hugo]))
        const reopened = await openTask(open, "ana", "Visit to Sample Bridge")
        await reopened.locator("[role=dialog] button:has(.lucide-message-circle)").first().click()
        await reopened.waitForTimeout(1800)
        await shot(reopened, "answered")
        const again = await openTask(open, "ana", "Visit to Sample Bridge")
        await history(again)
        await inWindow(again).getByText(/Ana Demo/).last().evaluate((el) => el.classList.add("what-happened"))
        await shot(again, "history")
        await remove("tasks where id = $1", [id])
      },
    },
    "help-task-to-group": {
      number: "3.10",
      title: "A task needs more people. Do I start again?",
      level: "everyday",
      cover: 2,
      action,
      steps: [
        "For heads, HR and Super Admins. A head can do it for their own department and for tasks that report to them. Not one? Ask your head to do it.",
        "Open the task while it's Incomplete or Not Approved. Press More, then Convert to Group Task.",
        "The person who logged it is the first member. Tick who else should join.",
        "Press Convert. The task leaves My Tasks, and becomes a Group Task with the same details, checklist and chat.",
        "A task that came from an SOR's stage can't be converted.",
      ],
      lines: [
        { text: "One person logged it, but it needs a team. You don't have to start again.", do: [{ person: "Hugo, department head", show: "task", on: "One" }] },
        { text: "Heads and HR can turn it into a Group Task. Open it, and tap More.", do: [{ tap: "More", then: "more", on: "More" }] },
        { text: "Then tap Convert to Group Task.", do: [{ tap: "Convert to Group Task", then: "people", how: "up", on: "Convert" }] },
        { text: "The one who logged it is in already. Tick the others, and tap Convert.", do: [{ show: "picked", on: "Tick", look: "Ben Demo" }, { tap: "Convert", then: "group", how: "up", on: "Convert" }] },
        { text: "The details, the checklist, and the chat all move with it.", do: [{ look: "Inspect the Sample*", on: "details" }, { look: "Send the report", on: "checklist" }] },
        { text: "Not a head? Ask yours to do it.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await put("tasks set end_at = null where project_title = 'Inspect the Sample Bridge anchors'")
        const page = await open("hugo", "/tasks", "Inspect the Sample Bridge anchors")
        await page.getByText("Inspect the Sample Bridge anchors").first().click()
        await inWindow(page).getByText("More", { exact: true }).waitFor()
        await page.waitForTimeout(1200)
        await shot(page, "task")
        await inWindow(page).getByText("More", { exact: true }).click()
        await page.waitForTimeout(400)
        await shot(page, "more")
        await page.getByText("Convert to Group Task").last().click()
        await page.getByText("Ben Demo").last().waitFor()
        await shot(page, "people")
        await page.getByText("Ben Demo").last().click()
        await page.getByText("Leo Demo").last().click()
        await shot(page, "picked")
        await page.getByRole("button", { name: "Convert", exact: true }).click()
        await page.waitForTimeout(4500)
        await shot(page, "group")
      },
    },
    "help-submit-gray": {
      number: "3.11",
      title: "Why can't I press Submit for Review?",
      level: "tricky",
      cover: 1,
      action,
      steps: [
        "The task has a checklist, and at least one item has no tick yet.",
        "Finish it and tick it. The button works as soon as the last item has its tick.",
        "An item that isn't needed anymore? Press Edit (the pencil on a phone), take it out of the checklist, and press Save.",
      ],
      lines: [
        { text: "You finished your task, but you can't submit it. The button is faded.", do: [{ show: "gray" }, { ring: "Submit for Review", on: "button", pad: 6 }] },
        { text: "Look at its checklist. One step has no tick.", do: [{ ring: "Send the report", on: "step", up: 2, pad: 4 }] },
        { text: "Is it done? Tick it, and the button works again.", do: [{ tap: "css:button.last-step", then: "ready", on: "Tick", look: "Send the report" }, { ring: "Submit for Review", on: "button", pad: 6 }] },
        { text: "Is that step not needed anymore? Tap the pencil, take it out, and save.", pause: 1, do: [{ show: "gray", on: "Is" }, { ring: "css:[role=dialog] button:has(.lucide-pen-line)", on: "pencil", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await task("ana", "Prepare the Sample Clinic visit", { status: "INCOMPLETE", words: "Get everything ready for the visit.", checklist: ticks(["Call the engineer", true], ["Pack the harness", true], ["Send the report", false]) })
        const page = await openTask(open, "ana", "Prepare the Sample Clinic visit")
        await lastStep(page, "Send the report")
        await shot(page, "gray")
        await tick(page, "Send the report")
        await page.waitForTimeout(1800)
        await shot(page, "ready")
      },
    },
    "help-recall-task": {
      number: "3.12",
      title: "I submitted it too early. Can I take it back?",
      level: "tricky",
      action,
      steps: [
        "Open the task. While it's Awaiting Approval, press Recall.",
        "It goes back to Incomplete, and you can change it.",
        "Fix it, then press Submit for Review again.",
        "Already graded? Then Recall is gone. Ask your head to change the grade, or HR to return the task.",
      ],
      lines: [
        { text: "You submitted your task, and then you saw a mistake.", do: [{ show: "task" }] },
        { text: "You can't change it while your head has it. So tap Recall.", do: [{ tap: "Recall", then: "back", how: "down", on: "Recall", look: "Visit to Sample Tower" }] },
        { text: "It's Incomplete again, so it's yours to change.", do: [{ show: "open", how: "up", on: "yours" }, { ring: "Incomplete", on: "change", pad: 5 }] },
        { text: "Fix it, and tap Submit for Review.", do: [{ tap: "Submit for Review", on: "Submit" }] },
        { text: "This works until your head grades it. After that, ask your head.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        const page = await openTask(open, "ana", "Visit to Sample Tower")
        await shot(page, "task")
        await inWindow(page).getByRole("button", { name: /Recall/ }).click()
        await page.waitForTimeout(6500)
        await shot(page, "back")
        const again = await openTask(open, "ana", "Visit to Sample Tower")
        await shot(again, "open")
        await put("tasks set status = 'AWAITING APPROVAL' where project_title = 'Visit to Sample Tower'")
      },
    },
    "help-task-returned": {
      number: "3.13",
      title: "My head returned my task. What now?",
      level: "tricky",
      action,
      steps: [
        "Its status is Not Approved. The notice in your bell says why.",
        "You can also read the reason in the task, under History.",
        "Press the pencil to change the task, or add the missing pictures.",
        "Press Submit for Review again. It goes back to your head.",
      ],
      recap: ["Read why, under History", "Fix the task", "Submit for Review again"],
      lines: [
        { text: "Your task says Not Approved. Don't worry, it isn't lost.", do: [{ show: "list", look: "Weekly pipeline report" }, { ring: "Not Approved", on: "Not", pad: 5 }] },
        { text: "Open it, and go down to History. Your head's reason is there.", do: [{ tap: "Weekly pipeline report", then: "task", how: "up", on: "Open" }, { show: "why", on: "History" }, { ring: "Please add the numbers*", on: "reason", pad: 8 }] },
        { text: "Tap the pencil, and fix what your head asked for.", do: [{ show: "task", on: "Tap" }, { tap: "css:[role=dialog] button:has(.lucide-pen-line)", on: "pencil" }] },
        { text: "Then tap Submit for Review. It's back with your head.", do: [{ tap: "Submit for Review", on: "Submit" }] },
        { text: "So: read why, fix it, and submit it again.", recap: true, pause: 1 },
      ],
      async record({ open, shot, db }) {
        await remove("tasks where project_title = 'Weekly pipeline report'")
        await task("ana", "Weekly pipeline report", { words: "Sent the report to the team.", category: "S-CALL" })
        await answer(open, "hugo", "Weekly pipeline report", "Return", { words: "Please add the numbers for this week." })
        const page = await open("ana", "/tasks", "Weekly pipeline report")
        await shot(page, "list")
        const own = await openTask(open, "ana", "Weekly pipeline report")
        await shot(own, "task")
        await history(own)
        await shot(own, "why")
      },
    },
    "help-hr-returned": {
      number: "3.14",
      title: "HR returned my graded task. What do I press?",
      level: "tricky",
      cover: 2,
      action,
      steps: [
        "Your head graded it, and then HR returned it. Its status is Not Approved.",
        "Read why under History, or in the notice in your bell.",
        "Press Resubmit for Review. The old grade is taken off and the task is Incomplete again, so you can change it.",
        "Fix it, then press Submit for Review. Your head grades it again, then HR checks it.",
      ],
      lines: [
        { text: "Your head already graded this task. Then HR sent it back.", do: [{ show: "task" }] },
        { text: "Look under History to see what HR needs.", do: [{ show: "why", on: "History" }, { ring: "Please add the pictures*", on: "needs", pad: 8 }] },
        { text: "Then tap Resubmit for Review. This opens the task again, so you can change it.", do: [{ show: "task", on: "Then" }, { tap: "Resubmit for Review", on: "Resubmit" }] },
        { text: "The old grade is gone, and the task is Incomplete.", do: [{ show: "open", how: "up", on: "gone" }, { ring: "Incomplete", on: "Incomplete", pad: 5 }] },
        { text: "Fix it, and tap Submit for Review. It goes to your head first, and then to HR.", pause: 1, do: [{ tap: "Submit for Review", on: "Submit" }] },
      ],
      async record({ open, shot }) {
        await task("ana", "Inspect the Sample Tower roof", { words: "Checked every anchor on the roof." })
        await answer(open, "hugo", "Inspect the Sample Tower roof", "Grade", { grade: 4 })
        await answer(open, "finn", "Inspect the Sample Tower roof", "Return", { words: "Please add the pictures of the anchors." })
        const page = await openTask(open, "ana", "Inspect the Sample Tower roof")
        await shot(page, "task")
        await history(page)
        await shot(page, "why")
        await inWindow(page).getByRole("button", { name: /Resubmit/ }).click()
        await page.waitForTimeout(2500)
        const again = await openTask(open, "ana", "Inspect the Sample Tower roof")
        await shot(again, "open")
      },
    },
    "help-delete-task": {
      number: "3.15",
      title: "Why can't I delete my task?",
      level: "tricky",
      action,
      steps: [
        "You can delete only your own task, and only while it's Incomplete. Press the trash can at the bottom of the task, then Confirm Deletion.",
        "Already submitted, and not graded yet? Press Recall first. It becomes Incomplete, and the trash can comes back.",
        "Graded or returned? Then there is no trash can, because it's part of the record. Ask your head or HR if it has to go.",
      ],
      lines: [
        { text: "You logged the same task twice, and want to delete one.", do: [{ show: "open" }] },
        { text: "While it's Incomplete, there's a trash can at the bottom. Tap it.", do: [{ ring: "Incomplete", on: "Incomplete", pad: 5 }, { tap: "css:[role=dialog] button:has(.lucide-trash-2)", on: "trash" }] },
        { text: "No trash can? Then the task is already with your head.", do: [{ show: "sent", how: "side", on: "No" }, { ring: "Awaiting Approval", on: "already", pad: 5 }] },
        { text: "Tap Recall to get it back. Now you can delete it.", do: [{ tap: "Recall", on: "Recall" }] },
        { text: "Once it's graded, it stays. It's part of your record.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        const page = await openTask(open, "ana", "Call the sample client back")
        await shot(page, "open")
        const sent = await openTask(open, "ana", "Visit to Sample Tower")
        await shot(sent, "sent")
      },
    },
    "help-head-left": {
      number: "3.16",
      title: "My head left the company. Who grades my task?",
      level: "tricky",
      cover: 1,
      action,
      steps: [
        "You don't have to log it again.",
        "When the head under Reported To has left, or isn't a head anymore, the task goes to the heads of your department.",
        "Any one of them can grade it.",
        "Is your task still Incomplete? Finish it and press Submit for Review. It goes to the same heads.",
        "No head at all in your department? Ask HR.",
      ],
      lines: [
        { text: "You sent your task to a head who doesn't work here anymore.", do: [{ show: "task" }, { ring: ["Reported to", "Cara Demo"], on: "head", pad: 8 }] },
        { text: "It isn't stuck. It goes to the other heads of your department.", do: [{ person: "Hugo, department head", show: "hugo", how: "side", on: "goes", look: "Count the demo units" }] },
        { text: "Hugo sees it in his approvals, and he can grade it.", do: [{ tap: "Count the demo units", then: "grade", how: "up", on: "Hugo", look: "Grade" }] },
        { text: "You didn't submit it yet? Finish it, and submit it as usual.", do: [{ person: "Ana", show: "edit", how: "side", on: "Finish", look: "Submit for Review" }, { ring: "Submit for Review", on: "submit", pad: 6 }] },
        { text: "Is there no head in your department now? Ask HR.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await task("ana", "Check the demo booth", { words: "Look at every part of the booth.", head: "cara", status: "INCOMPLETE" })
        await put("tasks set end_at = null where project_title = 'Check the demo booth'")
        await task("ana", "Count the demo units", { words: "Counted the units in the showroom.", head: "cara" })
        const page = await openTask(open, "ana", "Count the demo units")
        await shot(page, "task")
        await put("employees set is_head = false where name = 'Cara Demo'")
        try {
          const hugo = await open("hugo", "/approvals/all", "Count the demo units")
          await shot(hugo, "hugo")
          await hugo.getByText("Count the demo units").first().click()
          await hugo.waitForTimeout(1500)
          await shot(hugo, "grade")
        } finally {
          await put("employees set is_head = true where name = 'Cara Demo'")
        }
        const own = await openTask(open, "ana", "Check the demo booth")
        await shot(own, "edit")
      },
    },
    "help-task-on-hold": {
      number: "3.17",
      title: "Where did my sales task go?",
      level: "tricky",
      action,
      steps: [
        "A task from an SOR follows its deal. When the deal moves to another stage, the open tasks of the old stage can stop too.",
        "On hold: the task leaves My Tasks. It comes back if the deal returns to that stage and the one who moved it chooses Resume previous work.",
        "Cancelled: the deal closed, or its stage started over or was undone, so the task isn't needed.",
        "Open the task from its notice or from the SOR. A bar at the top says why, and you can only read it.",
      ],
      lines: [
        { text: "You had a task from a sales deal, and it's not in your list anymore.", do: [{ show: "list" }] },
        { text: "Nobody deleted it. A task like that follows its deal.", do: [] },
        { text: "Open it from the SOR. A bar tells you what happened. This one is on hold.", do: [{ show: "held", how: "up", on: "Open" }, { ring: "Held since*", on: "bar", up: 2, pad: 6 }] },
        { text: "The deal moved to another stage. If it returns, your team can resume this task.", do: [] },
        { text: "Does it say Cancelled? Then the deal changed, and you don't have to do it.", pause: 1, do: [{ show: "closed", on: "Cancelled" }, { ring: "Task Cancelled", on: "changed", up: 1, pad: 8 }] },
      ],
      async record({ open, shot, db }) {
        const page = await open("ana", "/tasks", "Quotation for Sample Harbor")
        await shot(page, "list")
        for (const [name, set] of [["held", `status = 'ON_HOLD', held_at = '${at(-1, 15)}'`], ["closed", "status = 'DELETED', cancel_reason = 'Superseded by a fresh start.'"]]) {
          const id = await task("ana", "Prepare the Sample Harbor drawings", { words: "Draw the walkway for the client.", status: "INCOMPLETE" })
          await put(`tasks set end_at = null, ${set} where id = $1`, [id])
          const phone = await open("ana", `/tasks?open=task:${id}`, "Prepare the Sample Harbor drawings")
          await phone.waitForTimeout(1200)
          await shot(phone, name)
          await remove("tasks where id = $1", [id])
        }
      },
    },
    "help-hr-task-views": {
      number: "3.18",
      title: "For HR: how do I see everyone's tasks?",
      level: "everyday",
      action,
      steps: [
        "HR and Super Admins see a switch above the list in My Tasks.",
        "Company shows every task. Use Filters to pick a department or a person.",
        "My Tasks shows only your own.",
        "To check graded tasks, use Approvals. It lists only what waits for HR.",
      ],
      lines: [
        { text: "If you're in HR, My Tasks has one more switch.", do: [{ person: "Finn, HR", show: "own", on: "HR" }, { ring: "Company", on: "switch", up: 2, pad: 4 }] },
        { text: "Tap Company, and you see everyone's tasks.", do: [{ tap: "Company", then: "all", on: "Company" }] },
        { text: "Tap Filters to pick one department, or one person.", do: [{ tap: "css:main button:has(.lucide-sliders-horizontal)", then: "filters", how: "up", on: "Filters", look: "All departments" }] },
        { text: "Tap My Tasks to go back to your own.", do: [{ show: "all", how: "down", on: "back" }, { tap: "My Tasks", then: "own", on: "own" }] },
        { text: "Checking graded tasks? Go to Approvals. It shows only what waits for you.", pause: 1, do: [{ show: "approvals", how: "side", on: "Approvals", look: "Check the harness*" }] },
      ],
      async record({ open, shot }) {
        const id = await db(people)
        await as("finn", "POST", "tasks", { logged_by: id.finn, reported_to: id.ivy, category_id: "S-REC", project_title: "Update the employee records", task_description: "Added the new contact numbers.", priority: "LOW", status: "INCOMPLETE", start_at: at(0, 9) })
        await task("ana", "Check the harness for Sample Clinic", { words: "Checked every strap and buckle." })
        await answer(open, "hugo", "Check the harness for Sample Clinic", "Grade", { grade: 5 })
        const list = await open("finn", "/approvals/all", "Check the harness for Sample Clinic")
        await shot(list, "approvals")
        const page = await open("finn", "/tasks", "Company")
        await page.waitForTimeout(1000)
        await page.getByText("My Tasks", { exact: true }).last().click()
        await page.waitForTimeout(1200)
        await shot(page, "own")
        await page.getByText("Company", { exact: true }).last().click()
        await page.waitForTimeout(1500)
        await shot(page, "all")
        await page.locator("main button:has(.lucide-sliders-horizontal)").first().click()
        await page.getByText("Save filters as default").waitFor()
        await shot(page, "filters")
      },
    },
  },
}
