import { inWindow, scrollTo, withNotice } from "../screen.mjs"
import { at, db, groupTasks, people, put, remove, seed } from "../seed.mjs"
import { fillNew } from "./group-tasks.mjs"

const action = { label: "Open Group Tasks", to: "/group-tasks" }
const DAY = "Prepare the client day"
/** Group Tasks of one person, with one open. */
const openGroup = async (open, who, title = DAY) => {
  const page = await open(who, "/group-tasks", title)
  await page.getByText(title).first().click()
  await page.getByText(/evaluated by/i).waitFor()
  await page.waitForTimeout(1300)
  return page
}
const more = async (page) => {
  await inWindow(page).getByText("More", { exact: true }).last().click()
  await page.waitForTimeout(500)
}
/** The Add button beside the members, named for the finger: the page behind has a plus of its own. */
const addMember = async (page) => {
  const add = page.getByRole("button", { name: "Add member" })
  await add.evaluate((el) => el.classList.add("add-member"))
  return add
}
/** Puts the sample Group Tasks back as they were. */
const again = async () => {
  await remove("committee_tasks")
  return groupTasks()
}
/** Every step of every checklist has its tick, as a part that is done must have. */
const ticked = () => put(`committee_task_members set checklist = replace(checklist::text, '"checked": false', '"checked": true')::jsonb where checklist is not null`, [])
/** Everyone's part is done, so the task waits for its rating. */
const allDone = async () => {
  await ticked()
  await put("committee_task_members set status = 'DONE' where committee_task_id = (select id from public.committee_tasks where title = $1)", [DAY])
  await put("committee_tasks set status = 'AWAITING_EVALUATION', awaiting_evaluation_at = now() where title = $1", [DAY])
}
/** A Group Task's own entry on the Calendar. */
const activity = (task) =>
  db(async (client) => {
    const id = await people(client)
    await client.query("set session_replication_role = replica")
    const made = (await client.query("insert into public.meeting_requests (applicant_id, facilitator_id, starts_at, ends_at, purpose, status, activity_type, meeting_type, group_task_id) values ($1, $1, $2, $3, $4, 'APPROVED', 'GROUP_TASK', null, $5) returning id", [id.hugo, at(1, 9), at(1, 17), DAY, task])).rows[0].id
    await client.query("insert into public.meeting_request_days (request_id, starts_at, ends_at) values ($1, $2, $3)", [made, at(1, 9), at(1, 17)])
  })
const template = (name, members) =>
  db(async (client) => {
    const id = await people(client)
    await client.query("delete from public.group_task_templates where name = $1", [name])
    const made = (await client.query("insert into public.group_task_templates (name, title, description, due_date_offset_days, created_by) values ($1, $1, 'Everything for one client day.', 5, $2) returning id", [name, id.hugo])).rows[0].id
    for (const [i, [who, what]] of members.entries())
      await client.query("insert into public.group_task_template_members (template_id, employee_id, task_description, sort_order) values ($1, $2, $3, $4)", [made, id[who], what, i])
    return made
  })

