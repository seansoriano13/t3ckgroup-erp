import { button, inDark, inWindow, menu, withNotice } from "../screen.mjs"
import { at, db, noRequests, people, seed } from "../seed.mjs"
import { times } from "./time-off.mjs"

const settings = { label: "Open Settings", to: "/settings" }

/** One bug report by Ana, with IT's note on it. */
const bugReport = () =>
  db(async (client) => {
    const id = await people(client)
    await client.query("delete from public.bug_reports")
    const report = (
      await client.query("insert into public.bug_reports (reporter_id, description, page_url, created_at) values ($1, 'The Calendar stays empty when I pick December.', '/calendar', now() - interval '3 hours') returning id", [id.ana])
    ).rows[0].id
    await client.query("insert into public.bug_report_notes (report_id, author_id, body, created_at) values ($1, $2, 'Fixed. Can you check it again?', now() - interval '20 minutes')", [report, id.ivy])
  })

export default {
  async seed() {
    await seed()
    await db((client) => client.query("delete from public.bug_reports"))
  },
  tutorials: {
    "help-desktop-notices": {
      number: "1.7",
      title: "How do I get notices when the ERP is closed?",
      level: "everyday",
      action: settings,
      steps: [
        "Press your name at the top of the side menu, then Settings.",
        "Turn on Desktop Notifications.",
        "Your browser asks if the ERP may send notifications. Choose Allow.",
        "It works on this device only. Turn it on again on your other phone or computer.",
        "No such switch? That browser can't show them. Try Chrome or Edge, on a computer or an Android phone.",
      ],
      lines: [
        { text: "The bell only helps when the ERP is open. You can get notices when it's closed, too.", do: [{ show: "home" }, { look: "css:header button:has(.lucide-bell)", on: "bell" }] },
        { text: "Open Settings, and turn on Desktop Notifications.", do: [{ show: "settings", how: "side", on: "Settings", look: "Desktop Notifications" }, { tap: "css:[role=switch]:nth(1)", on: "turn" }] },
        { text: "Your browser asks if you allow it. Choose Allow.", do: [{ rows: [["Show notifications?", "Your browser asks this once"], ["Allow", "Choose this one"]], says: ["asks", "Choose"] }] },
        { text: "Now you hear when someone mentions you, gives you a task, or answers your request.", do: [{ show: "on", on: "Now", look: "Desktop Notifications" }, { ring: "Desktop Notifications", on: "mentions", up: 3, pad: 4 }] },
        { text: "It's for this device only. Do it again on your other one.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        const home = await open("ana", "/", "Needs me today")
        await shot(home, "home")
        const page = await open("ana", "/settings", "Desktop Notifications")
        await shot(page, "settings")
        await page.addInitScript(() => (navigator.serviceWorker.getRegistration = async () => ({ pushManager: { getSubscription: async () => ({ endpoint: "demo" }) } })))
        await page.reload()
        await page.getByText("Desktop Notifications").waitFor()
        await page.waitForTimeout(900)
        await shot(page, "on")
      },
    },
    "help-copy-link": {
      number: "1.8",
      title: "How do I show a coworker what I'm looking at?",
      level: "everyday",
      action: { label: "Open My Tasks", to: "/tasks" },
      steps: [
        "Open the task, request or deal you want to show.",
        "Press Copy link, the chain at the top of its window.",
        "Paste it in a chat or an email.",
        "Your coworker taps it, signs in if needed, and the same window opens.",
        "They can open it only if they have access to it.",
      ],
      lines: [
        { text: "Don't send a screenshot. Send a link to the very same window.", do: [{ show: "list" }] },
        { text: "Open what you want to show, like this task.", do: [{ tap: "Quotation for Sample Harbor", then: "task", how: "up", on: "task" }] },
        { text: "At the top, tap the chain. The link is copied.", do: [{ tap: "css:button:has(.lucide-link-2)", then: "copied", on: "chain" }] },
        { text: "Paste it in a chat. Hugo taps it, and the same task opens on his phone.", do: [{ person: "Hugo, department head", show: "hugo", how: "side", on: "Hugo", look: "Quotation for Sample*" }] },
        { text: "A link doesn't give access. If they can't open that task, the link won't help.", pause: 1, do: [] },
      ],
      async record({ open, shot, db }) {
        const page = await open("ana", "/tasks", "Quotation for Sample Harbor")
        await shot(page, "list")
        await page.getByText("Quotation for Sample Harbor").click()
        await button(page, /Copy link/).waitFor()
        await page.waitForTimeout(700)
        await shot(page, "task")
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => {})
        await button(page, /Copy link/).click()
        await page.getByText("Link copied").waitFor()
        await withNotice(page)
        await shot(page, "copied")
        const address = new URL(page.url())
        const hugo = await open("hugo", address.pathname + address.search)
        await hugo.getByText("Quotation for Sample Harbor").last().waitFor()
        await hugo.waitForTimeout(900)
        await shot(hugo, "hugo")
      },
    },
    "help-save-filters": {
      number: "1.9",
      title: "How do I make a list always open my way?",
      level: "everyday",
      cover: 2,
      action: { label: "Open My Tasks", to: "/tasks" },
      steps: [
        "In My Tasks or Group Tasks, press Filters and set them the way you like.",
        "Press Save filters as default.",
        "The page opens that way every time, on this phone or computer.",
        "Change your mind? Set new ones and press Update default, or press the X to clear it.",
      ],
      lines: [
        { text: "Do you set the same filters every morning? Save them once.", do: [{ show: "list" }] },
        { text: "In My Tasks, tap Filters, and choose what you want to see.", do: [{ tap: "css:main button:has(.lucide-sliders-horizontal)", then: "filters", how: "up", on: "Filters" }, { show: "picked", on: "choose", look: "Incomplete" }] },
        { text: "Then tap Save filters as default.", do: [{ tap: "Save filters as default", then: "saved", on: "Save" }] },
        { text: "Now My Tasks opens like this every time.", do: [{ show: "next", on: "opens" }] },
        { text: "Want it back to normal? Tap the X beside Default saved.", do: [{ show: "saved", on: "back", look: "Default saved" }, { ring: "css:div:has(> .lucide-bookmark-check) > button", on: "X", pad: 6 }] },
        { text: "It's kept on this phone or computer. Save it again on another one.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/tasks", "Quotation for Sample Harbor")
        await shot(page, "list")
        await page.locator("main button:has(.lucide-sliders-horizontal)").first().click()
        await page.getByText("Save filters as default").waitFor()
        await shot(page, "filters")
        await page.getByText("Any status").first().click()
        await page.waitForTimeout(400)
        await page.getByRole("option", { name: "Incomplete" }).or(page.getByText("Incomplete", { exact: true })).last().click()
        await page.waitForTimeout(500)
        await shot(page, "picked")
        await page.getByText("Save filters as default").click()
        await page.getByText("Default saved").waitFor()
        await shot(page, "saved")
        await page.reload()
        await page.getByText("Quotation for Sample Harbor").waitFor()
        await page.waitForTimeout(1200)
        await shot(page, "next")
      },
    },
    "help-report-bug": {
      number: "1.10",
      title: "Something is broken. How do I tell IT?",
      level: "everyday",
      action: { label: "Open My Bug Reports", to: "/bug-reports" },
      steps: [
        "On the page with the problem, press the red bug at the top. On a PC, it's Report a bug at the bottom of the side menu.",
        "Say what went wrong, and what you were doing.",
        "Add a screenshot. On a PC, you can paste it straight into the box.",
        "Press Send. IT also gets the page you were on.",
        "IT may write back. You get a notice, and you can answer in My reports.",
      ],
      recap: ["Tap the red bug", "Say what went wrong", "Add a screenshot", "Send"],
      lines: [
        { text: "Something in the ERP doesn't work? Don't wait. Tell IT from the same page.", do: [{ show: "calendar" }] },
        { text: "Tap the red bug at the top.", do: [{ tap: "css:header button:has(.lucide-bug)", then: "form", how: "up", on: "bug" }] },
        { text: "Say what went wrong, and what you were doing. Then add a screenshot.", do: [{ show: "words", on: "wrong", look: "css:textarea" }, { show: "picture", on: "screenshot", look: "css:[role=dialog] img" }] },
        { text: "Tap Send. IT sees which page you were on, too.", do: [{ tap: "Send", on: "Send" }] },
        { text: "IT can write back. Open My reports to read it and answer.", do: [{ show: "report", how: "side", on: "back", look: "Fixed.*" }, { ring: "Fixed.*", on: "read", up: 1, pad: 6 }] },
        { text: "So: the red bug, what went wrong, a screenshot, and Send.", recap: true, pause: 1 },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/calendar", "Calendar")
        await page.waitForTimeout(1500)
        await shot(page, "calendar")
        await page.locator("header button:has(.lucide-bug)").click()
        await page.locator("textarea").waitFor()
        await page.waitForTimeout(500)
        await shot(page, "form")
        await page.locator("textarea").fill("The Calendar stays empty when I pick December.")
        await shot(page, "words")
        const screen = await page.screenshot({ type: "jpeg", quality: 70 })
        await inWindow(page).locator("input[type=file]").first().setInputFiles({ name: "Screenshot.jpg", mimeType: "image/jpeg", buffer: screen })
        await page.waitForTimeout(1500)
        await shot(page, "picture")
        await bugReport()
        const mine = await open("ana", "/bug-reports", "The Calendar stays empty")
        await mine.getByText("The Calendar stays empty").first().click()
        await mine.getByText("Fixed. Can you check").waitFor()
        await mine.waitForTimeout(600)
        await shot(mine, "report")
      },
    },
    "help-forgot-password": {
      number: "1.11",
      title: "What if I forgot my password?",
      level: "tricky",
      action: { label: "Open your Dashboard", to: "/" },
      steps: [
        "On the sign-in page, type your email, then press Forgot password?",
        "Open the email and tap its link soon. It works once, and it expires.",
        "If the page says the link has expired, ask for a new one and use only the newest email.",
        "Type your new password twice, and save it.",
        "Do you sign in with Google? Then you don't need a password here.",
      ],
      lines: [
        { text: "Forgot your password? You can set a new one yourself.", do: [{ show: "login" }] },
        { text: "Type your email first. Then tap Forgot password.", do: [{ show: "email", on: "email", look: "css:input[type=email]" }, { tap: "Forgot password?", on: "Forgot" }] },
        { text: "The ERP emails you a link. It works only once, and only for a short time.", do: [{ rows: [["Check your email", "Look for the password message"], ["Tap the link soon", "It opens once, then it expires"]], says: ["emails", "works"] }] },
        { text: "Do you see this? The link is too old, or it was already opened. Ask for a new one.", do: [{ show: "expired", on: "see" }] },
        { text: "Use the newest email only. The older links stop working.", do: [] },
        { text: "When this page opens, type your new password twice, and you're back in.", pause: 1, do: [{ show: "reset", how: "side", on: "page", look: "css:input:nth(0)" }] },
      ],
      async record({ open, shot }) {
        const page = await open(null, "/login", "Forgot password?")
        await shot(page, "login")
        await page.locator("input[type=email]").fill("ana@demo.local")
        await shot(page, "email")
        const old = await open(null, "/reset-password#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid", /expired/)
        await shot(old, "expired")
        const session = await (await open("ben", "/", "Needs me today")).evaluate(() => JSON.parse(localStorage.getItem("t3ckgroup-auth-session")))
        const reset = await open(null, `/reset-password#access_token=${session.access_token}&refresh_token=${session.refresh_token}&expires_in=3600&token_type=bearer&type=recovery`)
        await reset.locator("input[type=password]").first().waitFor()
        await shot(reset, "reset")
      },
    },
    "help-no-access": {
      number: "1.12",
      title: "Why can't I see a page that my coworker has?",
      level: "tricky",
      cover: 2,
      action: { label: "Open your Dashboard", to: "/" },
      steps: [
        "Your side menu shows only the pages you have access to, so two people can see different menus.",
        "A link to a page you can't open says You don't have access to this page, and what it needs.",
        "If you need it for your work, ask the person it names: HR or a Super Admin. Tell them which page, and why.",
        "Got access just now? Refresh the page to see it.",
      ],
      lines: [
        { text: "Your coworker has a page in the menu, and you don't. That's normal.", do: [{ show: "menu" }] },
        { text: "The menu shows only what your job needs. Ana is in Sales, so she doesn't see the pages for HR.", do: [{ ring: ["Sales", "Commission"], on: "Sales" }] },
        { text: "If she opens a link to one, the ERP tells her that she has no access.", do: [{ show: "closed", how: "side", on: "link", look: "You don't have access*" }] },
        { text: "It also says who can give it: HR, or a Super Admin.", do: [{ ring: "This page needs*", on: "who", pad: 8 }] },
        { text: "Need it for your work? Ask them, and say which page, and why.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/", "Needs me today")
        await menu(page).click()
        await page.waitForTimeout(600)
        await shot(page, "menu")
        const closed = await open("ana", "/hr/management", "You don't have access")
        await shot(closed, "closed")
      },
    },
    "help-no-server": {
      number: "1.13",
      title: "Why does it say it can't reach the server?",
      level: "tricky",
      cover: 0,
      action: { label: "Open your Dashboard", to: "/" },
      steps: [
        "The page We can't reach the server right now means that the ERP can't read your account, often because of a weak connection.",
        "You are still signed in, so don't press Sign out.",
        "Check your internet. The ERP keeps trying by itself.",
        "Press Try again if you don't want to wait.",
        "If your coworkers see it too, tell IT.",
      ],
      lines: [
        { text: "Do you see this page? It means the ERP can't reach its server.", do: [{ show: "problem" }] },
        { text: "Don't worry. You're still signed in, and your saved work is safe.", do: [{ ring: "You are still signed in*", on: "signed", pad: 8 }] },
        { text: "Check your internet first. The ERP keeps trying by itself.", do: [] },
        { text: "Don't want to wait? Tap Try again.", do: [{ tap: "Try again", then: "home", on: "Try" }] },
        { text: "Don't sign out. You'd have to sign in again, and that needs the server too.", do: [{ show: "problem", on: "out", look: "Sign out" }] },
        { text: "Is it the same for everyone around you? Then tell IT.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/", "Needs me today")
        await shot(page, "home")
        await page.route(/\/rest\/v1\//, (route) => route.abort())
        await page.evaluate(() => Object.keys(localStorage).filter((key) => key !== "t3ckgroup-auth-session").forEach((key) => localStorage.removeItem(key)))
        await page.reload()
        await page.getByText("We can't reach the server").waitFor({ timeout: 60_000 })
        await shot(page, "problem")
      },
    },
    "help-slow-save": {
      number: "1.14",
      title: "A save took too long. Do I send it again?",
      level: "tricky",
      cover: 1,
      action: { label: "Open My Requests", to: "/offsets" },
      steps: [
        "If a save takes too long, the ERP says that your change may still have been saved.",
        "Don't press the button again yet.",
        "Copy anything long that you typed, then refresh the page.",
        "Look in the list. If it's there, you're done. If not, send it again.",
      ],
      recap: ["Don't send it twice", "Refresh the page", "Look for it in the list", "Not there? Send it again"],
      lines: [
        { text: "You tapped the button, and it took a very long time.", do: [{ show: "form" }] },
        { text: "Then you see this. The server was too slow to answer.", do: [{ show: "slow", on: "this", look: "Error: The server took*" }] },
        { text: "But your work may be saved already. If you tap again, you could send it twice.", do: [{ ring: "Error: The server took*", on: "saved", pad: 8 }] },
        { text: "So refresh the page first, and look for it in the list.", do: [{ show: "list", on: "refresh" }, { ring: "Waiting on*", on: "list", pad: 8 }] },
        { text: "It's there? You're done. It's not there? Then send it again.", do: [] },
        { text: "Remember: refresh, look, and only then send it again.", recap: true, pause: 1 },
      ],
      async record({ open, shot }) {
        await noRequests()
        const page = await open("ana", "/offsets", "File Time Off")
        await page.getByRole("button", { name: /File Time Off/ }).first().click()
        await page.getByText("Date worked").waitFor()
        await inWindow(page).getByText("Leave", { exact: true }).last().click()
        await page.getByText("Select category...").click()
        await page.waitForTimeout(300)
        await page.getByRole("option", { name: "Vacation Leave" }).click()
        await page.locator("input[type=date]").fill(at(2).slice(0, 10))
        await page.locator("input[type=time]").nth(0).fill("08:30")
        await page.locator("input[type=time]").nth(1).fill("17:30")
        await page.getByPlaceholder("Reason for taking leave").fill("Family errand")
        await shot(page, "form")
        // The save goes through, and its answer never comes back
        await page.route(/\/rest\/v1\/.*sil/, async (route) => {
          if (route.request().method() !== "POST") return route.continue()
          await route.fetch()
        })
        await button(page, "File leave").click()
        await page.getByText(/took too long/).waitFor({ timeout: 40_000 })
        await withNotice(page)
        await shot(page, "slow")
        const again = await open("ana", "/offsets", /waiting on/i)
        await shot(again, "list")
        await noRequests()
      },
    },
    "help-new-update": {
      number: "1.15",
      title: "It says there's a new update. What do I do?",
      level: "tricky",
      cover: 1,
      action: { label: "Open Release Notes", to: "/release-notes" },
      steps: [
        "New update available means that IT put up a newer ERP while your page was open.",
        "Save what you are typing first, because Reload can empty a form that isn't saved.",
        "Press Reload to get the new version.",
        "Busy right now? Press Later, and reload when you're done.",
      ],
      lines: [
        { text: "Sometimes this message comes up while you work.", do: [{ show: "notice" }] },
        { text: "It means IT made the ERP better, and your page is still the old one.", do: [{ ring: "New update available", on: "better", up: 2, pad: 8 }] },
        { text: "Are you filling in a form? Save it first. Reload can empty it.", do: [{ show: "typing", on: "form", look: "Reason*" }] },
        { text: "Then tap Reload, and you have the new version.", do: [{ tap: "Reload", on: "Reload" }] },
        { text: "Not a good time? Tap Later. Just refresh the page when you're done.", pause: 1, do: [{ tap: "Later", then: "typing2", on: "Later" }] },
      ],
      async record({ open, shot }) {
        const old = async (page) => {
          await page.route(/version\.json/, (route) => route.fulfill({ json: { version: "a-newer-one" } }))
          await page.reload()
          await page.getByText("New update available").waitFor({ timeout: 30_000 })
          await page.waitForTimeout(600)
        }
        const page = await open("ana", "/", "Needs me today")
        await old(page)
        await withNotice(page)
        await shot(page, "notice")
        const other = await open("ana", "/offsets", "File Time Off")
        await other.route(/version\.json/, (route) => route.fulfill({ json: { version: "a-newer-one" } }))
        await other.reload()
        await other.getByRole("button", { name: /File Time Off/ }).first().click()
        await other.getByText("Date worked").waitFor()
        await inWindow(other).getByText("Leave", { exact: true }).last().click()
        await other.locator("input[type=date]").fill(at(2).slice(0, 10))
        await other.waitForTimeout(900) // the form fills in the shift's own hours first
        await times(other, "08:30", "17:30")
        await other.getByPlaceholder("Reason for taking leave").fill("Family errand")
        await shot(other, "typing2")
        await other.getByText("New update available").waitFor({ timeout: 30_000 })
        await other.waitForTimeout(600)
        await withNotice(other)
        await shot(other, "typing")
      },
    },
    "help-dark-mode": {
      number: "1.16",
      title: "How do I switch to dark mode?",
      level: "everyday",
      cover: 2,
      action: settings,
      steps: [
        "Press your name at the top of the side menu, then Settings.",
        "Turn on Theme Mode for dark. Turn it off for light.",
        "It's kept on this phone or computer. Your coworkers' screens don't change.",
      ],
      lines: [
        { text: "Is the screen too bright at night? Make it dark.", do: [{ show: "light" }] },
        { text: "In Settings, tap the switch beside Theme Mode.", do: [{ tap: "css:[role=switch]:nth(0)", then: "dark", on: "switch" }] },
        { text: "The whole ERP turns dark, on every page.", do: [{ show: "tasks", how: "side", on: "every", look: "Quotation for Sample Harbor" }] },
        { text: "Tap it again to go back to light. It only changes your own screen.", pause: 1, do: [{ show: "dark", on: "Tap", look: "Theme Mode" }, { tap: "css:[role=switch]:nth(0)", then: "light", on: "light" }] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/settings", "Theme Mode")
        await shot(page, "light")
        await page.getByRole("switch").first().click()
        await page.waitForTimeout(500)
        await inDark(page)
        await shot(page, "dark")
        await page.goto(new URL("/tasks", page.url()).href)
        await page.getByText("Quotation for Sample Harbor").waitFor()
        await page.waitForTimeout(900)
        await inDark(page)
        await shot(page, "tasks")
      },
    },
  },
}
