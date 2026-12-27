import { button, inWindow, menu, picture } from "../screen.mjs"
import { chat, groupTasks, notify, pdf, seed, upload } from "../seed.mjs"

/** Opens the list of chats from the side menu, and one of them when it is named. */
async function chats(open, name) {
  const page = await open("ana", "/", "Needs me today")
  await menu(page).click()
  await page.waitForTimeout(800)
  if (!name) return page
  await openList(page)
  await page.getByText(name).last().click()
  await page.getByPlaceholder(/Write a message/).waitFor()
  await page.waitForTimeout(1800)
  return page
}
async function openList(page) {
  await page.locator("[role=dialog] [title=Chats]").first().click()
  await page.getByPlaceholder(/Search conversations/).waitFor()
  await page.waitForTimeout(1200)
}

/** Two chats, the same at the start of every tutorial. */
async function conversations() {
  const tasks = await groupTasks()
  const plan = await upload("ben", "attachments", "Booth plan.pdf", "application/pdf", pdf("Booth plan", "Table on the left", "Two racks at the back"))
  await chat(tasks["Year-end stock count"], [["cara", "We start with the second shelf."], ["ben", "The first shelf is done."]])
  await chat(tasks["Prepare the client day"], [
    ["ben", "The booth plan is ready.", { attachments: [{ url: plan.url, name: "Booth plan.pdf", type: "application/pdf", bytes: 912 }] }],
    ["hugo", "Looks good. How many clients are coming?"],
    ["ana", "Five said yes so far."],
    ["ben", "Then I will bring two more chairs."],
  ])
}

