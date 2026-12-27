import { inWindow } from "../screen.mjs"
import { at, chat, db, groupTasks, people, put, remove, seed, task } from "../seed.mjs"
import { chats, conversations } from "./chat.mjs"
import { quietRequest, request, requestChat } from "./files.more.mjs"

const action = { label: "Open Group Tasks", to: "/group-tasks" }
const DAY = "Prepare the client day"
/** A long chat, whose last answer quotes a message far above it. */
const longChat = async () => {
  const tasks = await groupTasks()
  await chat(tasks[DAY], [
    ["hugo", "Which room can we use for the client day?"],
    ["ben", "I will ask Gina today."],
    ["ana", "The booth needs a wall with a plug."],
    ["ana", "Five clients said yes so far."],
    ["hugo", "Good. Please call the other three."],
    ["ana", "I called them. Two more are coming."],
    ["ben", "Then I will bring two more chairs."],
    ["hugo", "Thank you, Ben."],
    ["ben", "The banner is printed too."],
    ["ana", "Great, I will pick it up tomorrow."],
    ["ben", "We can use the Conference Room."],
  ])
  await db(async (client) => {
    const first = (await client.query("select id from public.committee_task_activity where content like 'Which room%'")).rows[0].id
    await client.query("update public.committee_task_activity set metadata = $1 where content like 'We can use%'", [JSON.stringify({ replyTo: { id: first, authorName: "Hugo Demo", content: "Which room can we use for the client day?" } })])
  })
}
const openMembers = async (page) => {
  await inWindow(page).locator("button:has(.lucide-users)").first().click()
  await page.getByText("Add member").last().waitFor()
  await page.waitForTimeout(800)
}

