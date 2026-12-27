import { button, inWindow, scrollTo, withNotice } from "../screen.mjs"
import { at, chat, db, groupTasks, pdf, people, put, remove, seed, upload } from "../seed.mjs"
import { chats } from "./chat.mjs"

const FORMS = "/files?tab=forms"
const files = { label: "Open Files", to: "/files" }
const forms = { label: "Open the forms", to: FORMS }
const PLAN = "Booth plan.pdf"
/** The sample request for the stock room, with its chat open. */
export const requestChat = async (open, who) => {
  const page = await request(open, who)
  await inWindow(page).getByRole("button", { name: "Chat" }).first().click()
  await page.getByPlaceholder(/Message the request/).waitFor()
  await page.waitForTimeout(1300)
  return page
}
export const request = async (open, who) => {
  const page = await open(who, "/purchasing", "Labels for the stock room")
  await page.getByText("Labels for the stock room").first().click()
  await page.getByText("Requested Items").waitFor()
  await page.waitForTimeout(1200)
  return page
}
/** Puts the sample request's chat back to its first three lines. */
export const quietRequest = () => remove("purchase_request_messages where metadata ? 'attachments' or content like '%@%'")
/** A file already in a Group Task's chat. */
const planInChat = async () => {
  const tasks = await groupTasks()
  const plan = await upload("ben", "attachments", PLAN, "application/pdf", pdf("Booth plan", "Table on the left", "Two racks at the back"))
  await chat(tasks["Prepare the client day"], [["ben", "The booth plan is ready.", { attachments: [{ url: plan.url, name: PLAN, type: "application/pdf", bytes: 912 }] }]])
  await put("committee_task_activity set created_at = $1 where content = 'The booth plan is ready.'", [at(-1, 14)])
}
const formRow = (values) =>
  db(async (client) => {
    const id = await people(client)
    await client.query("set session_replication_role = replica")
    await client.query("delete from public.company_forms where name = $1", [values.name])
    const since = at(-30, 10)
    const form = (await client.query("insert into public.company_forms (name, code, revision, department, file_path, file_name, created_by, created_at, revision_since) values ($1, $2, $3, $4, $5, $6, $7, $8, $8) returning id", [values.name, values.code ?? null, values.revision ?? null, values.department ?? null, values.path ?? null, values.file ?? null, id.finn, since])).rows[0].id
    await client.query("insert into public.company_form_events (form_id, actor_id, action, line, created_at) values ($1, $2, 'ADDED', $3, $4)", [form, id.finn, `added the form “${values.name}” (code ${values.code}, revision ${values.revision}, department ${values.department}, file ${values.file ?? "Not set"}).`, since])
    return form
  })
/** The forms, with one of them open. */
const openForms = async (open, who = "finn", name) => {
  const page = await open(who, FORMS, "Commission Computation Sheet")
  await page.waitForTimeout(500)
  if (!name) return page
  await page.locator("main").getByText(name, { exact: true }).click()
  await inWindow(page).getByText(/current file/i).waitFor()
  await page.waitForTimeout(700)
  return page
}