export default {
  seed,
  tutorials: {
    "help-find-chats": {
      number: "9.1",
      title: "Where are my chats?",
      level: "basic",
      action: { label: "Open Group Tasks", to: "/group-tasks" },
      steps: [
        "Open the side menu, and press the chat icon at the top.",
        "Every chat you're part of is listed, the newest first. A red dot means something is unread.",
        "Each chat belongs to a record: a task, a deal, or a request.",
        "Press Details at the top of a chat to open its record.",
      ],
      lines: [
        { text: "Someone sent you a message in the ERP. Where do you read it?", pause: 0.5, do: [{ show: "menu" }] },
        { text: "Open the side menu, and tap the chat icon. The number counts what's unread.", do: [{ tap: "css:button:has(.lucide-message-circle)", then: "list", how: "up", on: "chat" }] },
        { text: "Here are all your chats, with the newest on top.", do: [{ look: "Prepare the client day", on: "chats" }] },
        { text: "Every chat belongs to something: a task, a deal, or a request.", do: [{ ring: "Prepare the client day", on: "belongs", up: 2, pad: 6 }] },
        { text: "Tap one to read it and answer.", do: [{ tap: "Prepare the client day", then: "chat", on: "Tap" }] },
        { text: "Details opens the task itself.", pause: 1, do: [{ ring: "Details", on: "Details", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await seed()
        await conversations()
        const page = await chats(open)
        await shot(page, "menu")
        await openList(page)
        await shot(page, "list")
        const again = await chats(open, "Prepare the client day")
        await shot(again, "chat")
      },
    },
    "help-mention": {
      number: "9.2",
      title: "How do I mention someone?",
      level: "basic",
      action: { label: "Open Group Tasks", to: "/group-tasks" },
      steps: [
        "In a chat or a comment, type @ and the first letters of the name.",
        "Pick the person from the list. Only people who can open the record are there.",
        "Write the rest, and press Send.",
        "They get a notice that opens this chat.",
      ],
      recap: ["Type @ and a name", "Pick the person", "Send"],
      lines: [
        { text: "Need an answer from one person? Mention them, so they get a notice.", pause: 0.5, do: [{ show: "chat" }] },
        { text: "Type the at sign, then the first letters of the name.", do: [{ show: "typing", on: "at", look: "@Be" }] },
        { text: "Pick the person from the list.", do: [{ tap: "Ben Demo", then: "picked", on: "Pick" }] },
        { text: "Write your message, and tap Send.", do: [{ show: "written", on: "Write", look: "@Ben Demo*" }, { tap: "Send", then: "sent", on: "tap" }] },
        { text: "Ben gets a notice. One tap opens this chat.", do: [{ person: "Ben, operations", show: "notice", how: "side", on: "Ben", look: "You were mentioned*" }] },
        { text: "So: the at sign, pick the name, and send.", recap: true, pause: 1 },
      ],
      async record({ open, shot }) {
        await seed()
        await conversations()
        const page = await chats(open, "Prepare the client day")
        await shot(page, "chat")
        const box = page.getByPlaceholder(/Write a message/)
        await box.click()
        await box.pressSequentially("@Be")
        await page.waitForTimeout(900)
        await shot(page, "typing")
        await page.getByText("Ben Demo", { exact: true }).last().click()
        await page.waitForTimeout(400)
        await shot(page, "picked")
        await page.keyboard.type("can you bring the banner too?")
        await page.waitForTimeout(400)
        await shot(page, "written")
        await inWindow(page).getByRole("button", { name: /^Send/ }).last().click()
        await page.waitForTimeout(2500)
        await shot(page, "sent")
        // The notice itself comes from the push service, which a recording doesn't reach
        await notify("ben", [["ana", "GROUP_TASK_MENTION", "You were mentioned in a group task", 'Ana Demo mentioned you: "@Ben Demo can you bring the banner too?"']])
        const ben = await open("ben", "/", "Needs me today")
        await button(ben, /^Notifications/).click()
        await ben.waitForTimeout(1500)
        await shot(ben, "notice")
      },
    },
    "help-chat-reply": {
      number: "9.3",
      title: "How do I reply, react, or send a file?",
      level: "basic",
      action: { label: "Open Group Tasks", to: "/group-tasks" },
      steps: [
        "On a phone, hold a message. On a computer, point at it and press the three dots.",
        "Press an emoji to react, or Reply to answer that message. On a phone you can also swipe it.",
        "To send a file, press the paper clip, or paste a picture into the box.",
        "Press Send.",
      ],
      lines: [
        { text: "Want to answer one message in a busy chat?", pause: 0.5, do: [{ show: "chat" }] },
        { text: "Hold the message. On a computer, tap the three dots beside it.", do: [{ tap: "Then I will bring*", then: "actions", on: "Hold", look: "Then I will bring*" }] },
        { text: "Pick an emoji to react.", do: [{ ring: ["👍", "😡"], on: "emoji", pad: 8 }] },
        { text: "Or tap Reply. Your answer stays with that message.", do: [{ tap: "Reply", then: "reply", on: "tap" }, { ring: "Replying to*", on: "answer", up: 1, pad: 6 }] },
        { text: "The paper clip adds a photo or a file. You can paste one too.", do: [{ show: "file", on: "clip", look: "css:textarea" }] },
        { text: "Then tap Send.", pause: 1, do: [{ tap: "Send", then: "sent", on: "Send" }] },
      ],
      async record({ open, shot }) {
        await seed()
        await conversations()
        const page = await chats(open, "Prepare the client day")
        await shot(page, "chat")
        await page.locator('[aria-label="Message actions"]').last().evaluate((el) => el.click())
        await page.waitForTimeout(600)
        await shot(page, "actions")
        await page.getByText("Reply", { exact: true }).last().click()
        await page.waitForTimeout(500)
        await shot(page, "reply")
        await inWindow(page).locator("input[type=file]").first().setInputFiles(await picture(page, "tower", "Chairs.jpg"))
        await page.getByPlaceholder(/Write a message/).fill("Thank you. This is where they go.")
        await page.waitForTimeout(900)
        await shot(page, "file")
        await inWindow(page).getByRole("button", { name: /^Send/ }).last().click()
        await page.waitForTimeout(4000)
        await shot(page, "sent")
      },
    },
  },
}
