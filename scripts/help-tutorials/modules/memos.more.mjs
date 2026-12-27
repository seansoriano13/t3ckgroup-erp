import { inWindow, paper, scrollTo, sign, withNotice } from "../screen.mjs"
import { at, pdf, people, put, remove, rpc, seed } from "../seed.mjs"
import { memo } from "./getting-started.mjs"

const action = { label: "Open Memos", to: "/memos" }
const YEAR_END = "Year-end office schedule"
/** Posted some days ago at 9 in the morning, and signed the same day, so a memo filmed at night doesn't say so. */
const dated = async (days = -2) => {
  const posted = at(days, 9, 5)
  await put("memos set posted_at = $1::timestamptz, pinned_until = now() + interval '20 hours'", [posted])
  await put("memo_versions set created_at = $1::timestamptz", [posted])
  await put("memo_acknowledgements set signed_at = $1::timestamptz + (20 + abs(hashtext(employee_id::text)) % 150) * interval '1 minute' where signed_at is not null", [posted])
}
/** One memo, signed by some, and nothing else. */
const only = async (signed = [], days, subject) => {
  await remove("memos")
  const id = await memo(subject)
  for (const who of signed) await rpc(who, "sign_memo", { p_memo_id: id })
  await dated(days)
  return id
}
/** A phone's photo of a page of the memo, upright or on its side. */
const photo = async (page, n, aside) => {
  const words = Array.from({ length: 11 }, (_, i) => `<rect x="120" y="${330 + i * 62}" width="${i % 4 === 3 ? 300 : 560}" height="18" rx="9" fill="#9aa1ad"/>`).join("")
  const sheet = `<rect width="800" height="1100" fill="#b08968"/><rect x="50" y="50" width="700" height="1000" fill="#fff"/><text x="120" y="170" font-family="sans-serif" font-weight="700" font-size="46" fill="#22252b">Safety at the site</text><text x="120" y="270" font-family="sans-serif" font-size="80" fill="#5c6370">Page ${n}</text>${words}`
  const [width, height] = aside ? [1100, 800] : [800, 1100]
  const blank = await page.context().browser().newPage({ viewport: { width, height } })
  await blank.setContent(`<style>body{margin:0}</style><svg width="${width}" height="${height}">${aside ? `<g transform="translate(0 800) rotate(-90)">${sheet}</g>` : sheet}</svg>`)
  const buffer = await blank.screenshot({ type: "jpeg", quality: 85 })
  await blank.context().close()
  return { name: `Page ${n}.jpg`, mimeType: "image/jpeg", buffer }
}
const openMemo = async (open, who, subject = YEAR_END) => {
  const page = await open(who, "/memos", subject)
  await page.getByText(subject).last().click()
  await page.getByText("Signatures", { exact: true }).waitFor()
  await page.waitForTimeout(1500)
  return page
}
const newMemo = async (open) => {
  const page = await open("finn", "/memos", "New Memo")
  await page.getByText(/^Loading memos/).waitFor({ state: "hidden" })
  await page.waitForTimeout(500)
  await page.getByText("New Memo").click()
  await page.getByText("Memo document").first().waitFor()
  await page.waitForTimeout(700)
  return page
}
const person = { person: "Finn, HR" }