export default {
  seed,
  tutorials: {
    "help-one-chat-window": {
      number: "9.4",
      title: "Which chats are in the chat window?",
      level: "everyday",
      action,
      steps: [
        "The chat window holds the chats of your tasks and Group Tasks, the newest first. It keeps the last 30. For an older one, open the task itself.",
        "Search by the task's name. On a PC, the list is on the left and the open chat on the right.",
        "To clear the list, press Select, tick the old ones and press Archive. They move to Archived, only for you, and stay there even when someone writes again.",
        "The chat of a Purchase Request, SOR, IPAS or Transmittal is inside that record.",
      ],
      lines: [
        { text: "Your team writes about many tasks. You can read all of it in one window.", do: [{ show: "list" }] },
        { text: "It has the chats of your tasks, and your Group Tasks.", do: [{ ring: "Quotation for Sample Harbor", on: "chats", up: 2, pad: 6 }, { ring: DAY, on: "Group", up: 2, pad: 6 }] },
        { text: "Too many? Type part of the task's name.", do: [{ show: "found", on: "Type", look: "css:[role=dialog] input" }] },
        { text: "To put old chats away, tap Select, choose them, and tap Archive.", do: [{ show: "list", on: "old" }, { tap: "Select", then: "select", on: "Select" }, { show: "chosen", on: "choose" }, { ring: "Archive", on: "Archive", pad: 6 }] },
        { text: "Looking for the chat of a purchase request or a deal? It's inside that record.", pause: 1, do: [{ show: "request", how: "side", on: "request", look: "css:textarea" }] },
      ],
      async record({ open, shot }) {
        await seed()
        await conversations()
        await db(async (client) => {
          const who = await people(client)
          await client.query("insert into public.task_activity (task_id, author_id, type, content, created_at) select id, $1, 'COMMENT', 'Please add the delivery date.', now() - interval '25 minutes' from public.tasks where project_title = 'Quotation for Sample Harbor'", [who.hugo])
        })
        const page = await chats(open)
        await page.locator("[role=dialog] [title=Chats]").first().click()
        await page.getByText("Year-end stock count").last().waitFor()
        await page.waitForTimeout(900)
        await shot(page, "list")
        const search = page.getByPlaceholder(/Search conversations/)
        await search.fill("stock")
        await page.waitForTimeout(700)
        await shot(page, "found")
        await search.fill("")
        await page.getByText("Select", { exact: true }).last().click()
        await page.waitForTimeout(500)
        await shot(page, "select")
        await page.getByText("Year-end stock count").last().click()
        await page.waitForTimeout(500)
        await shot(page, "chosen")
        await quietRequest()
        await shot(await requestChat(open, "ana"), "request")
      },
    },
    "help-chat-quote": {
      number: "9.5",
      title: "Which message is this an answer to?",
      level: "everyday",
      action,
      steps: [
        "When someone uses Reply, the first message is quoted above the answer.",
        "Press the quote. The chat goes to the original message and marks it for a moment.",
        "Go back down to the last message to carry on.",
      ],
      lines: [
        { text: "Ben answered an older message. But which one?", do: [{ show: "end" }, { look: "We can use the*", on: "answered" }] },
        { text: "It's quoted above the answer.", do: [{ ring: "css:[data-reply-quote]", on: "quoted", pad: 6 }] },
        { text: "Tap the quote, and the chat goes back to the original message.", do: [{ tap: "css:[data-reply-quote]", then: "start", how: "down", on: "Tap", look: "Which room can*" }] },
        { text: "So you can read what was said around it.", do: [{ look: "The booth needs*", on: "around" }] },
        { text: "Do the same for others: tap Reply when you answer one message.", pause: 1, do: [{ show: "end", how: "up", on: "Reply", look: "We can use the*" }] },
      ],
      async record({ open, shot }) {
        await seed()
        await longChat()
        const page = await chats(open, DAY)
        await shot(page, "end")
        await page.locator("[data-reply-quote]").last().click()
        await page.waitForTimeout(900)
        await shot(page, "start")
      },
    },
    "help-chat-unsend": {
      number: "9.6",
      title: "I sent the wrong message. Can I take it back?",
      level: "tricky",
      cover: 1,
      action,
      steps: [
        "Yes, within 15 minutes, and only your own message. This works in the chats of tasks and Group Tasks.",
        "On a phone, hold the message. On a computer, point at it and press the three dots.",
        "Press Unsend. It then says Message removed for everyone.",
        "Someone may have read it already, in the chat or in the notice on their phone.",
        "After 15 minutes, or in the chat of another record, write a new message to correct it.",
      ],
      lines: [
        { text: "You sent a message to the wrong chat. Take it back.", do: [{ show: "sent" }, { look: "Lunch at twelve?*", on: "message" }] },
        { text: "Hold your message, and tap Unsend.", do: [{ tap: "Lunch at twelve?*", then: "menu", on: "Hold", look: "Unsend" }, { tap: "Unsend", then: "removed", on: "Unsend", look: "Message removed" }] },
        { text: "Now it says Message removed, for everyone.", do: [{ ring: "Message removed", on: "removed", pad: 8 }] },
        { text: "You have fifteen minutes. After that, Unsend is gone.", do: [] },
        { text: "Someone may have read it before that. So if it matters, tell them.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await seed()
        await conversations()
        const page = await chats(open, DAY)
        await page.getByPlaceholder(/Write a message/).fill("Lunch at twelve? I will bring the food.")
        await inWindow(page).getByRole("button", { name: /^Send/ }).last().click()
        await page.getByText("Lunch at twelve?").last().waitFor()
        await page.waitForTimeout(2500)
        await shot(page, "sent")
        await page.locator('[aria-label="Message actions"]').last().evaluate((el) => el.click())
        await page.waitForTimeout(600)
        await shot(page, "menu")
        await page.getByText("Unsend", { exact: true }).last().click()
        await page.waitForTimeout(700)
        const sure = page.getByRole("button", { name: /^(unsend|remove|confirm)/i }).last()
        if (await sure.isVisible().catch(() => false)) await sure.click()
        await page.getByText("Message removed").last().waitFor()
        await page.waitForTimeout(6000)
        await shot(page, "removed")
      },
    },
    "help-mention-missing": {
      number: "9.7",
      title: "Why isn't someone on the @ list?",
      level: "tricky",
      cover: 1,
      action: { label: "Open Purchase Requests", to: "/purchasing" },
      steps: [
        "In the chat of a Purchase Request, the @ list shows only its members.",
        "Someone from Purchasing who is on the request, or a Super Admin, can add the person: press the icon with two people (on a computer, Members), then Add member, and pick the name.",
        "In an IPAS or a Transmittal, it shows only people who can open those records.",
        "In an SOR, everyone is on the list. The person you mention can then look at that SOR.",
      ],
      lines: [
        { text: "You want to mention Ben, but Ben isn't on the list.", do: [{ show: "none" }, { person: "Dan, purchasing", on: "Ben" }, { look: "css:textarea", on: "but" }] },
        { text: "In a purchase request, the list only shows its members. Ben isn't one yet.", do: [{ ring: "2 members", on: "members", pad: 6 }] },
        { text: "Dan is from Purchasing, so Dan can add Ben. Tap the two people at the top, then Add member.", do: [{ show: "team", how: "side", on: "Dan" }, { tap: "css:.members", then: "members", how: "up", on: "people", look: "Add member" }, { tap: "Add member", then: "pick", on: "Add", look: "Pick who to add" }] },
        { text: "Pick the name, and Ben is in.", do: [{ tap: "Ben Demo", then: "added", on: "name", look: "Ben Demo" }, { ring: "Ben Demo", on: "in", up: 1, pad: 6 }] },
        { text: "Now you can mention Ben, who gets a notice.", pause: 1, do: [{ show: "found", how: "side", on: "mention", look: "Ben Demo" }] },
      ],
      async record({ open, shot, db }) {
        const id = await db(people)
        await quietRequest()
        const page = await requestChat(open, "dan")
        const typed = async (on) => {
          await on.getByPlaceholder(/Message the request/).click()
          await on.keyboard.type("@Be")
          await on.waitForTimeout(900)
        }
        await typed(page)
        await shot(page, "none")
        const team = await request(open, "dan")
        await inWindow(team).locator("button:has(.lucide-users)").first().evaluate((el) => el.classList.add("members"))
        await shot(team, "team")
        await openMembers(team)
        await shot(team, "members")
        await team.getByText("Add member").last().click()
        await team.waitForTimeout(400)
        await team.getByText("Pick who to add").last().click()
        await team.waitForTimeout(500)
        await shot(team, "pick")
        await team.getByText("Ben Demo", { exact: true }).last().click()
        await team.waitForTimeout(2500)
        await shot(team, "added")
        await put("purchase_request_messages set created_at = $1 where content like '%Ben Demo%'", [at(0, 10, 20)])
        const after = await requestChat(open, "dan")
        await typed(after)
        await shot(after, "found")
        await remove("purchase_request_members where employee_id = $1", [id.ben])
        await remove("purchase_request_messages where content like '%Ben Demo%'")
      },
    },
    "help-chat-closed": {
      number: "9.8",
      title: "Why can't I write in this chat?",
      level: "tricky",
      action,
      steps: [
        "Its record was deleted or cancelled. The chat stays so you can still read it.",
        "The message box says: Input disabled. The associated record has been deleted.",
        "Write in the chat of the new task, or make a Group Task with the same people.",
      ],
      lines: [
        { text: "You open a chat, but there's no place to type.", do: [{ show: "closed" }] },
        { text: "The task it belongs to was deleted. This bar at the top says so.", do: [{ ring: "Deleted Record:", on: "bar", up: 1, pad: 6 }] },
        { text: "You can still read everything that was said.", do: [{ look: "I sent the first draft*", on: "read" }] },
        { text: "But nobody can add a message anymore.", do: [{ ring: "Input disabled.*", on: "add", pad: 5 }] },
        { text: "Is the work going on in a new task? Write in that one.", pause: 1, do: [{ show: "next", how: "side", on: "work" }] },
      ],
      async record({ open, shot, db }) {
        await seed()
        const id = await task("ana", "Old price list for Sample Harbor", { words: "Prepare the list." })
        const next = await task("ana", "New price list for Sample Harbor", { words: "Prepare the new list.", status: "INCOMPLETE" })
        await db(async (client) => {
          const who = await people(client)
          await client.query("insert into public.task_activity (task_id, author_id, type, content, created_at) values ($1, $2, 'COMMENT', 'Here is the task for the new list.', now() - interval '12 minutes')", [next, who.hugo])
          for (const [i, [by, words]] of [["hugo", "Can you send me the price list?"], ["ana", "I sent the first draft this morning."], ["hugo", "Thank you. We use the new list from now on."]].entries())
            await client.query("insert into public.task_activity (task_id, author_id, type, content, created_at) values ($1, $2, 'COMMENT', $3, now() - $4 * interval '20 minutes')", [id, who[by], words, 4 - i])
        })
        await put("tasks set status = 'DELETED' where id = $1", [id])
        const page = await chats(open)
        await page.locator("[role=dialog] [title=Chats]").first().click()
        await page.getByText("Old price list for Sample Harbor").last().click()
        await page.getByText(/Input disabled/).waitFor()
        await page.waitForTimeout(1200)
        await shot(page, "closed")
        await shot(await chats(open, "New price list for Sample Harbor"), "next")
        await remove("tasks where id in ($1, $2)", [id, next])
      },
    },
  },
}
