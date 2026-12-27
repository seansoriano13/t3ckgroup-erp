import { inWindow, paper, picture, scrollTo } from "../screen.mjs"
import { approveLeave, at, db, noRequests, put, rpc, seed } from "../seed.mjs"
import { memo } from "./getting-started.mjs"
import { times } from "./time-off.mjs"

/** Fills and files one day of leave on the form, so it carries the signature of the one who filed it. */
export async function fileLeave(page, day, reason = "Family errand") {
  await page.getByRole("button", { name: /File Time Off/ }).first().click()
  await page.getByText("Date worked").waitFor()
  await inWindow(page).getByText("Leave", { exact: true }).last().click()
  await page.getByText("Select category...").click()
  await page.waitForTimeout(300)
  await page.getByRole("option", { name: "Vacation Leave" }).click()
  await page.locator("input[type=date]").fill(day)
  await page.waitForTimeout(900) // the form fills in the shift's own hours first
  await times(page, "08:30", "17:30")
  await page.getByPlaceholder("Reason for taking leave").fill(reason)
  await page.getByRole("button", { name: "File leave" }).click()
  await page.getByText(/waiting on/i).first().waitFor()
}
/** HR's Document Center with one person's form on the sheet, and that sheet's HTML. */
export async function printedForm(open, name) {
  const page = await open("finn", "/hr/offsets")
  await page.waitForTimeout(1200)
  await page.getByText("Calendar", { exact: true }).last().click()
  await page.waitForTimeout(400)
  await page.getByText("Document Center", { exact: true }).last().click()
  await page.getByText(name).first().click()
  await page.locator("iframe").first().waitFor({ state: "attached" })
  await page.waitForTimeout(2500)
  return { page, html: await page.locator("iframe").first().getAttribute("srcdoc") }
}
export const SLIP = { x: 98, y: 4, width: 396, height: 524 }