export default {
  seed,
  tutorials: {
    "help-post-memo": {
      number: "7.3",
      title: "For HR: how do I post a memo?",
      level: "everyday",
      cover: 2,
      action,
      steps: [
        "Open Memos and press New Memo.",
        "Type the subject. Under Who is it for, tick Everyone, or tick only the departments.",
        "Pinned for is how many hours the bar with the memo's subject stays at the top of the ERP. After that, a small reminder stays for whoever hasn't signed.",
        "Add the memo itself: a Word (.docx) or PDF file, pictures, or both.",
        "Look at the preview, then press Post Memo. Everyone it's for gets a notice.",
      ],
      lines: [
        { text: "HR can post a memo to the whole company, or only to some departments.", do: [{ ...person, show: "list", on: "HR" }] },
        { text: "In Memos, tap New Memo, and type the subject.", do: [{ tap: "New Memo", then: "form", how: "up", on: "tap" }, { show: "subject", on: "subject" }] },
        { text: "Who is it for? Tick Everyone, or only some departments.", do: [{ look: "Who is it for*", on: "Who" }, { show: "some", on: "some", look: "Who is it for*" }] },
        { text: "Then add the Word or PDF file. You see it just as everyone will.", do: [{ show: "file", on: "add" }] },
        { text: "Pictures work too. Then tap Post Memo.", do: [{ tap: "Post Memo", on: "Post" }] },
        { text: "Everyone it's for gets a notice, and is asked to sign.", pause: 1, do: [{ show: "reader", how: "side", person: "Ben, Operations", on: "it's" }, { ring: "Read and sign", on: "asked", up: 1, pad: 6 }] },
      ],
      async record({ open, shot }) {
        await only()
        const list = await open("finn", "/memos", YEAR_END)
        await shot(list, "list")
        const page = await newMemo(open)
        await shot(page, "form")
        await page.locator("#memo-subject").fill("New delivery hours")
        await shot(page, "subject")
        await inWindow(page).getByText("OPERATIONS", { exact: true }).click()
        await page.waitForTimeout(400)
        await shot(page, "some")
        await page.locator("input[type=file]").first().setInputFiles({ name: "Delivery hours.pdf", mimeType: "application/pdf", buffer: pdf("New delivery hours", "Deliveries start at 7 in the morning", "from January 11.") })
        await page.waitForTimeout(3500)
        await scrollTo(page.getByText("Delivery hours.pdf").last(), 0.2)
        await shot(page, "file")
        await remove("memos")
        await page.getByRole("button", { name: /Post Memo/ }).last().click()
        await page.getByText("Signatures", { exact: true }).waitFor({ timeout: 20_000 })
        await dated(0)
        await shot(await open("ben", "/", "Read and sign"), "reader")
      },
    },
    "help-memo-pictures": {
      number: "7.4",
      title: "For HR: how do I fix a memo's pictures?",
      level: "everyday",
      action,
      steps: [
        "In the memo's form, press Add pictures. You can add up to 20.",
        "Press the crop button beside a picture to cut, turn or flip it. Press Apply when it looks right.",
        "Drag a picture by its handle to change the order. People see them in that order.",
        "Wrong one? Press Replace, or the trash can.",
        "Already posted? Press Edit on the memo, change the pictures, and save it as a Small fix.",
      ],
      lines: [
        { text: "You took photos of a memo. One is on its side, and the order is wrong.", do: [{ ...person, show: "wrong", on: "photos" }, { look: "Page 2.jpg", on: "One" }] },
        { text: "Tap the crop button beside the picture.", do: [{ tap: "css:.crop-one", then: "editor", how: "up", on: "crop", look: "css:.view" }] },
        { text: "Cut off the edges, or turn it.", do: [{ tap: "css:.turn", then: "turned", on: "turn", look: "css:.view" }] },
        { text: "When it looks right, tap Apply.", do: [{ ring: "Apply", on: "Apply", pad: 5 }] },
        { text: "To change the order, drag a picture by its handle.", do: [{ show: "upright", how: "down", on: "order", look: "Page 2.jpg" }, { ring: "css:.handle", on: "handle", pad: 5 }] },
        { text: "People read them from the top to the bottom.", pause: 1, do: [{ show: "ordered", on: "read", look: "Page 2.jpg" }] },
      ],
      async record({ open, shot }) {
        const page = await newMemo(open)
        const input = page.locator("section[aria-label=Pictures] input[type=file]").first()
        await input.setInputFiles([await photo(page, 2), await photo(page, 1, true), await photo(page, 3)])
        await page.waitForTimeout(2000)
        await scrollTo(page.getByText("Page 2.jpg"), 0.3)
        const crop = page.getByRole("button", { name: "Crop or rotate Page 1.jpg" })
        await crop.evaluate((el) => el.classList.add("crop-one"))
        await shot(page, "wrong")
        await crop.click()
        await page.waitForTimeout(1800)
        await page.getByTestId("picture-view").evaluate((el) => el.classList.add("view"))
        const turn = page.getByRole("button", { name: "Rotate right" })
        await turn.evaluate((el) => el.classList.add("turn"))
        await shot(page, "editor")
        await turn.click()
        await page.waitForTimeout(1200)
        await shot(page, "turned")
        await page.getByRole("button", { name: "Apply" }).click()
        await page.getByTestId("picture-view").waitFor({ state: "hidden" })
        await page.waitForTimeout(1500)
        const grip = page.getByRole("button", { name: "Move picture 2, Page 1.jpg" })
        await grip.evaluate((el) => el.classList.add("handle"))
        await shot(page, "upright")
        const { x, y, width, height } = await grip.boundingBox()
        await page.mouse.move(x + width / 2, y + height / 2)
        await page.mouse.down()
        await page.mouse.move(x + width / 2, y - 70, { steps: 12 })
        await page.waitForTimeout(400)
        await page.mouse.up()
        await page.getByRole("button", { name: "Move picture 1, Page 1.jpg" }).waitFor()
        await page.evaluate(() => document.activeElement?.blur())
        await page.waitForTimeout(500)
        await shot(page, "ordered")
      },
    },
    "help-remind-memo": {
      number: "7.5",
      title: "For HR: who hasn't signed yet?",
      level: "everyday",
      action,
      steps: [
        "Open the memo and go down to Signatures. It counts who has signed.",
        "Press Not yet to see only those who haven't.",
        "Press Remind all. Each of them gets a notice, and the page keeps when you last reminded them.",
        "Press Export to download the list for Excel.",
      ],
      lines: [
        { text: "You posted a memo last week. Did everyone sign it?", do: [{ ...person, show: "memo", on: "posted" }] },
        { text: "Open it, and go down to Signatures. It counts them for you.", do: [{ look: "Signatures", on: "down" }, { ring: "2 of 9 signed", on: "counts", up: 1, pad: 8 }] },
        { text: "Tap Not yet to see who's missing.", do: [{ tap: "Not yet (7)", then: "missing", on: "Not", look: "Not yet (7)" }] },
        { text: "Then tap Remind all. Each one gets a notice.", do: [{ tap: "Remind all", then: "reminded", on: "Remind", look: "Remind all" }] },
        { text: "It keeps the time, so you don't remind them twice in one day.", pause: 1, do: [{ ring: "Last reminded*", on: "time", pad: 6 }] },
      ],
      async record({ open, shot }) {
        await only(["ana", "ben"], -6)
        const page = await openMemo(open, "finn")
        await shot(page, "memo")
        await page.getByText("Not yet (7)").click()
        await page.waitForTimeout(500)
        await shot(page, "missing")
        await page.getByText("Remind all").click()
        await page.getByText(/^Last reminded/).waitFor()
        await put("memos set last_reminded_at = $1", [at(0, 9, 10)])
        const later = await openMemo(open, "finn")
        await later.getByText("Not yet (7)").click()
        await later.waitForTimeout(600)
        await shot(later, "reminded")
      },
    },
    "help-print-memo": {
      number: "7.6",
      title: "For HR: how do I print a memo with its signatures?",
      level: "everyday",
      action,
      steps: [
        "Open the memo and press Print.",
        "The first pages are the memo. After them comes the list of who signed, with their signatures, and who hasn't.",
        "To keep a file, choose Save as PDF in the print window.",
        "Nothing opens? Allow popups for the ERP in your browser, then press Print again.",
      ],
      lines: [
        { text: "Do you need the memo on paper, with everyone's signature?", do: [{ ...person, show: "memo", on: "paper" }] },
        { text: "Open it, and tap Print.", do: [{ tap: "Print", on: "Print" }] },
        { text: "First comes the memo. Then a list of who signed, with their signatures.", do: [{ show: "first", how: "up", on: "First" }, { show: "names", how: "up", on: "Then", look: "css:.signed" }, { show: "signatures", how: "side", on: "signatures", look: "css:.signed" }] },
        { text: "The ones who haven't signed are listed under them.", do: [{ show: "names", how: "side", on: "ones", look: "css:.missing" }, { ring: "css:.missing", on: "listed", pad: 2 }] },
        { text: "Want a file instead? Choose Save as PDF in the print window.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await only(["ana", "ben", "hugo"])
        const page = await openMemo(open, "finn")
        await shot(page, "memo")
        const [print] = await Promise.all([page.context().waitForEvent("page"), page.getByRole("button", { name: "Print" }).click()])
        await print.waitForTimeout(4000)
        const html = await print.content()
        await print.close()
        await shot(await paper(page, html, { x: 140, y: 40, width: 480, height: 460 }), "first")
        // `paper` draws only the top of the print, so the first page is moved out of its way
        const list = html.replace("</head>", "<style>body{margin-top:-1100px!important}</style></head>")
        const marks = { signed: [150, 220, 425, 120], missing: [150, 398, 425, 148] }
        await shot(await paper(page, list, { x: 145, y: 40, width: 430, height: 520 }, marks), "names")
        await shot(await paper(page, list, { x: 575, y: 40, width: 280, height: 520 }, { signed: [580, 220, 270, 120] }), "signatures")
      },
    },
    "help-memo-read-end": {
      number: "7.7",
      title: "Why can't I sign the memo yet?",
      level: "tricky",
      action,
      steps: [
        "The button says Read to the end to sign until you've scrolled to the end of the memo.",
        "Scroll through the whole file and its pictures. The button then says Sign.",
        "A big file can take a moment to load. Wait until you see its pages.",
        "If the file can't be shown on your phone, press Download. Read it, and then you can sign.",
      ],
      lines: [
        { text: "You open a memo, but you can't sign it. The button is gray.", do: [{ show: "top" }, { ring: "Read to the end to sign", on: "button", pad: 6 }] },
        { text: "It says what to do. Read to the end first.", do: [] },
        { text: "Scroll down through all of it, the pages and the pictures.", do: [{ show: "middle", on: "Scroll" }, { show: "end", on: "pictures" }] },
        { text: "Now the button says Sign.", do: [{ ring: "Sign", on: "Sign", pad: 6 }] },
        { text: "Does the file not open on your phone? Tap Download, read it there, and then sign.", pause: 1, do: [{ show: "top", on: "open" }, { ring: "css:button:has(.lucide-download)", on: "Download", pad: 5 }] },
      ],
      async record({ open, shot }) {
        await remove("memos")
        const page = await newMemo(open)
        await page.locator("#memo-subject").fill("Safety at the site")
        const lines = Array.from({ length: 18 }, (_, i) => (i % 3 ? "Please read this part with care." : `Part ${i / 3 + 1}: helmets and harnesses`))
        await page.locator("input[type=file]").first().setInputFiles({ name: "Safety at the site.pdf", mimeType: "application/pdf", buffer: pdf("Safety at the site", ...lines) })
        await page.locator("section[aria-label=Pictures] input[type=file]").first().setInputFiles([await photo(page, 1), await photo(page, 2)])
        await inWindow(page).getByRole("checkbox").first().click() // Everyone
        await page.waitForTimeout(3500)
        await page.getByRole("button", { name: /Post Memo/ }).last().click()
        await page.waitForTimeout(5000)
        await dated(-1)
        const ana = await openMemo(open, "ana", "Safety at the site")
        await ana.waitForTimeout(2500)
        await shot(ana, "top")
        // A recording scrolls before its pictures are in, so each keeps its size
        await inWindow(ana).locator("img[alt^=Picture]").evaluateAll((all) => all.forEach((el) => (el.style.cssText = `width:${el.offsetWidth}px;height:${el.offsetHeight}px`)))
        await scrollTo(inWindow(ana).getByRole("img", { name: /^Picture 1/ }), 0.35)
        await ana.waitForTimeout(700)
        await shot(ana, "middle")
        await scrollTo(ana.getByText("Signatures", { exact: true }), 0.8)
        await ana.waitForTimeout(1500)
        await shot(ana, "end")
        await only()
      },
    },
    "help-memo-no-signature": {
      number: "7.8",
      title: "I have no signature yet. How do I sign?",
      level: "tricky",
      action,
      steps: [
        "Read the memo to the end and press Sign. A window opens for your signature.",
        "Draw it with your finger, or upload a photo of it on white paper.",
        "Save it. The memo is signed right after.",
        "You do this once. The ERP uses the same signature for your next memos and your leave forms.",
      ],
      lines: [
        { text: "It's your first memo, and you never saved a signature.", do: [{ show: "memo" }, { person: "Leo, new here", on: "never" }] },
        { text: "Just tap Sign. The ERP asks you for it.", do: [{ tap: "Sign", then: "pad", how: "up", on: "Sign" }] },
        { text: "Draw it with your finger, and save it.", do: [{ show: "drawn", on: "Draw" }, { ring: "css:.save-signature", on: "save", pad: 5 }] },
        { text: "The memo is signed at once. You don't have to tap Sign again.", do: [{ show: "signed", how: "down", on: "signed", look: "first:Signed *" }] },
        { text: "You only do this one time. Change it later in My Profile.", pause: 1, do: [] },
      ],
      async record({ open, shot, db }) {
        await only()
        const { id, path } = await db(async (client) => {
          const id = (await people(client)).leo
          const path = (await client.query("select signature_path from public.employees where id = $1", [id])).rows[0].signature_path
          await client.query("update public.employees set signature_path = null where id = $1", [id])
          return { id, path }
        })
        try {
          const page = await openMemo(open, "leo")
          await scrollTo(page.getByText("Signatures", { exact: true }), 0.4)
          await page.waitForTimeout(900)
          await shot(page, "memo")
          await inWindow(page).getByRole("button", { name: /^\W*Sign$/ }).last().click()
          await page.locator("canvas").first().waitFor()
          await page.waitForTimeout(900)
          await shot(page, "pad")
          await sign(page)
          await page.waitForTimeout(500)
          const save = inWindow(page).getByRole("button", { name: /save|use|apply|confirm/i }).last()
          await save.evaluate((el) => el.classList.add("save-signature"))
          await shot(page, "drawn")
          await save.click()
          await page.getByText(/^Signed Dec|^Signed \w{3} /).first().waitFor()
          await put("memo_acknowledgements set signed_at = $1 where signed_at is not null", [at(0, 9, 20)])
          const done = await openMemo(open, "leo")
          await scrollTo(done.getByText("Signatures", { exact: true }), 0.4)
          await done.waitForTimeout(900)
          await shot(done, "signed")
        } finally {
          await db((client) => client.query("update public.employees set signature_path = $2 where id = $1", [id, path]))
        }
      },
    },
    "help-edit-memo": {
      number: "7.9",
      title: "For HR: small fix or new version?",
      level: "tricky",
      action,
      steps: [
        "Open the memo and press Edit. Change the subject, the file or the pictures.",
        "Small fix: for a typo. Nobody signs again, and the ERP keeps what it was before.",
        "New version: when the meaning changed. Everyone it's for signs again, and the bar comes back.",
        "The earlier signatures stay with the earlier version.",
      ],
      lines: [
        { text: "You found a mistake in a memo that people already signed.", do: [{ ...person, show: "memo", on: "found" }] },
        { text: "Tap Edit, and correct it. Then the ERP asks you to choose.", do: [{ tap: "Edit", then: "form", how: "up", on: "Edit" }, { show: "choose", on: "correct" }] },
        { text: "Only a typo? Pick Small fix. Nobody has to sign again.", do: [{ ring: "Small fix", on: "Small", up: 1, pad: 5 }] },
        { text: "Did the meaning change? Pick New version. Everyone signs again.", do: [{ ring: "New version", on: "New", up: 1, pad: 5 }] },
        { text: "Not sure? If people need to know about the change, use New version.", pause: 1, do: [] },
      ],
      async record({ open, shot }) {
        await only(["ana", "ben"], -1, "Year-end office shedule")
        const page = await openMemo(open, "finn", "Year-end office shedule")
        await shot(page, "memo")
        await page.getByRole("button", { name: "Edit" }).last().click()
        await page.waitForTimeout(1200)
        await shot(page, "form")
        await page.locator("#memo-edit-subject").fill(YEAR_END)
        await page.evaluate(() => document.activeElement?.blur())
        await scrollTo(page.getByText("Small fix", { exact: true }), 0.4)
        await shot(page, "choose")
      },
    },
    "help-memo-audience": {
      number: "7.10",
      title: "For HR: can I change who a memo is for?",
      level: "tricky",
      action,
      steps: [
        "Open the memo and press Who it is for.",
        "Tick or untick departments, then press Save.",
        "People you add get a notice and are asked to sign.",
        "People you take out aren't asked anymore. Those who already signed stay on the list.",
      ],
      lines: [
        { text: "You posted a memo to one department, and another one needs it too.", do: [{ ...person, show: "memo", on: "posted" }] },
        { text: "Open it, and tap Who it is for.", do: [{ tap: "Who it is for", then: "who", how: "up", on: "Who" }] },
        { text: "Tick the other department, and tap Save. They get a notice right away.", do: [{ show: "added", on: "Tick" }, { ring: "Save", on: "Save", pad: 5 }] },
        { text: "Untick one, and its people aren't asked to sign anymore.", do: [{ show: "who", on: "Untick", look: "SALES" }, { ring: "SALES", on: "its", up: 1, pad: 3 }] },
        { text: "But whoever signed already stays signed.", pause: 1, do: [{ show: "after", how: "down", on: "whoever", look: "Signed (1)" }] },
      ],
      async record({ open, shot }) {
        await remove("memos")
        const id = await rpc("finn", "post_memo", { p_subject: YEAR_END, p_body: "The warehouse closes at noon on December 31 and opens again on January 4.", p_audience_all: false, p_departments: ["OPERATIONS"], p_pinned_hours: 24, p_pdf_path: null, p_pdf_name: null, p_pictures: [] })
        await rpc("ben", "sign_memo", { p_memo_id: id })
        await dated(-1)
        const page = await openMemo(open, "finn")
        await shot(page, "memo")
        await page.getByText("Who it is for", { exact: true }).last().click()
        await inWindow(page).getByText("SALES", { exact: true }).waitFor()
        await page.waitForTimeout(700)
        await shot(page, "who")
        await inWindow(page).getByText("SALES", { exact: true }).click()
        await page.waitForTimeout(400)
        await shot(page, "added")
        await inWindow(page).getByRole("button", { name: "Save", exact: true }).click()
        await page.waitForTimeout(3000)
        await page.getByText("Signed (1)").click()
        await page.waitForTimeout(600)
        await shot(page, "after")
        await only()
      },
    },
    "help-old-word-file": {
      number: "7.11",
      title: "For HR: why is my Word file refused?",
      level: "tricky",
      action,
      steps: [
        "The ERP takes .docx and PDF files. A .doc file is Word's old kind, and it's refused.",
        "Open it in Word, press Save As, and choose Word Document (.docx) or PDF.",
        "From Google Docs, choose File, then Download, then Word or PDF.",
        "Then upload the new file. It can be up to 100 MB.",
      ],
      lines: [
        { text: "You upload your memo, and the ERP refuses the file.", do: [{ ...person, show: "form", on: "upload" }, { show: "refused", on: "refuses" }] },
        { text: "Read the message. This is an old Word file, a dot doc.", do: [{ ring: "This is an old Word file*", on: "old", pad: 6 }] },
        { text: "Open it in Word, and use Save As. Choose docx, or PDF, and upload that one.", do: [{ rows: [["1. Open it in Word", "Then File, Save As"], ["2. Choose .docx or PDF", "Both work in the ERP"], ["3. Upload that one", "The new file"]], says: ["Open", "Choose", "upload"], on: "Open" }] },
        { text: "Now it opens, and you see the pages as everyone will.", pause: 1, do: [{ show: "works", on: "Now" }] },
      ],
      async record({ open, shot }) {
        const page = await newMemo(open)
        await page.locator("#memo-subject").fill("New delivery hours")
        await shot(page, "form")
        const file = page.locator("input[type=file]").first()
        await file.setInputFiles({ name: "Delivery hours.doc", mimeType: "application/msword", buffer: Buffer.from("old") })
        await page.getByText(/This is an old Word file/).waitFor()
        await page.waitForTimeout(400)
        await withNotice(page)
        await shot(page, "refused")
        await file.setInputFiles({ name: "Delivery hours.pdf", mimeType: "application/pdf", buffer: pdf("New delivery hours", "Deliveries start at 7 in the morning", "from January 11.") })
        await page.waitForTimeout(3500)
        await scrollTo(page.getByText("Delivery hours.pdf").last(), 0.2)
        await shot(page, "works")
      },
    },
  },
}
