import { button } from "../screen.mjs"
import { chat, db, groupTasks, pdf, people, seed, upload } from "../seed.mjs"

export default {
  async seed() {
    await seed()
    const tasks = await groupTasks()
    const plan = await upload("ben", "attachments", "Booth plan.pdf", "application/pdf", pdf("Booth plan", "Table on the left", "Two racks at the back"))
    const list = await upload("ana", "attachments", "Client list.pdf", "application/pdf", pdf("Client list", "Sample Harbor", "Sample Clinic"))
    await chat(tasks["Prepare the client day"], [
      ["ben", "The booth plan is ready.", { attachments: [{ url: plan.url, name: "Booth plan.pdf", type: "application/pdf", bytes: 912 }] }],
      ["ana", "And here is the client list.", { attachments: [{ url: list.url, name: "Client list.pdf", type: "application/pdf", bytes: 884 }] }],
      ["hugo", "Thank you, both."],
    ])
    // A company form with a file to download
    const form = await upload("finn", "company-forms", "Overtime form.pdf", "application/pdf", pdf("Overtime request", "Name", "Date and time", "Reason"))
    await db(async (client) => {
      await client.query("set session_replication_role = replica")
      await client.query("update public.company_forms set file_path = $1, file_name = 'Overtime form.pdf', code = 'TG-12', revision = '01', created_by = $2 where name = 'Overtime Request'", [form.path, (await people(client)).finn])
      await client.query("set session_replication_role = default")
    })
  },
  tutorials: {
    "help-find-file": {
      number: "8.1",
      title: "Where is that file someone attached?",
      level: "basic",
      action: { label: "Open Files", to: "/files" },
      steps: [
        "Open Files in the side menu.",
        "It lists files from every record you can open, the newest first.",
        "Type part of the file's name, or pick a module, like Group Tasks.",
        "Press the file to open it. Press the record under it to see where it came from.",
      ],
      lines: [
        { text: "Someone attached a file last week, and you don't remember where.", pause: 0.5, do: [{ show: "files" }] },
        { text: "Open Files. It lists the files from every record that you can open.", do: [{ ring: "css:main table", on: "files", pad: 4 }] },
        { text: "Type part of its name.", do: [{ show: "found", on: "Type", look: "css:main input" }] },
        { text: "Or pick a module, to see only the files from there.", do: [{ show: "files", on: "Or" }, { ring: "All modules", on: "module", up: 1, pad: 5 }] },
        { text: "Tap the file to open it. You can also go to the task that it came from.", pause: 1, do: [{ tap: "Booth plan.pdf", on: "Tap" }, { ring: "Prepare the client day", on: "task", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/files", "Booth plan.pdf")
        await shot(page, "files")
        await page.locator("main input").first().fill("booth")
        await page.waitForTimeout(1500)
        await shot(page, "found")
      },
    },
    "help-download-form": {
      number: "8.2",
      title: "Where do I get a blank company form?",
      level: "basic",
      action: { label: "Open the forms", to: "/files?tab=forms" },
      steps: [
        "Open Files, then press Forms.",
        "Search by the form's name, code or department.",
        "Press Download. You always get the current version.",
        "Not set means HR hasn't added a blank file yet. The ERP prints some of these for you, already filled in, like a leave request.",
      ],
      lines: [
        { text: "Need a blank form to print or fill in? Don't use an old copy.", pause: 0.5, do: [{ show: "files" }] },
        { text: "Open Files, then tap Forms.", do: [{ tap: "Forms", then: "forms", on: "tap" }] },
        { text: "The company's forms are all listed here.", do: [{ look: "Commission Computation Sheet", on: "all" }] },
        { text: "Type what you're looking for, like overtime.", do: [{ show: "found", on: "Type", look: "Overtime Request" }] },
        { text: "Tap Download. It's always the current version.", do: [{ tap: "Download", on: "Tap" }, { ring: ["TG-12", "01"], on: "current", pad: 8 }] },
        { text: "Does it say Not set? Then HR hasn't added a blank file for that form yet.", pause: 1, do: [{ show: "forms", on: "Does" }, { ring: "css:main tbody tr:first-child [data-phone=badge]", on: "Not", pad: 6 }] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/files", "Booth plan.pdf")
        await shot(page, "files")
        await page.getByText("Forms", { exact: true }).last().click()
        await button(page, /Download/).waitFor()
        await page.waitForTimeout(600)
        await shot(page, "forms")
        await page.locator("main input").first().fill("overtime")
        await page.waitForTimeout(1200)
        await shot(page, "found")
      },
    },
  },
}
