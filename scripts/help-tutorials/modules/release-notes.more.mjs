import { button, scrollTo } from "../screen.mjs"
import { at, db, people, remove, seed } from "../seed.mjs"
import { REEL, onShow, openReel } from "./release-notes.mjs"

const action = { label: "Open Release Notes", to: "/release-notes" }
/** What people wrote under the reel yesterday morning, `[who, words, the number of the comment it answers]`. */
const comments = async (list) => {
  await remove("release_reel_comments where true")
  await db(async (client) => {
    const id = await people(client)
    const made = []
    for (const [i, [who, words, answers]] of list.entries())
      made.push((await client.query("insert into public.release_reel_comments (reel_id, author_id, content, created_at, parent_id) values ($1, $2, $3, $4, $5) returning id", [REEL, id[who], words, at(-1, 9, 10 + i * 14), made[answers] ?? null])).rows[0].id)
  })
}
const reel = async (open, who) => {
  const page = await open(who, `/release-notes?reel=${REEL}`, "ERP updates")
  await openReel(page)
  return page
}
const talk = async (page) => {
  await button(onShow(page), /^Comment/).click()
  await page.getByPlaceholder("Write a comment, or @ a name").waitFor()
  await page.waitForTimeout(1200)
}

export default {
  seed,
  tutorials: {
    "help-ask-it": {
      number: "11.3",
      title: "Can I ask IT something privately?",
      level: "everyday",
      action,
      steps: [
        "In Release Notes, open the reel or help video that you have a question about.",
        "Press Comment, then Ask IT privately at the top.",
        "Type your question and press Send. Only IT and you can read it.",
        "The answer is under Report a bug, in My reports. You get a notice when IT writes back.",
      ],
      lines: [
        { text: "You have a question about a change, but you don't want everyone to read it.", do: [{ show: "reel" }] },
        { text: "Tap Comment. At the top, tap Ask IT privately.", do: [{ tap: "css:.comment-button", then: "comments", on: "Comment", look: "Comments*" }, { tap: "Ask IT privately", then: "ask", on: "Ask", look: "Your question*" }] },
        { text: "Type your question, and send it.", do: [{ show: "typed", on: "Type", look: "Your question*" }, { ring: "css:.send-question", on: "send", pad: 4 }] },
        { text: "Only IT reads it. Your coworkers don't see it.", do: [] },
        { text: "For the answer, open Report a bug, and tap My reports.", pause: 1.8, do: [{ show: "home", how: "side", on: "answer" }, { tap: "css:.bug-button", then: "bug", how: "up", on: "Report", look: "css:.my-reports" }, { tap: "My reports", then: "reports", on: "tap", look: "css:.my-question" }] },
        { text: "Open your question. The answer is under it.", pause: 1, do: [{ tap: "css:.my-question", then: "answer", how: "up", on: "question" }] },
      ],
      async record({ open, shot }) {
        await comments([["ben", "I used it this morning. The floor was dry in ten minutes."]])
        const page = await reel(open, "ana")
        await button(onShow(page), /^Comment/).evaluate((el) => el.classList.add("comment-button"))
        await shot(page, "reel")
        await talk(page)
        await shot(page, "comments")
        await page.getByText("Ask IT privately").click()
        await page.getByText(/Your question/).waitFor()
        await page.waitForTimeout(700)
        await shot(page, "ask")
        await page.locator("textarea:visible").last().fill("Can I report a room on another floor?")
        await page.getByRole("button", { name: "Send", exact: true }).last().evaluate((el) => el.classList.add("send-question"))
        await shot(page, "typed")
        await remove("bug_report_notes where true")
        await remove("bug_reports where true")
        await db(async (client) => {
          const id = await people(client)
          await client.query("set session_replication_role = replica")
          const report = (await client.query("insert into public.bug_reports (reporter_id, description, page_url, created_at) values ($1, $2, '/release-notes', $3) returning id", [id.ana, 'Question about the reel "Spotted a mess? Report it on your phone":\nCan I report a room on another floor?', at(-1, 9, 20)])).rows[0].id
          await client.query("insert into public.bug_report_notes (report_id, author_id, body, created_at) values ($1, $2, 'Yes, any floor. Pick the floor above the map, or find it in the list.', $3)", [report, id.ivy, at(-1, 10, 5)])
        })
        const mine = await open("ana", "/", "Needs me today")
        const bug = mine.locator("header button:has(.lucide-bug)").first()
        await bug.evaluate((el) => el.classList.add("bug-button"))
        await shot(mine, "home")
        await bug.click()
        await mine.getByText("My reports").waitFor()
        await mine.getByText("My reports").last().evaluate((el) => el.classList.add("my-reports"))
        await mine.waitForTimeout(700)
        await shot(mine, "bug")
        await mine.getByText("My reports").last().click()
        const question = mine.getByText(/Question about/).first()
        await question.waitFor()
        await mine.waitForTimeout(1200)
        await question.evaluate((el) => el.classList.add("my-question"))
        await shot(mine, "reports")
        await question.click()
        await mine.waitForTimeout(1500)
        await shot(mine, "answer")
        await remove("bug_report_notes where true")
        await remove("bug_reports where true")
      },
    },
    "help-read-changes": {
      number: "11.4",
      title: "Can I read the changes instead of watching?",
      level: "everyday",
      action,
      steps: [
        "Yes. Below the reels, the Overview lists every change in one line, by area.",
        "Press a line to go to its area. Press it again there to read more.",
        "Or pick your area at the top (on a phone, press Overview), like Time Off & HR, to see only its changes.",
        "In a reel, press Steps for the same thing in writing.",
      ],
      lines: [
        { text: "No time to watch, or no sound? You can read it all.", do: [{ show: "notes" }] },
        { text: "Below the reels, every change has one line, under its area.", do: [{ show: "lines", how: "down", on: "Below" }] },
        { text: "Tap a line to go to its area. Tap it there to read more.", do: [{ tap: "css:button.one-change", then: "one", on: "line" }, { tap: "css:.one-row", then: "opened", on: "there", look: "css:.one-row" }] },
        { text: "Or pick your area at the top, and see only what changed there.", do: [{ show: "areas", how: "down", on: "pick" }, { tap: "css:.area-one", then: "area", on: "see" }] },
        { text: "And in a reel, tap Steps to read what to do.", pause: 1, do: [{ show: "reel", how: "side", on: "reel" }, { tap: "Steps", then: "steps", on: "Steps", look: "The steps" }] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/release-notes", "Watch what's new")
        await page.waitForTimeout(1200)
        await shot(page, "notes")
        const line = page.locator("main section li button:not(section[aria-label=\"Watch what's new\"] *)").first()
        await scrollTo(line, 0.4)
        await line.evaluate((el) => el.classList.add("one-change"))
        await page.waitForTimeout(500)
        await shot(page, "lines")
        await line.click()
        await page.waitForTimeout(1800)
        const row = page.locator("main li h3 button").first()
        await row.evaluate((el) => el.classList.add("one-row"))
        await shot(page, "one")
        await row.click()
        await page.waitForTimeout(1500)
        await scrollTo(row, 0.12)
        await page.waitForTimeout(500)
        await shot(page, "opened")
        const area = await open("ana", "/release-notes", "Watch what's new")
        await area.getByRole("combobox").first().click()
        const one = area.getByRole("option", { name: "Time Off & HR" })
        await one.evaluate((el) => el.classList.add("area-one"))
        await area.waitForTimeout(500)
        await shot(area, "areas")
        await one.click()
        await area.waitForTimeout(1500)
        await shot(area, "area")
        const video = await reel(open, "ana")
        await shot(video, "reel")
        await button(onShow(video), /Steps/).click()
        await video.waitForTimeout(700)
        await shot(video, "steps")
      },
    },
    "help-remove-comment": {
      number: "11.5",
      title: "Who can read my comment on a reel?",
      level: "tricky",
      cover: 1,
      action,
      steps: [
        "Everyone in the company can read a comment on a reel.",
        "To take yours back, press Remove under it, then Remove again. Its words are deleted for everyone.",
        "If someone replied, the replies stay, and yours says Comment removed.",
        "For something private, use Ask IT privately at the top of the comments.",
      ],
      lines: [
        { text: "You wrote a comment on a reel. The whole company can read it.", do: [{ show: "mine", look: "My mistake*" }] },
        { text: "Not what you wanted? Tap Remove under your comment.", do: [{ tap: "Remove", then: "sure", on: "Remove" }] },
        { text: "Tap Remove again. Your words are deleted for everyone.", do: [{ tap: "css:.sure-remove", then: "gone", on: "again", look: "Comment removed" }] },
        { text: "Did someone reply? The reply stays, under Comment removed.", do: [{ ring: "Comment removed", on: "stays", up: 1, pad: 6 }] },
        { text: "Is it only for IT? Then use Ask IT privately.", pause: 1, do: [{ ring: "Ask IT privately", on: "Ask", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await comments([["ben", "I used it this morning. The floor was dry in ten minutes."], ["ana", "My mistake, I spilled the coffee there."], ["ben", "No problem, it's clean now.", 1]])
        const page = await reel(open, "ana")
        await talk(page)
        await shot(page, "mine")
        await page.getByText("Remove", { exact: true }).first().click()
        await page.getByText("Remove this comment?").waitFor()
        await page.waitForTimeout(500)
        const sure = page.getByRole("button", { name: "Remove", exact: true }).last()
        await sure.evaluate((el) => el.classList.add("sure-remove"))
        await shot(page, "sure")
        await sure.click()
        await page.getByText("Comment removed").waitFor()
        await page.waitForTimeout(1000)
        await shot(page, "gone")
        await remove("release_reel_comments where true")
      },
    },
  },
}