export default {
  async seed() {
    await seed()
    await planInChat()
  },
  tutorials: {
    "help-reuse-file": {
      number: "8.3",
      title: "Can I send a file that's already in the ERP?",
      level: "everyday",
      action: files,
      steps: [
        "In the chat of a Purchase Request, SOR, IPAS or Transmittal, press Files above the message box.",
        "It shows the files that were attached lately. Type part of a name to find an older one.",
        "Press the file. It's attached without uploading it again.",
        "Write your message and press Send.",
        "Only files from records you can open are listed.",
      ],
      lines: [
        { text: "Dan needs the booth plan. It's already in the ERP, so don't upload it again.", do: [{ show: "chat" }, { person: "Ana, sales", on: "Dan" }, { look: "Requested a new product*", on: "already" }] },
        { text: "Above the message box, tap Files.", do: [{ tap: "Files", then: "picker", on: "Files", look: "css:[role=dialog] input" }] },
        { text: "Type part of its name, and tap it.", do: [{ show: "found", on: "Type", look: PLAN }, { tap: PLAN, then: "picked", on: "tap", look: PLAN }] },
        { text: "It's attached. Write your message, and send it.", do: [{ show: "written", on: "Write", look: "css:textarea" }, { tap: "Send", then: "sent", on: "send", look: PLAN }] },
        { text: "This works in the chats of requests, orders, and deals.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await quietRequest()
        const page = await requestChat(open, "ana")
        await shot(page, "chat")
        await page.getByText("Files", { exact: true }).last().click()
        await page.getByPlaceholder("Search by file name").waitFor()
        await page.waitForTimeout(1500)
        await shot(page, "picker")
        await page.getByPlaceholder("Search by file name").fill("booth")
        await page.waitForTimeout(1500)
        await shot(page, "found")
        await page.getByText(PLAN).last().click()
        await page.waitForTimeout(700)
        await shot(page, "picked")
        await page.getByPlaceholder(/Message the request/).fill("Here is the booth plan, for the labels.")
        await shot(page, "written")
        await inWindow(page).getByRole("button", { name: /^Send/ }).last().click()
        await page.getByText("Here is the booth plan, for the labels.").first().waitFor()
        await page.waitForTimeout(1500)
        await put("purchase_request_messages set created_at = $1 where content like 'Here is the booth plan%'", [at(0, 10, 15)])
        await shot(await requestChat(open, "ana"), "sent")
        await quietRequest()
      },
    },
    "help-new-form": {
      number: "8.4",
      title: "HR: how do I add a form, or a new revision?",
      level: "everyday",
      cover: 1,
      action: forms,
      steps: [
        "Open Files, then Forms. HR and Super Admins see Add form there.",
        "Type its name, code, revision and department, press Pick file, then Add form.",
        "For a new revision, press the form, pick the new file, and type the new revision number.",
        "Press Put up new revision. Everyone downloads the new one from then on.",
        "The old file moves to Earlier revisions, and History keeps who changed what.",
      ],
      lines: [
        { text: "Are you in HR, and is there a new company form? Put it where everyone finds it.", do: [{ show: "list" }, { person: "Finn, HR", on: "HR" }] },
        { text: "In Files, under Forms, tap Add form.", do: [{ tap: "Add form", then: "add", how: "up", on: "Add", look: "Name*" }] },
        { text: "Type its name and its code, pick the file, and tap Add form.", do: [{ show: "typed", on: "name", look: "css:[role=dialog] input" }, { ring: ["Change file", "Tool borrowing form.pdf"], on: "file", pad: 6 }, { ring: "css:[role=dialog] button[type=submit]", on: "Add", pad: 6 }] },
        { text: "Did the form change later? Open it, pick the new file, and type the new revision number.", do: [{ show: "open", how: "side", on: "change", look: "Current file" }, { show: "new", on: "pick" }] },
        { text: "Then tap Put up new revision.", do: [{ tap: "Put up new revision", then: "put", on: "Put", look: "Current file" }] },
        { text: "Everyone gets the new one now. The old one is kept under Earlier revisions.", pause: 1, do: [{ ring: "Earlier revisions", on: "old", up: 1, pad: 6 }] },
      ],
      async record({ open, shot }) {
        const old = await upload("finn", "company-forms", "Site visit form.pdf", "application/pdf", pdf("Site visit", "Client", "Date"))
        await remove("company_forms where name in ('Site visit form', 'Tool borrowing form')")
        const page = await openForms(open)
        await shot(page, "list")
        await button(page, "Add form").click()
        await page.waitForTimeout(700)
        await shot(page, "add")
        const box = inWindow(page).locator("input:not([type=file])")
        for (const [i, words] of ["Tool borrowing form", "TG-21", "01", "Operations"].entries()) await box.nth(i).fill(words)
        await inWindow(page).locator("input[type=file]").first().setInputFiles({ name: "Tool borrowing form.pdf", mimeType: "application/pdf", buffer: pdf("Tool borrowing", "Tool", "Date") })
        await page.waitForTimeout(500)
        await shot(page, "typed")
        const form = await formRow({ name: "Site visit form", code: "TG-20", revision: "01", department: "Sales", path: old.path, file: "Site visit form.pdf" })
        const own = await openForms(open, "finn", "Site visit form")
        await scrollTo(inWindow(own).getByText(/current file/i), 0.2)
        await shot(own, "open")
        await inWindow(own).locator("input[type=file]").first().setInputFiles({ name: "Site visit form 02.pdf", mimeType: "application/pdf", buffer: pdf("Site visit", "Client", "Date", "Signature") })
        await inWindow(own).getByPlaceholder("New revision number").fill("02")
        await own.waitForTimeout(500)
        await shot(own, "new")
        await inWindow(own).getByText("Put up new revision").click()
        await inWindow(own).getByText(/^Revision 01/).waitFor()
        // Put up in the morning, whatever the time of filming
        await put("company_form_revisions set used_until = $2 where form_id = $1", [form, at(0, 10)])
        await put("company_form_events set created_at = $2 where form_id = $1 and action = 'NEW_REVISION'", [form, at(0, 10)])
        const after = await openForms(open, "finn", "Site visit form")
        await scrollTo(inWindow(after).getByText(/current file/i), 0.2)
        await shot(after, "put")
        await remove("company_forms where name in ('Site visit form', 'Tool borrowing form')")
      },
    },
    "help-file-not-there": {
      number: "8.5",
      title: "Why can't I find a file in Files?",
      level: "tricky",
      action: files,
      steps: [
        "Files lists only the files from records you can open. A file from someone else's record isn't listed for you.",
        "Check the name first: try one short word, and set the module back to All modules.",
        "Files from a plain task or a leave request aren't listed here. Open that task or request to see them.",
        "Ask the person who attached it to add you to that record, or to send you the file in a chat.",
      ],
      lines: [
        { text: "Ben says he attached the booth plan, but Cara can't find it.", do: [{ show: "none" }, { person: "Cara, operations", on: "Cara" }] },
        { text: "Files only lists what comes from records that you can open.", do: [{ ring: "Files people attached*", on: "only", pad: 6 }] },
        { text: "Ana is in that Group Task, so she sees the file. Cara isn't in it.", do: [{ person: "Ana, sales", show: "ana", how: "side", on: "Ana", look: PLAN }, { ring: "Prepare the client day", on: "Task", pad: 6 }] },
        { text: "Try a shorter word first, with All modules.", do: [{ person: "Cara, operations", show: "short", how: "side", on: "Try", look: "css:main input" }, { ring: "All modules", on: "All", up: 1, pad: 5 }] },
        { text: "Still nothing? Ask the person who attached it to send it to you.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        for (const [who, name, words, typed] of [["cara", "none", "No files match", "booth plan"], ["ana", "ana", PLAN, "booth plan"], ["cara", "short", "No files match", "booth"]]) {
          const page = await open(who, "/files", "Files")
          await page.locator("main input").first().fill(typed)
          await page.getByText(words).first().waitFor()
          await page.waitForTimeout(700)
          await shot(page, name)
        }
      },
    },
    "help-form-not-set": {
      number: "8.6",
      title: "What does Not set mean on a form?",
      level: "tricky",
      action: forms,
      steps: [
        "Under Blank form: HR hasn't added a file to download yet.",
        "Beside Code or Revision: HR hasn't given that form its code or its revision yet.",
        "Some forms are printed from the ERP, already filled in. For a leave, overtime or undertime request, HR prints it after it's approved.",
        "Do you need a blank copy now? Ask HR to add the file.",
      ],
      lines: [
        { text: "You found the form, but there's no Download. It says Not set.", do: [{ show: "form" }, { ring: "css:main tbody tr [data-phone=badge]", on: "Not", pad: 6 }] },
        { text: "It means HR hasn't added a blank file for it yet.", do: [] },
        { text: "You may not need one. File your leave in the ERP, and HR can print this form already filled in.", do: [{ look: "Leave Request", on: "leave" }] },
        { text: "Not set can also be beside the code or the revision. HR hasn't given it one yet.", do: [{ ring: "css:main tbody tr td:nth-child(3)", on: "revision", pad: 6 }] },
        { text: "Need a blank copy today? Ask HR to add the file.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        const page = await openForms(open, "ana")
        await page.locator("main input").first().fill("leave")
        await page.waitForTimeout(1200)
        await shot(page, "form")
      },
    },
    "help-file-too-big": {
      number: "8.7",
      title: "Why won't my file upload?",
      level: "tricky",
      cover: 0,
      action: files,
      steps: [
        "Photos and documents can be up to 10 MB each. Videos can be up to 100 MB, about one minute from a phone.",
        "One message takes up to 5 files.",
        "The usual kinds work: photos, videos, PDF, Word, Excel, PowerPoint and zip.",
        "Is a PDF too big? Save it again in a smaller size, or send it in parts.",
        "Is a video too long? Cut it, or film it in a lower quality.",
      ],
      lines: [
        { text: "You pick a file, and it isn't added. An error message says why.", do: [{ show: "big" }, { ring: "Full catalog.pdf: *", on: "message", up: 1, pad: 5 }] },
        { text: "Most often, it's too big. A photo or a document can be up to ten megabytes.", do: [{ rows: [["Photo or document", "Up to 10 MB each"]], on: "photo" }] },
        { text: "A video can be up to a hundred. That's about one minute from a phone.", do: [{ rows: [["Video", "Up to 100 MB each"]], on: "A" }] },
        { text: "And one message takes five files.", do: [{ rows: [["One message", "Up to 5 files"]], on: "And" }] },
        { text: "So cut the video, or save the PDF in a smaller size, and try again.", pause: 1, do: [{ show: "small", on: "cut", look: "css:textarea" }] },
      ],
      async record({ open, shot }) {
        const small = await chats(open, "Prepare the client day")
        await inWindow(small).locator("input[type=file]").first().setInputFiles({ name: "Catalog, pages 1 to 9.pdf", mimeType: "application/pdf", buffer: pdf("Catalog", "Page 1") })
        await small.waitForTimeout(700)
        await shot(small, "small")
        const page = await chats(open, "Prepare the client day")
        await inWindow(page).locator("input[type=file]").first().evaluate((el) => {
          // Made in the page: a big file takes too long to hand over
          const picked = new DataTransfer()
          picked.items.add(new File([new Uint8Array(11 * 1024 * 1024)], "Full catalog.pdf", { type: "application/pdf" }))
          el.files = picked.files
          el.dispatchEvent(new Event("change", { bubbles: true }))
        })
        await page.getByText(/Full catalog.pdf: Files can be up to/).waitFor()
        await page.waitForTimeout(500)
        await withNotice(page)
        await shot(page, "big")
      },
    },
    "help-retire-form": {
      number: "8.8",
      title: "HR: how do I retire an old form?",
      level: "tricky",
      cover: 1,
      action: forms,
      steps: [
        "Open Files, then Forms, and press the form. HR and Super Admins can do this.",
        "Press Retire form, then Retire. It leaves the list, so nobody downloads it by mistake.",
        "It isn't deleted. Turn on Show retired to see it, with its history.",
        "You can't bring a retired form back, so check first.",
        "If Retire form is faded, the ERP prints that form itself, like the Leave Request. Those can't be retired.",
      ],
      lines: [
        { text: "Nobody should use this old form anymore. So take it off the list.", do: [{ show: "form" }, { person: "Finn, HR", on: "list" }] },
        { text: "Open it, and tap Retire form. Then tap Retire.", do: [{ tap: "Retire form", then: "sure", on: "Retire" }, { tap: "Retire", then: "gone", how: "down", on: "Then", look: "Show retired" }] },
        { text: "It's gone from the list. Turn on Show retired to see it again.", do: [{ tap: "css:[role=switch]", then: "shown", on: "Turn", look: "Old site checklist*" }] },
        { text: "You can still read it, but you can't bring it back. So check before you retire a form.", do: [] },
        { text: "Is the button faded? Then the ERP prints that form itself, like this Leave Request. It has to stay.", pause: 1, do: [{ show: "stays", how: "side", on: "faded" }, { ring: "Retire form", on: "prints", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await formRow({ name: "Old site checklist", code: "TG-04", revision: "01", department: "Technical" })
        const page = await openForms(open, "finn", "Old site checklist")
        await shot(page, "form")
        await inWindow(page).getByText("Retire form").click()
        await page.waitForTimeout(700)
        await shot(page, "sure")
        await page.getByText("Retire", { exact: true }).last().click()
        await page.waitForTimeout(7000)
        const list = await openForms(open)
        await shot(list, "gone")
        await list.getByRole("switch").first().click()
        await scrollTo(list.getByText("Old site checklist"), 0.4)
        await list.waitForTimeout(500)
        await shot(list, "shown")
        await shot(await openForms(open, "finn", "Leave Request"), "stays")
        await remove("company_forms where name = 'Old site checklist'")
      },
    },
  },
}
