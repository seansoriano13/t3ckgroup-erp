import { button, menu, plus, scrollTo } from "../screen.mjs"
import { groupTasks, notify, people, rpc, seed } from "../seed.mjs"

export const memo = (subject = "Year-end office schedule", body = "The office closes at noon on December 31 and opens again on January 4.\n\nPlease finish your open tasks before you leave.") =>
  rpc("finn", "post_memo", { p_subject: subject, p_body: body, p_audience_all: true, p_departments: [], p_pinned_hours: 24, p_pdf_path: null, p_pdf_name: null, p_pictures: [] })

export default {
  async seed() {
    await seed()
    await groupTasks()
  },
  tutorials: {
    "help-sign-in": {
      number: "1.1",
      title: "How do I sign in?",
      level: "basic",
      action: { label: "Open your Dashboard", to: "/" },
      steps: [
        "Open the ERP on your phone or computer.",
        "With a Google work account, press Sign in with Google and choose that account.",
        "With a password, type your email and password, then press Sign in.",
        "Your Dashboard opens, and you stay signed in on that device. Sign out in Settings signs you out on every device.",
      ],
      lines: [
        { text: "There are two ways to sign in to the ERP.", pause: 0.5, do: [{ show: "login" }, { look: "Email address*" }] },
        { text: "If you have a Google work account, tap Sign in with Google, and choose that account.", do: [{ ring: "Sign in with Google", on: "Sign", up: 2, pad: 4 }] },
        { text: "If you were given a password, type your email, then the password.", do: [{ look: "Password*", on: "type" }, { show: "email", on: "email" }, { show: "typed", on: "the", ring: "css:input:nth(1)" }] },
        { text: "Then tap Sign in, and your Dashboard opens.", do: [{ tap: "Sign in", then: "dashboard", on: "Sign" }] },
        { text: "You stay signed in on that phone or computer. To leave, open Settings, and tap Sign out.", do: [{ show: "settings", how: "side", on: "open", look: "Sign out" }, { ring: "Sign out", on: "tap" }] },
      ],
      async record({ open, shot }) {
        const page = await open(null, "/login", "Forgot password?")
        await shot(page, "login")
        await page.locator("input[type=email]").fill("ana@demo.local")
        await shot(page, "email")
        await page.locator("input[type=password]").fill("password")
        await shot(page, "typed")
        const ana = await open("ana", "/", "Needs me today")
        await shot(ana, "dashboard")
        const settings = await open("ana", "/settings", "Sign out")
        await shot(settings, "settings")
      },
    },
    "help-change-password": {
      number: "1.2",
      title: "How do I change my password?",
      level: "basic",
      action: { label: "Open My Profile", to: "/profile" },
      steps: [
        "Open My Profile: tap your name at the top of the side menu, then Profile.",
        "Tap Change Password. The ERP emails you a link.",
        "Open the email and tap the link. It works once, and it expires.",
        "Type your new password twice, then press Save Password.",
      ],
      recap: ["Open My Profile", "Tap Change Password", "Open the link in your email", "Type the new one twice"],
      lines: [
        { text: "The first password you get was made for you. Change it to one that only you know.", do: [{ show: "home" }, { ring: "You're signed in with a password issued*", on: "password", up: 1 }] },
        { text: "Go to My Profile, and tap Change Password.", do: [{ show: "profile", how: "side", on: "My", look: "Change Password" }, { tap: "Change Password", then: "sent", on: "Change" }] },
        { text: "The ERP sends a link to your email. Open it soon. It works only once.", do: [{ rows: [["Check your email", "Look for the password message from the ERP"], ["Open the link", "It works once, and it expires"]], says: ["email", "Open"] }] },
        { text: "The link brings you here. Type your new password, then type it again.", do: [{ show: "reset", on: "here", look: "css:input:nth(0)" }, { show: "typed", on: "again" }] },
        { text: "Save it, and sign in with it next time.", do: [{ tap: "css:button[type=submit]", on: "Save" }] },
        { text: "So: My Profile, Change Password, the link in your email, then your new password.", recap: true, pause: 1 },
      ],
      async record({ open, shot, db, url }) {
        const issued = (on) => db(async (client) => client.query("update public.employees set is_issued_password = $1 where id = $2", [on, (await people(client)).ben]))
        await issued(true)
        const page = await open("ben", "/", "password issued")
        await shot(page, "home")
        await page.goto(`${url}/profile`)
        await button(page, "Change Password").waitFor()
        await page.evaluate(() => localStorage.clear)
        await shot(page, "profile")
        await button(page, "Change Password").click()
        await page.waitForTimeout(500)
        await shot(page, "sent")
        const session = await page.evaluate(() => JSON.parse(localStorage.getItem("t3ckgroup-auth-session")))
        const reset = await open(null, `/reset-password#access_token=${session.access_token}&refresh_token=${session.refresh_token}&expires_in=3600&token_type=bearer&type=recovery`)
        await reset.locator("input[type=password]").first().waitFor()
        await shot(reset, "reset")
        for (const input of await reset.locator("input[type=password]").all()) await input.fill("a new password")
        await shot(reset, "typed")
        await issued(false)
      },
    },
    "help-find-your-way": {
      number: "1.3",
      title: "Where is everything?",
      level: "basic",
      action: { label: "Open your Dashboard", to: "/" },
      steps: [
        "On a phone, tap the button at the top left to open the side menu. On a PC, it is always on the left.",
        "Pages are in groups, like Workspace and Operations. Press a group's name to fold it.",
        "A red number means something is waiting for you there.",
        "Beta means the page works, but it is still being built.",
        "You see only the pages you can open. If a coworker has one that you need, ask your head or IT.",
        "Help is at the bottom of the menu. The ? beside a page's title opens the videos about that page.",
      ],
      lines: [
        { text: "Every page of the ERP is in one menu.", pause: 0.4, do: [{ show: "home" }] },
        { text: "On a phone, tap the button at the top left. On a PC, the menu is always there.", do: [{ tap: "css:header button", then: "menu", how: "side", on: "tap" }] },
        { text: "The pages are in groups. Workspace has your own things: your tasks, your requests, and the Calendar.", do: [{ ring: ["Workspace", "Release Notes"], on: "Workspace" }] },
        { text: "Tap a group's name to fold it, so your list is shorter.", do: [{ tap: "Operations", then: "folded", on: "Tap" }] },
        { text: "A red number means that something is waiting for you there.", do: [{ ring: "Memos", on: "number", up: 1 }] },
        { text: "Beta means that the page works, but it's still being built.", do: [{ ring: "Commission", on: "Beta", up: 1 }] },
        { text: "Stuck? Help is at the bottom, with short videos like this one.", pause: 1, do: [{ ring: "Help", on: "Help", up: 1, pad: 6 }] },
      ],
      async record({ open, shot }) {
        await memo()
        const page = await open("ana", "/", "Memos to sign")
        await shot(page, "home")
        await menu(page).click()
        await page.waitForTimeout(500)
        await shot(page, "menu")
        await page.getByText("Operations", { exact: true }).last().click()
        await shot(page, "folded")
      },
    },
    "help-plus-button": {
      number: "1.4",
      title: "How do I start something new?",
      level: "basic",
      action: { label: "Open your Dashboard", to: "/" },
      steps: [
        "Press the + at the top of any page.",
        "Choose what you want to make, like Log Task or File Time Off / Overtime. The list depends on your job.",
        "Its window opens over the page you are on. Fill it in and save, and you are back where you were.",
      ],
      lines: [
        { text: "Need to log a task, or file a day off? You don't have to look for the page.", do: [{ show: "home" }] },
        { text: "Tap the plus at the top. It's on every page.", do: [{ tap: "css:header button:has(.lucide-plus)", then: "plus", on: "plus" }] },
        { text: "Here is everything you can start: a task, time off, a meeting, or a purchase request.", do: [{ ring: "Log Task", on: "task" }, { ring: "File Time Off / Overtime", on: "time" }, { ring: "New Meeting", on: "meeting" }, { ring: "New Purchase Request", on: "purchase" }] },
        { text: "Tap one, and its window opens right over your page.", do: [{ tap: "Log Task", then: "window", how: "up", on: "Tap" }] },
        { text: "Save it or close it, and you're back where you were.", pause: 1, do: [{ show: "home", on: "back", look: "Dashboard" }] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/", "Needs me today")
        await shot(page, "home")
        await plus(page).click()
        await shot(page, "plus")
        await page.getByText("Log Task", { exact: true }).last().click()
        await page.waitForTimeout(900)
        await shot(page, "window")
      },
    },
    "help-dashboard": {
      number: "1.5",
      title: "What is waiting for me today?",
      level: "basic",
      action: { label: "Open your Dashboard", to: "/" },
      steps: [
        "Open the Dashboard. It is the first page after you sign in.",
        "Needs me today counts everything that waits for you.",
        "Press a box to go straight to that list.",
        "Under it, one bar shows how your own tasks for the month stand.",
      ],
      lines: [
        { text: "Your Dashboard tells you what is waiting for you.", pause: 0.4, do: [{ show: "home" }] },
        { text: "Look at Needs me today. Each box counts one kind of work.", do: [{ ring: ["Needs me today", "Memos to sign"], on: "Needs", pad: 12 }] },
        { text: "Ana has one memo to sign. She taps the box, and that list opens.", do: [{ tap: "Memos to sign", then: "memos", how: "side", on: "taps" }, { ring: "Year-end office schedule", on: "list", up: 2 }] },
        { text: "If nothing waits for you, it says so.", do: [{ show: "clear", on: "nothing", look: "Nothing is waiting on you right now." }] },
        { text: "Below it, the bar shows your own tasks this month, from Incomplete to HR verified.", pause: 1, do: [{ ring: "Tasks by status*", on: "bar", up: 1, pad: 10 }] },
      ],
      async record({ open, shot, db }) {
        await db((client) => client.query("set session_replication_role = replica; delete from public.memo_versions; delete from public.memos; set session_replication_role = default"))
        await memo()
        const page = await open("ana", "/", "Memos to sign")
        await shot(page, "home")
        await page.getByText("Memos to sign").click()
        await page.getByText("Year-end office schedule").nth(1).waitFor()
        await shot(page, "memos")
        await db((client) => client.query("set session_replication_role = replica; delete from public.memo_versions; delete from public.memos; delete from public.notifications; set session_replication_role = default"))
        const clear = await open("ana", "/", "Nothing is waiting on you")
        await shot(clear, "clear")
      },
    },
    "help-notifications": {
      number: "1.6",
      title: "What does the bell do?",
      level: "basic",
      action: { label: "Open your Dashboard", to: "/" },
      steps: [
        "The red number on the bell counts the notices you have not read.",
        "Press the bell, then press a notice to open what it is about.",
        "Press the three dots on a notice to mark it as read or unread.",
        "Press Mark all read to clear the number.",
        "At the bottom, press Load older notifications to see earlier ones.",
      ],
      recap: ["The number: not read yet", "Tap a notice to open it", "Three dots: mark it read"],
      lines: [
        { text: "The bell tells you when something new happens to your work.", pause: 0.5, do: [{ show: "home" }, { ring: "css:header button:has(.lucide-bell)", on: "new", pad: 4 }] },
        { text: "The red number counts the ones you haven't read. Tap the bell to see them.", do: [{ tap: "css:header button:has(.lucide-bell)", then: "list", how: "side", on: "Tap" }] },
        { text: "Tap a notice, and it opens what it's about, like the task that Hugo returned.", do: [{ tap: "Task returned", then: "task", how: "up", on: "Tap" }] },
        { text: "Already know about it? Tap the three dots, and mark it as read.", do: [{ show: "list", how: "down", on: "Already", look: "css:button:has(.lucide-ellipsis)" }, { tap: "css:button:has(.lucide-ellipsis)", then: "dots", on: "three" }, { ring: "Mark as read", on: "mark" }] },
        { text: "Scroll down for older ones. Tap Load older notifications to go further back.", do: [{ show: "bottom", on: "down", look: "Load older notifications" }, { ring: "Load older notifications", on: "Load" }] },
        { text: "So: the number is what you haven't read, a tap opens it, and the dots mark it as read.", recap: true, pause: 1 },
      ],
      async record({ open, shot, db }) {
        const more = Array.from({ length: 50 }, (_, i) => [i % 2 ? "ben" : "cara", "GROUP_TASK_COMMENT", i % 2 ? "Ben Demo sent a message" : "Cara Demo sent a message", i % 2 ? "I will check the van." : "Please confirm the count by noon.", true])
        await notify("ana", [
          ["hugo", "TASK_REJECTED", "Task returned", "Weekly pipeline report", false],
          ["hugo", "TASK_APPROVED", "Task graded", "Follow up with Sample Clinic", false],
          ["ben", "GROUP_TASK_COMMENT", "Ben Demo sent a message", "I can load them tomorrow.", false],
          ["finn", "TASK_HR_VERIFIED", "Task verified", "Client visit in the north", true],
          ...more,
        ])
        await db(async (client) => client.query("update public.notifications set reference_id = (select id::text from public.tasks where project_title = 'Weekly pipeline report') where title = 'Task returned'"))
        const page = await open("ana", "/", "Needs me today")
        await shot(page, "home")
        await page.locator("header button:has(.lucide-bell)").click()
        await page.getByText("Task returned").waitFor()
        await shot(page, "list")
        await scrollTo(page.getByText("Load older notifications"), 0.7)
        await shot(page, "bottom")
        await scrollTo(page.getByText("Task returned"), 0.05)
        await page.locator("button:has(.lucide-ellipsis)").first().click()
        await page.getByText("Mark as read").waitFor()
        await shot(page, "dots")
        const task = await open("ana", "/tasks", "Weekly pipeline report")
        await task.getByText("Weekly pipeline report").click()
        await task.waitForTimeout(900)
        await shot(task, "task")
      },
    },
  },
}