export default {
  async seed() {
    await seed()
    await groupTasks()
  },
  tutorials: {
    "help-group-task-team": {
      number: "4.4",
      title: "How do I add a whole team at once?",
      level: "everyday",
      action,
      steps: [
        "In the new Group Task form, go down to Add a whole Team or Group.",
        "Pick a Team, which is a sub-department, or an Employee Group.",
        "Everyone in it is added as a member. Anyone already there isn't added twice.",
        "Press each name and type their part. A member with no part is left out when you press Create.",
      ],
      lines: [
        { text: "Is the whole team doing this job? Don't add them one by one.", do: [{ show: "form" }, { person: "Hugo, department head", on: "team" }] },
        { text: "Go down to Add a whole Team or Group, and pick one.", do: [{ ring: "Add a whole Team or Group", on: "Add", up: 1, pad: 4 }, { show: "teams", on: "pick" }] },
        { text: "Everyone in it is now a member.", do: [{ show: "added", on: "Everyone", look: "Members*" }] },
        { text: "Tap each name, and type what that person should do.", do: [{ show: "part", on: "type", look: "Specific task" }] },
        { text: "Don't skip anyone. A member with no part is left out when you create the task.", pause: 1, do: [{ show: "added", on: "left", look: "Members*" }] },
      ],
      async record({ open, shot, db }) {
        await db(async (client) => {
          const id = await people(client)
          await client.query("delete from public.employee_groups where name = 'Client day crew'")
          const group = (await client.query("insert into public.employee_groups (name, created_by) values ('Client day crew', $1) returning id", [id.hugo])).rows[0].id
          for (const who of ["ana", "ben", "leo", "gina"]) await client.query("insert into public.employee_group_members (group_id, employee_id) values ($1, $2)", [group, id[who]])
        })
        const page = await open("hugo", "/group-tasks", DAY)
        await fillNew(page)
        await page.getByPlaceholder("Group Task Title").fill("Year-end client calls")
        const pick = page.getByText("Pick a Team or Employee Group")
        await scrollTo(pick, 0.35)
        await shot(page, "form")
        await pick.click()
        await page.waitForTimeout(600)
        await shot(page, "teams")
        await page.getByText("Group: Client day crew", { exact: true }).last().click()
        await page.waitForTimeout(1500)
        await scrollTo(page.getByText(/^members/i).last(), 0.15)
        await shot(page, "added")
        await page.getByPlaceholder("What exactly are they responsible for?").last().fill("Call five clients each.")
        await scrollTo(page.getByText(/^specific task$/i).last(), 0.4)
        await shot(page, "part")
      },
    },
    "help-group-task-template": {
      number: "4.5",
      title: "How do I reuse a Group Task?",
      level: "everyday",
      cover: 1,
      action,
      steps: [
        "To save one: open a Group Task you made, press More, then Save as Template. On a PC, the button is at the bottom. Super Admins can save any.",
        "Give it a name. It keeps the title, the members, their parts and checklists.",
        "To use it: in the new Group Task form, press Use Template and pick it.",
        "Pick the Start Date, which a template doesn't keep. Check the due date and the members, then press Create.",
        "If a member has left the company, that place is empty, so pick someone else for it.",
      ],
      lines: [
        { text: "Do you make the same Group Task every month? Save it once.", do: [{ show: "task" }, { person: "Hugo, department head", on: "every" }] },
        { text: "Open it, tap More, and tap Save as Template.", do: [{ tap: "More", then: "more", on: "More" }, { tap: "Save as Template", then: "name", how: "up", on: "Save" }] },
        { text: "Give it a name. It keeps the members, and what each one does.", do: [{ show: "named", on: "name", look: "Template Name*" }, { ring: "Included in template", on: "keeps", up: 1, pad: 8 }] },
        { text: "Tap Save Template. Next time, start a new Group Task, and tap Use Template.", do: [{ tap: "Save Template", on: "Save", look: "Save Template" }, { show: "form", how: "side", on: "Next" }, { tap: "Use Template", then: "list", on: "Use" }] },
        { text: "Pick it, and the form fills itself in.", do: [{ tap: "Client day*", then: "filled", on: "Pick" }] },
        { text: "Add the start date, check the names, and tap Create.", pause: 1, do: [{ look: "Start date*", on: "start" }, { ring: "Create", on: "Create", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await remove("group_task_templates where name like 'Client day%'")
        const page = await openGroup(open, "hugo")
        await shot(page, "task")
        await more(page)
        await shot(page, "more")
        await page.getByText("Save as Template").last().click()
        await page.waitForTimeout(700)
        await shot(page, "name")
        await inWindow(page).locator("input").last().fill("Client day")
        await shot(page, "named")
        await page.getByText("Save Template").last().click()
        await page.waitForTimeout(2000)
        const fresh = await open("hugo", "/group-tasks", DAY)
        await fillNew(fresh)
        await shot(fresh, "form")
        await fresh.getByText("Use Template").click()
        await fresh.getByText("Client day", { exact: true }).waitFor()
        await fresh.waitForTimeout(400)
        await shot(fresh, "list")
        // The due date counts from now, so now is five in the afternoon
        await fresh.evaluate((now) => {
          const real = Date.now
          Date.now = () => now
          setTimeout(() => (Date.now = real), 900)
        }, Date.parse(at(0, 17)))
        await fresh.getByText("Client day", { exact: true }).click()
        await fresh.waitForTimeout(1200)
        await shot(fresh, "filled")
      },
    },
    "help-group-task-link": {
      number: "4.6",
      title: "How do I link a record to a Group Task?",
      level: "everyday",
      action,
      steps: [
        "Open the Group Task. At the top, under References, press Add.",
        "Choose the kind: a Purchase Request, SOR, IPAS or Canvass.",
        "Type at least two letters or digits of its number or title, and pick it.",
        "Everyone in the task sees the link. Only those who may open the record can open it.",
        "The person who created the task, heads, HR and Super Admins can add or remove a link. A task made by an SOR's stage already belongs to its SOR.",
      ],
      lines: [
        { text: "Is your Group Task about a Purchase Request or an SOR? Link it.", do: [{ show: "task" }, { ring: "References", on: "Link", up: 2, pad: 4 }] },
        { text: "Under References, tap Add.", do: [{ tap: "css:button.add-reference", then: "picker", how: "up", on: "Add", look: "Add a Reference" }] },
        { text: "Choose the kind of record. Type part of its number or title, and pick it.", do: [{ show: "kinds", on: "kind" }, { show: "found", on: "Type", look: "Number or title" }, { tap: "PR*", then: "linked", on: "pick" }] },
        { text: "Now it's at the top of the task. One tap opens it.", do: [{ ring: "References", on: "top", up: 2, pad: 4 }] },
        { text: "Someone who can't open that record sees only that there is one.", pause: 1, do: [{ show: "hidden", how: "side", on: "can't", look: "References" }, { person: "Ben, warehouse", on: "can't" }, { ring: "A Purchase Request you can't open", on: "sees", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await again()
        const id = await db(people)
        const made = await db((client) => client.query("insert into public.purchase_requests (buyer_id, created_by, access_until, requesters, title) values ($1, $2, 'terminal', '[]', 'New labels') returning id", [id.dan, id.cara]))
        const request = made.rows[0].id
        await remove("purchase_request_members where request_id = $1 and employee_id = $2", [request, id.hugo])
        await db((client) => client.query("insert into public.purchase_request_members (request_id, employee_id, side, added_by) values ($1, $2, 'sales', $2)", [request, id.hugo]))
        const page = await openGroup(open, "hugo")
        const add = page.locator("section[aria-label=References] button").first()
        await add.evaluate((el) => el.classList.add("add-reference"))
        await shot(page, "task")
        await add.click()
        await page.waitForTimeout(800)
        await shot(page, "picker")
        await shot(page, "kinds")
        await page.getByPlaceholder("Type at least 2 letters or digits").fill("labels")
        await page.waitForTimeout(1800)
        await shot(page, "found")
        await inWindow(page).locator("ul li button").first().click()
        await page.waitForTimeout(2500)
        await shot(page, "linked")
        await shot(await openGroup(open, "ben"), "hidden")
        await remove("purchase_request_members where request_id = $1", [request])
        await remove("purchase_requests where id = $1", [request])
      },
    },
    "help-group-task-calendar": {
      number: "4.7",
      title: "How do I put a Group Task on the Calendar?",
      level: "everyday",
      action,
      steps: [
        "Open the Group Task and press Add to Calendar. On a phone, it's under More.",
        "The Activity form opens with the title, the members and the days filled in: from the Start Date, or today if that has passed, to the Due Date.",
        "Check the times of each day, then press Send request.",
        "The button then reads Open in Calendar.",
        "Changing the task's dates later does not move the Calendar entry, so change both.",
      ],
      lines: [
        { text: "Put your Group Task on the Calendar, so its days show there too.", do: [{ show: "task" }] },
        { text: "Open the task, tap More, and tap Add to Calendar.", do: [{ tap: "More", then: "more", on: "More" }, { tap: "Add to Calendar", then: "form", how: "up", on: "Add" }] },
        { text: "The form is filled in already: the title, the members, and the days.", do: [{ show: "days", on: "days", look: "Days" }] },
        { text: "Check the time for each day, and tap Send request.", do: [{ show: "send", on: "tap" }, { tap: "css:button.send-it", on: "Send" }] },
        { text: "Later, the same button opens it in the Calendar.", pause: 1, do: [{ show: "opened", how: "side", on: "button", look: "Open in Calendar" }, { ring: "Open in Calendar", on: "opens", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await again()
        const page = await openGroup(open, "hugo")
        await shot(page, "task")
        await more(page)
        await shot(page, "more")
        await page.getByText("Add to Calendar").last().click()
        await page.waitForTimeout(1500)
        await shot(page, "form")
        await scrollTo(inWindow(page).getByText(/^days$/i).first(), 0.2)
        await shot(page, "days")
        await inWindow(page).locator("button").last().evaluate((el) => el.classList.add("send-it"))
        await shot(page, "send")
        await inWindow(page).locator("button").last().click()
        await page.waitForTimeout(6500)
        const after = await openGroup(open, "hugo")
        await more(after)
        await shot(after, "opened")
        await remove("meeting_requests where group_task_id is not null")
      },
    },
    "help-group-task-rate": {
      number: "4.8",
      title: "How do I rate the members?",
      level: "everyday",
      action,
      steps: [
        "When everyone's part is done, open the task from To evaluate and press Rate.",
        "Give each member a grade from 1 to 5. Add a remark if you want.",
        "Press Submit Ratings & Complete. It goes to HR, who checks it.",
        "Each member sees only their own grade.",
      ],
      lines: [
        { text: "Everyone finished their part, and you're the Evaluator. Now you rate them.", do: [{ show: "list" }, { ring: "To evaluate", on: "Evaluator", pad: 4 }] },
        { text: "Open the task, and tap Rate.", do: [{ show: "task", how: "up", on: "Open" }, { tap: "Rate", then: "rate", how: "up", on: "Rate", look: "first:Assigned task" }] },
        { text: "Read what each person had to do, and give a grade from 1 to 5.", do: [{ show: "one", on: "grade", look: "Performance Grade" }] },
        { text: "Rate everyone, then tap Submit Ratings and Complete.", do: [{ show: "two", on: "everyone" }, { tap: "Submit Ratings*", then: "sent", how: "down", on: "Submit" }] },
        { text: "HR checks it next. Each member sees only their own grade.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await again()
        await allDone()
        const list = await open("hugo", "/group-tasks", "To evaluate")
        await list.waitForTimeout(1500)
        await shot(list, "list")
        const page = await openGroup(open, "hugo")
        await shot(page, "task")
        await inWindow(page).getByRole("button", { name: "Rate", exact: true }).last().click()
        await page.getByText("Rate Group Members").waitFor()
        await page.waitForTimeout(700)
        await shot(page, "rate")
        await inWindow(page).getByRole("button", { name: "5", exact: true }).first().click()
        await scrollTo(page.getByText("Performance Grade").first(), 0.4)
        await shot(page, "one")
        await inWindow(page).getByRole("button", { name: "4", exact: true }).last().click()
        await scrollTo(page.getByText("Performance Grade").last(), 0.4)
        await shot(page, "two")
        await page.getByText(/Submit Ratings/).last().click()
        await page.waitForTimeout(6500)
        await shot(page, "sent")
      },
    },
    "help-group-task-due": {
      number: "4.9",
      title: "What do the due date and Lead Time mean?",
      level: "everyday",
      action,
      steps: [
        "The Due Date is when the whole group must be done. Beside it, the task counts the days left.",
        "Under one day, it counts hours. After the date, it says how many days it's overdue.",
        "Lead Time is a note of how long the work takes, like 30 calendar days. The ERP doesn't count with it.",
        "Heads, HR and Super Admins can change them with Edit Task.",
      ],
      lines: [
        { text: "How much time do you have left for a Group Task?", do: [{ show: "task" }] },
        { text: "It's at the top, beside the due date: the days left.", do: [{ ring: "Due*", on: "due", pad: 6 }] },
        { text: "On the last day, it counts the hours.", do: [{ show: "hours", on: "hours" }, { ring: "Due*", on: "hours", pad: 6 }] },
        { text: "Are you late? It says how many days it's overdue.", do: [{ show: "late", on: "late" }, { ring: "Due*", on: "overdue", pad: 6 }] },
        { text: "Lead Time is only a note of how long the work takes. The ERP doesn't count with it.", pause: 1, do: [{ show: "task", on: "Lead" }, { ring: "Lead time*", on: "note", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await again()
        const to = (due) => put("committee_tasks set due_date = $1, lead_time = '10 working days' where title = $2", [due, DAY])
        const soon = [at(0, 17), at(1, 17)].find((due) => Date.parse(due) > Date.now() + 36e5)
        for (const [name, due] of [["task", at(3, 17)], ["hours", soon], ["late", at(-2, 17)]]) {
          await to(due)
          await shot(await openGroup(open, "ana"), name)
        }
      },
    },
    "help-group-task-waiting": {
      number: "4.10",
      title: "We're all done. Why isn't it Completed?",
      level: "tricky",
      cover: 1,
      action,
      steps: [
        "When everyone's part is done, the task goes to Awaiting Evaluation by itself.",
        "It waits for the Evaluator, who rates the members.",
        "After the rating it says Completed, and HR checks it.",
        "Look at Evaluated by to see who it waits for.",
      ],
      lines: [
        { text: "Every member is done, but the task doesn't say Completed.", do: [{ show: "task" }, { ring: "Awaiting Evaluation", on: "Completed", pad: 5 }] },
        { text: "It's waiting for its rating. That's one person's job: the Evaluator.", do: [{ ring: "Evaluated by", on: "Evaluator", up: 1, pad: 6 }] },
        { text: "So your part is finished. There's nothing more for you to do.", do: [{ look: "Members*", on: "finished" }] },
        { text: "When the Evaluator rates everyone, it turns to Completed.", do: [{ show: "rated", on: "Completed" }, { ring: "Completed", on: "Completed", pad: 5 }] },
        { text: "Is it taking long? Ask that person in the task's chat.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await again()
        await allDone()
        await shot(await openGroup(open, "ana"), "task")
        await put("committee_tasks set status = 'HR_PENDING' where title = $1", [DAY])
        await put("committee_task_members set grade = 5", [])
        await shot(await openGroup(open, "ana"), "rated")
      },
    },
    "help-group-task-send": {
      number: "4.11",
      title: "Can I close it when one part isn't needed?",
      level: "tricky",
      action,
      steps: [
        "Yes. The person who made the task, its Evaluator, a head or a Super Admin can open it and press Send to evaluation.",
        "It goes to the Evaluator right away, even when a member is not done.",
        "Before the ratings are submitted, the ERP says how many members did not finish. The Evaluator can press Submit anyway.",
        "Should that member not be rated at all? Heads, HR and Super Admins can take the member out first: press the name, the trash can, then Confirm Deletion.",
      ],
      lines: [
        { text: "Ana is done, but Ben's part isn't needed anymore.", do: [{ show: "task" }, { person: "Hugo, department head", on: "Ben's" }] },
        { text: "If nobody does anything, the task keeps waiting for Ben.", do: [{ ring: "Members*", on: "waiting", up: 2, pad: 4 }] },
        { text: "The person who made it, or a head, can move it on. Tap Send to evaluation.", do: [{ tap: "Send to evaluation", then: "sent", how: "down", on: "Tap" }] },
        { text: "Now it waits for its Evaluator. They can rate it, even with one part not done.", pause: 1, do: [{ ring: "Awaiting Evaluation", on: "waits", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await again()
        await ticked()
        await put("committee_task_members set status = 'DONE' where employee_id = (select id from public.employees where name = 'Ana Demo')")
        const page = await openGroup(open, "hugo")
        await shot(page, "task")
        await page.getByRole("button", { name: "Send to evaluation" }).click()
        await page.waitForTimeout(3500)
        await shot(await openGroup(open, "hugo"), "sent")
      },
    },
    "help-group-task-undo": {
      number: "4.12",
      title: "I marked my part done by mistake. Now what?",
      level: "tricky",
      action,
      steps: [
        "Open the Group Task and press Revert on your part.",
        "Your part is open again, and you can change your checklist.",
        "If the task was already waiting for its rating, it goes back to Active.",
        "This works until the Evaluator submits the ratings.",
      ],
      lines: [
        { text: "You submitted your part, but it isn't finished yet.", do: [{ show: "done" }] },
        { text: "Open the Group Task, and tap Revert on your part.", do: [{ tap: "Revert", then: "open", on: "Revert" }] },
        { text: "It's open again. Untick what isn't done, and go on.", do: [{ show: "unticked", on: "Untick", look: "Checklist" }] },
        { text: "Was the task already waiting for its rating? Then it goes back to Active.", do: [{ show: "active", on: "back" }, { ring: "Active", on: "Active", pad: 5 }] },
        { text: "You can do this until the Evaluator has rated it.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await again()
        await allDone()
        const page = await openGroup(open, "ana")
        await scrollTo(page.getByText("Revert", { exact: true }), 0.6)
        await shot(page, "done")
        await page.getByText("Revert", { exact: true }).click()
        await page.waitForTimeout(6500)
        await scrollTo(page.getByText("Submit for Review"), 0.6)
        await shot(page, "open")
        await page.getByText("Confirm who is coming").locator("xpath=preceding::button[1]").click()
        await page.waitForTimeout(1500)
        await scrollTo(page.getByText("Submit for Review"), 0.6)
        await shot(page, "unticked")
        await shot(await openGroup(open, "ana"), "active")
      },
    },
    "help-group-task-late-member": {
      number: "4.13",
      title: "Can I add someone after it's finished?",
      level: "tricky",
      action,
      steps: [
        "Yes, if you're a head, in HR or a Super Admin. Press Add beside the members.",
        "Pick the person, type their part, and press Add Member.",
        "The task opens again and says Active, even if it was already rated or checked by HR.",
        "When the new member is done, it goes to the Evaluator again, and then to HR.",
      ],
      lines: [
        { text: "The Group Task is finished, but someone else helped too.", do: [{ show: "task" }, { ring: "Completed", on: "finished", pad: 5 }] },
        { text: "Heads and HR can still add a member. Tap Add.", do: [{ tap: "css:button.add-member", then: "form", on: "Add", look: "Add New Member" }] },
        { text: "Pick the person, type the part, and tap Add Member.", do: [{ show: "filled", on: "type" }, { tap: "Add Member", then: "added", on: "Add", look: "Active" }] },
        { text: "Now the whole task is Active again.", do: [{ show: "active", on: "Active" }, { ring: "Active", on: "again", pad: 5 }] },
        { text: "When the new member is done, it gets rated again, and HR checks it again.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await again()
        await allDone()
        await put("committee_tasks set status = 'HR_PENDING' where title = $1", [DAY])
        const page = await openGroup(open, "hugo")
        const add = await addMember(page)
        await shot(page, "task")
        await add.click()
        await page.waitForTimeout(800)
        await scrollTo(page.getByText(/add new member/i), 0.2)
        await shot(page, "form")
        await page.getByText(/^Select Employee/).last().click()
        await page.waitForTimeout(400)
        await page.getByText("Leo Demo").last().click()
        await page.getByPlaceholder("What exactly are they responsible for?").last().fill("Drove the guests to the site.")
        await scrollTo(page.getByText(/^specific task$/i).last(), 0.4)
        await shot(page, "filled")
        await page.getByText("Add Member", { exact: true }).last().click()
        await page.waitForTimeout(6500)
        await shot(page, "added")
        await shot(await openGroup(open, "hugo"), "active")
      },
    },
    "help-group-task-team-change": {
      number: "4.14",
      title: "The team changed. Does the Group Task change?",
      level: "tricky",
      action,
      steps: [
        "No. Adding a Team or Employee Group copies the people who are in it at that moment.",
        "Someone who joins the team later is not added, and someone who leaves it stays a member.",
        "A head, HR or a Super Admin can add or remove a member in the task itself.",
      ],
      lines: [
        { text: "You added a whole team, and then a new person joined it.", do: [{ show: "task" }] },
        { text: "That person isn't in the Group Task. It keeps the people from the day you made it.", do: [{ ring: "Members*", on: "keeps", up: 2, pad: 4 }] },
        { text: "Someone who left the team also stays in the task.", do: [] },
        { text: "So change it by hand. Tap Add for the new person.", do: [{ tap: "css:button.add-member", then: "form", on: "Add", look: "Add New Member" }] },
        { text: "To take someone out, tap their name, and then the trash can.", pause: 1, do: [{ show: "ben", on: "name" }, { ring: "css:[role=dialog] .lucide-trash-2", on: "trash", up: 1, pad: 6 }] },
      ],
      async record({ open, shot }) {
        await again()
        const page = await openGroup(open, "hugo")
        await scrollTo(page.getByText(/^members/i).last(), 0.3)
        const add = await addMember(page)
        await shot(page, "task")
        await add.click()
        await page.waitForTimeout(800)
        await shot(page, "form")
        const ben = await openGroup(open, "hugo")
        await ben.getByText("Ben Demo").first().click()
        await ben.waitForTimeout(800)
        await shot(ben, "ben")
      },
    },
    "help-group-task-unrated": {
      number: "4.15",
      title: "What if nobody rates the Group Task?",
      level: "tricky",
      action,
      steps: [
        "The ERP reminds the Evaluator after 3, 6 and 9 days.",
        "After 12 days, it tells the person who created the task, and the heads of the Evaluator's department.",
        "Is the Evaluator away? The person who created the task, or a head who was told, can open it, press the name after Evaluated by, and pick someone else.",
        "A Super Admin can do that too, or press Rate in their place.",
      ],
      lines: [
        { text: "Your group finished days ago, but nobody has rated it.", do: [{ show: "task" }, { ring: "Awaiting Evaluation", on: "nobody", pad: 5 }] },
        { text: "The ERP reminds the Evaluator after three days, after six, and after nine.", do: [{ rows: [["After 3 days", "The Evaluator gets a notice"], ["After 6 days", "One more"], ["After 9 days", "The last one"]], on: "reminds", says: ["reminds", "six", "nine"] }] },
        { text: "After twelve days, it tells the heads, and the person who made the task.", do: [{ rows: [["After 12 days", "The heads are told"], ["And the creator", "The one who made the task"]], on: "After", says: ["twelve", "person"] }] },
        { text: "Is the Evaluator away? Whoever made the task can hand the rating to someone else.", do: [{ show: "head", how: "side", on: "Is" }, { person: "Hugo, who made the task", on: "Whoever" }] },
        { text: "Tap the name after Evaluated by, and pick another person.", pause: 1, do: [{ tap: "css:.evaluator-at", then: "names", on: "name" }, { tap: "css:.dan-at", then: "changed", on: "pick" }, { ring: "css:.evaluator-at", on: "person", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await again()
        await allDone()
        await put("committee_tasks set evaluator_id = (select id from public.employees where name = 'Cara Demo') where title = $1", [DAY])
        await shot(await openGroup(open, "ana"), "task")
        const page = await openGroup(open, "hugo")
        const name = (who) => page.getByRole("button", { name: who }).filter({ visible: true }).last()
        const mark = (target, as) => target.evaluate((el, cls) => el.classList.add(cls), as)
        await mark(name("Cara Demo"), "evaluator-at")
        await shot(page, "head")
        await name("Cara Demo").click()
        await page.waitForTimeout(800)
        const dan = page.getByText("Dan Demo", { exact: true }).filter({ visible: true }).last()
        await mark(dan, "dan-at")
        await shot(page, "names")
        await dan.click()
        await page.waitForTimeout(3500)
        const after = await openGroup(open, "hugo")
        await mark(after.getByRole("button", { name: "Dan Demo" }).filter({ visible: true }).last(), "evaluator-at")
        await shot(after, "changed")
      },
    },
    "help-group-task-cancel": {
      number: "4.16",
      title: "How do I cancel a Group Task?",
      level: "tricky",
      action,
      steps: [
        "Heads, HR and Super Admins can: open the task and press the trash can.",
        "Is it on the Calendar? A box asks if you also want to cancel its Calendar entry. It's ticked already.",
        "Untick it to keep the entry, then press Confirm Deletion.",
        "This can't be undone, so check with the members first.",
      ],
      lines: [
        { text: "The client day is off, so its Group Task isn't needed.", do: [{ show: "task" }, { person: "Hugo, department head", on: "Group" }] },
        { text: "Heads and HR can cancel it. Open it, and tap the trash can.", do: [{ tap: "css:button.delete-task", then: "sure", on: "trash", look: "Delete Group Task" }] },
        { text: "Is it on the Calendar too? Then this box is ticked, and that entry is cancelled with it.", do: [{ ring: "Also cancel its Calendar entry", on: "box", pad: 8 }] },
        { text: "Tap Confirm Deletion. This can't be undone.", do: [{ tap: "Confirm Deletion", then: "gone", how: "down", on: "Confirm" }] },
        { text: "So tell the members first. It leaves their list too.", pause: 1, do: [] },
      ],
      async record({ open, shot, db }) {
        const made = await again()
        await activity(made[DAY])
        const page = await openGroup(open, "hugo")
        const trash = page.getByRole("button", { name: "Delete Task" })
        await trash.evaluate((el) => el.classList.add("delete-task"))
        await shot(page, "task")
        await trash.click()
        await page.waitForTimeout(900)
        await shot(page, "sure")
        await page.getByText("Confirm Deletion").last().click()
        await page.waitForTimeout(6500)
        await shot(page, "gone")
        await remove("meeting_requests where group_task_id is not null")
      },
    },
    "help-group-template-delete": {
      number: "4.17",
      title: "Why can't I delete a template?",
      level: "tricky",
      action: { label: "Open Task Templates", to: "/group-tasks/templates" },
      steps: [
        "Only an archived template can be deleted. Press Archive first, then open the Archived tab.",
        "If a stage of a sales flow uses it, the ERP refuses, and its message names the flow and the stage.",
        "Ask a Super Admin to take the template out of that stage and publish the flow. An SOR that is still open on the old flow also blocks it, until that SOR ends.",
        "Or leave it archived. Nobody can pick it for a new Group Task.",
      ],
      lines: [
        { text: "You want to delete an old template, but the ERP says no.", do: [{ show: "list" }, { person: "Hugo, department head", on: "delete" }] },
        { text: "First, a template must be archived. Then it's in this tab, with a trash can.", do: [{ tap: "Archived", then: "archived", on: "tab" }] },
        { text: "If it still says no, read the message.", do: [{ tap: "css:button.delete-template", then: "refused", on: "no" }, { ring: "This template is used*", on: "message", up: 1, pad: 6 }] },
        { text: "A sales stage uses this template to make its Group Tasks. The message says which one.", do: [] },
        { text: "Ask your Super Admin to take it out of that stage first. Until then, keep it archived.", pause: 1, do: [] },
      ],
      async record({ open, shot, db }) {
        const id = await template("Old client day", [["ana", "Invite the clients"]])
        const flow = await db(async (client) => {
          await client.query("set session_replication_role = replica")
          await client.query("update public.group_task_templates set archived_at = now() where id = $1", [id])
          const made = (await client.query("insert into public.sales_flows (sale_type_id) select id from public.sale_types order by created_at limit 1 returning id")).rows[0].id
          const stage = (await client.query("insert into public.flow_stages (flow_id, name) values ($1, 'Client visit') returning id", [made])).rows[0].id
          await client.query("insert into public.flow_stage_actions (stage_id, kind, config) values ($1, 'create_group_task', jsonb_build_object('templateId', $2::text))", [stage, id])
          return made
        })
        await template("Client day", [["ana", "Invite the clients"], ["ben", "Set up the booth"]])
        try {
          const page = await open("hugo", "/group-tasks/templates", "Client day")
          await shot(page, "list")
          await page.getByText("Archived", { exact: true }).first().click()
          await page.getByText("Old client day").waitFor()
          await page.waitForTimeout(600)
          await page.getByRole("button", { name: "Delete permanently" }).evaluate((el) => el.classList.add("delete-template"))
          await shot(page, "archived")
          await page.getByRole("button", { name: "Delete permanently" }).click()
          await page.waitForTimeout(600)
          await page.getByText(/^(confirm|delete|confirm deletion|yes.*)$/i).last().click()
          await page.getByText(/is used by a Stage Action/).waitFor()
          await withNotice(page)
          await shot(page, "refused")
        } finally {
          await remove("flow_stage_actions where stage_id in (select id from public.flow_stages where flow_id = $1)", [flow])
          await remove("flow_stages where flow_id = $1", [flow])
          await remove("sales_flows where id = $1", [flow])
          await remove("group_task_templates where name in ('Old client day', 'Client day')")
        }
      },
    },
  },
}