export default {
  seed,
  tutorials: {
    "help-where-signature": {
      number: "2.3",
      title: "Where does my signature show?",
      level: "everyday",
      cover: 2,
      action: { label: "Open My Profile", to: "/profile" },
      steps: [
        "You save your signature once, in My Profile.",
        "On a memo, it shows after you press Sign. HR sees it beside your name in the signing list.",
        "On the leave and overtime forms that HR prints, it stands under Requested by. A head's or HR's stands where they approved.",
        "It also prints on papers you sign in the ERP, like a transmittal.",
        "No signature saved? The form prints your name in its place.",
      ],
      lines: [
        { text: "You save your signature once. So where does the ERP use it?", do: [{ show: "profile", look: "Signature" }] },
        { text: "First, on memos. When you tap Sign, it goes on the memo.", do: [{ show: "memo", how: "up", on: "memos" }, { ring: "css:img[alt='Your signature']", on: "goes", pad: 6 }] },
        { text: "Second, on printed forms, like your leave form. Yours is under Requested by.", do: [{ show: "paper", how: "side", on: "printed" }, { ring: "css:.mine", on: "Yours" }] },
        { text: "Your head's and HR's are beside it, after they approve.", do: [{ ring: "css:.theirs", on: "beside" }] },
        { text: "No signature yet? Then the form prints only your name. Add yours in My Profile.", pause: 1, do: [{ show: "profile", how: "side", on: "Add", look: "Signature" }] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/profile", "Signature")
        await page.waitForTimeout(1200)
        await scrollTo(page.getByText("Signature", { exact: true }).first(), 0.3)
        await shot(page, "profile")
        const id = await memo()
        for (const who of ["ben", "ana"]) await rpc(who, "sign_memo", { p_memo_id: id })
        await put("memos set posted_at = $1", [at(-1, 9)])
        await put("memo_versions set created_at = $1", [at(-1, 9)])
        await put("memo_acknowledgements set signed_at = $1 where signed_at is not null", [at(-1, 14, 20)])
        const memos = await open("ana", "/memos", "Year-end office schedule")
        await memos.getByText("Year-end office schedule").last().click()
        await scrollTo(inWindow(memos).getByAltText("Your signature"), 0.45)
        await memos.waitForTimeout(1200)
        await shot(memos, "memo")
        await noRequests()
        const requests = await open("ana", "/offsets", "File Time Off")
        await fileLeave(requests, new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10))
        await approveLeave(open, "Ana Demo")
        await put("sil_leaves set created_at = $1, employee_signature_timestamp = $1, head_decided_at = $2, hr_processed_at = $3, hr_signature_timestamp = $3", [at(-1, 9, 10), at(-1, 11, 5), at(-1, 14, 30)])
        const { page: hr, html } = await printedForm(open, "Ana Demo")
        await shot(await paper(hr, html, SLIP, { mine: [106, 366, 122, 76], theirs: [234, 366, 252, 84] }), "paper")
        await noRequests()
      },
    },
    "help-locked-details": {
      number: "2.4",
      title: "My name or department is wrong. How do I fix it?",
      level: "tricky",
      action: { label: "Open My Profile", to: "/profile" },
      steps: [
        "Your name, email, department and sub-department come from HR's records, so you can't change them yourself.",
        "Tell HR what is wrong, and what it should be.",
        "HR changes it in HR Management. Refresh the page to see it.",
        "Your photo, banner, quote and signature are yours to change.",
      ],
      lines: [
        { text: "Is your name or your department wrong in the ERP?", do: [{ show: "profile" }, { ring: "Ana Demo", on: "name", pad: 8 }] },
        { text: "You can't change these yourself. They come from HR's records.", do: [{ show: "details", on: "These", look: "Department" }, { ring: ["Department", "Sub-Department"], on: "records", up: 1, pad: 8 }] },
        { text: "Tell HR what's wrong, and what it should be.", do: [] },
        { text: "It matters. Your department decides which head gets your tasks and your requests.", do: [{ rows: [["Your department", "Decides your categories"], ["Your department head", "Gets your tasks and requests"]], says: ["department", "head"] }] },
        { text: "Your photo, your banner, your quote, and your signature are yours to change.", pause: 1, do: [{ show: "photo", on: "photo", look: "Profile photo" }] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/profile", "Organizational details")
        await shot(page, "profile")
        await scrollTo(page.getByText("Organizational details"), 0.25)
        await shot(page, "details")
        await scrollTo(page.getByText("Profile photo", { exact: true }), 0.25)
        await shot(page, "photo")
      },
    },
    "help-banner-link": {
      number: "2.5",
      title: "Why won't it take my banner link?",
      level: "tricky",
      cover: 1,
      action: { label: "Open My Profile", to: "/profile" },
      steps: [
        "The link must be a full web address that starts with https://. Save settings stays off until it is.",
        "Copy the picture's own address: on a PC, right-click the picture and choose Copy image address.",
        "Look at the preview. If the picture shows there, the link works.",
        "Easier: press Upload, and use a picture from your phone or computer.",
      ],
      lines: [
        { text: "You pasted a link for your banner, and the ERP won't save it.", do: [{ show: "banner", look: "Dashboard banner" }, { show: "bad", on: "won't" }] },
        { text: "It needs the full address, from the very start. This one is missing the first part.", do: [{ ring: "Enter a web address*", on: "full", pad: 8 }] },
        { text: "On a PC, right-click the picture, and choose Copy image address. Then paste it again.", do: [{ rows: [["Right-click the picture", "On the page where you found it"], ["Copy image address", "Not the address of the page"], ["Paste it here", "The red line goes away"]], says: ["right-click", "Copy", "paste"] }] },
        { text: "There's an easier way. Tap Upload, and use a picture from your phone.", pause: 0.9, do: [{ show: "banner", on: "easier", look: "Dashboard banner" }, { tap: "css:button:has(.lucide-cloud-upload):nth(1)", on: "Upload" }] },
        { text: "Then tap Save settings.", pause: 1, do: [{ show: "chosen", on: "Then" }, { tap: "Save settings", on: "Save" }] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/profile", "Dashboard banner")
        await scrollTo(page.getByText("Dashboard banner", { exact: true }), 0.3)
        await shot(page, "banner")
        await page.getByPlaceholder(/Unsplash/).fill("sample-pictures.demo/sea.jpg")
        await page.getByText(/Enter a web address/).waitFor()
        await scrollTo(page.getByText("Dashboard banner", { exact: true }), 0.3)
        await shot(page, "bad")
        await page.getByPlaceholder(/Unsplash/).fill("")
        const files = page.locator("input[type=file]")
        await files.nth((await files.count()) - 1).setInputFiles(await picture(page, "sea"))
        await page.waitForTimeout(1200)
        await shot(page, "chosen")
      },
    },
  },
}
