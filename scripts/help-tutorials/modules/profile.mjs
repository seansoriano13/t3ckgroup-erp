import { button, picture, saved, scrollTo, sign } from "../screen.mjs"
import { people, seed } from "../seed.mjs"

export default {
  seed,
  tutorials: {
    "help-profile-photo": {
      number: "2.1",
      title: "How do I add my photo and banner?",
      level: "basic",
      action: { label: "Open My Profile", to: "/profile" },
      steps: [
        "Open My Profile: tap your name at the top of the side menu, then Profile. Go down to Profile photo.",
        "Press Upload, pick a picture, move it inside the circle, then press Apply.",
        "For the banner of your Dashboard, press Upload or Random.",
        "Type a short quote if you like, up to 100 characters.",
        "Press Save settings. Nothing changes until you do.",
      ],
      lines: [
        { text: "Your photo helps your coworkers find you. Add it in My Profile.", do: [{ show: "profile" }, { show: "photo", on: "Add", look: "Profile photo" }] },
        { text: "Under Profile photo, tap Upload, and pick a picture.", do: [{ tap: "css:button:has(.lucide-cloud-upload):nth(0)", then: "crop", how: "up", on: "Upload" }] },
        { text: "Drag it until your face is in the circle, then tap Apply.", do: [{ look: "Drag to reposition*", on: "Drag" }, { tap: "Apply", then: "photo-in", on: "Apply", look: "Profile photo" }] },
        { text: "You can also change the banner of your Dashboard, and add a short quote.", do: [{ show: "banner-in", on: "banner", look: "Dashboard banner" }, { show: "quote-in", on: "quote", look: "Motivational quote" }] },
        { text: "Nothing is saved yet. Tap Save settings.", do: [{ tap: "Save settings", on: "Tap" }] },
        { text: "Now it's on your Dashboard, every time you open the ERP.", pause: 1, do: [{ show: "dashboard", how: "side", on: "Dashboard" }] },
      ],
      async record({ open, shot, db }) {
        const page = await open("ana", "/profile", "Change Password")
        await shot(page, "profile")
        await scrollTo(page.getByText("Profile photo", { exact: true }), 0.25)
        await shot(page, "photo")
        await page.locator("input[type=file]").first().setInputFiles(await picture(page, "person"))
        await page.getByText(/^apply$/i).waitFor()
        await shot(page, "crop")
        await page.getByText(/^apply$/i).click()
        await page.waitForTimeout(1200)
        await scrollTo(page.getByText("Profile photo", { exact: true }), 0.25)
        await shot(page, "photo-in")
        await page.locator("input[type=file]").nth(1).setInputFiles(await picture(page, "sea"))
        await page.waitForTimeout(1200)
        if (await page.getByText(/^apply$/i).isVisible()) await page.getByText(/^apply$/i).click()
        await page.waitForTimeout(1200)
        await scrollTo(page.getByText("Dashboard banner", { exact: true }), 0.35)
        await shot(page, "banner-in")
        await page.getByPlaceholder(/short line for your Dashboard/).fill("One step at a time.")
        await scrollTo(page.getByText("Motivational quote", { exact: true }), 0.35)
        await shot(page, "quote-in")
        await button(page, "Save settings").click()
        await page.waitForTimeout(2500)
        // The server takes only an https address, which a picture kept on this computer does not have.
        await db(async (client) => {
          const latest = async (name) => (await client.query("select 'http://127.0.0.1:54321/storage/v1/object/public/attachments/' || name as url from storage.objects where bucket_id = 'attachments' and name like $1 order by created_at desc limit 1", [`%${name}%`])).rows[0].url
          await client.query("begin")
          await client.query("set local session_replication_role = replica")
          await client.query("update public.employees set avatar_path = $1, dashboard_banner_path = $2, dashboard_quote = 'One step at a time.' where id = $3", [await latest("person"), await latest("sea"), (await people(client)).ana])
          await client.query("commit")
        })
        const home = await open("ana", "/", "Needs me today")
        await home.waitForTimeout(1500)
        await shot(home, "dashboard")
      },
    },
    "help-signature": {
      number: "2.2",
      title: "How do I make my e-signature?",
      level: "basic",
      cover: 3,
      action: { label: "Open My Profile", to: "/profile" },
      steps: [
        "Open My Profile: tap your name at the top of the side menu, then Profile. Go to Signature.",
        "Press Add Signature.",
        "Draw it with your finger or your mouse. Press Clear to try again.",
        "Or press Upload a Photo, and use a picture of your signature on white paper.",
        "Press Save Signature. The ERP puts it on the memos and forms that you sign.",
      ],
      recap: ["My Profile, Signature", "Draw it, or upload a photo", "Save Signature"],
      lines: [
        { text: "You need a signature to sign memos and forms. You make it once.", do: [{ show: "profile" }, { look: "Signature", on: "make" }] },
        { text: "In My Profile, find Signature, and tap Add Signature.", do: [{ tap: "Add Signature", then: "pad", how: "up", on: "Add" }] },
        { text: "Draw it with your finger. On a PC, use your mouse.", do: [{ show: "drawn", on: "finger" }] },
        { text: "Not happy with it? Tap Clear, and try again.", do: [{ ring: "Clear", on: "Clear" }] },
        { text: "You can also tap Upload a Photo, and use a picture of your signature on white paper.", do: [{ tap: "Upload a Photo", then: "upload", on: "Upload" }] },
        { text: "Then tap Save Signature. From now on, the ERP adds it when you sign.", do: [{ show: "drawn", on: "Then", look: "Save Signature" }, { tap: "Save Signature", then: "done", on: "Save", look: "Signature" }] },
        { text: "So: My Profile, draw your signature, and save it.", recap: true, pause: 1 },
      ],
      async record({ open, shot, db }) {
        await db(async (client) => client.query("update public.employees set signature_path = null where id = $1", [(await people(client)).leo]))
        const page = await open("leo", "/profile", "Add Signature")
        await shot(page, "profile")
        await button(page, "Add Signature").click()
        await page.locator("canvas").waitFor()
        await page.waitForTimeout(500)
        await shot(page, "pad")
        await page.getByText("Upload a Photo").click()
        await shot(page, "upload")
        await page.getByText("Draw", { exact: true }).click()
        await page.waitForTimeout(500)
        await sign(page)
        await shot(page, "drawn")
        await button(page, "Save Signature").click()
        await saved(page)
        await page.waitForTimeout(1200)
        await shot(page, "done")
      },
    },
  },
}
