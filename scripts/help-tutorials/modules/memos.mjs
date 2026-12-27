import { inWindow, scrollTo } from "../screen.mjs"
import { db, people, rpc, seed } from "../seed.mjs"

const post = (subject, body) =>
  rpc("finn", "post_memo", { p_subject: subject, p_body: body, p_audience_all: true, p_departments: [], p_pinned_hours: 24, p_pdf_path: null, p_pdf_name: null, p_pictures: [] })

async function seedMemos() {
  const parking = await post("New parking slots", "The slots beside the gate are for visitors from Monday.\n\nPlease park at the back.")
  for (const who of ["ana", "ben", "cara", "dan", "hugo"]) await rpc(who, "sign_memo", { p_memo_id: parking })
  await post("Year-end office schedule", "The office closes at noon on December 31 and opens again on January 4.\n\nPlease finish your open tasks before you leave.")
}

export default {
  async seed() {
    await seed()
    await seedMemos()
  },
  tutorials: {
    "help-sign-memo": {
      number: "7.1",
      title: "How do I read and sign a memo?",
      level: "basic",
      action: { label: "Open Memos", to: "/memos" },
      steps: [
        "When HR posts a memo for you, a bar stays at the top of the ERP.",
        "Press Read and sign.",
        "Read the memo to the end. If it has a file or pictures, scroll through those too.",
        "Press Sign. The ERP uses the signature from your profile. If you have none yet, it asks you to make one right there.",
        "The bar goes away, and HR sees that you signed.",
      ],
      recap: ["Tap Read and sign", "Read it to the end", "Tap Sign"],
      lines: [
        { text: "HR posted a memo for you. A bar stays at the top until you sign it.", do: [{ show: "home" }, { ring: "Read and sign", on: "bar", up: 1, pad: 6 }] },
        { text: "Tap Read and sign, and read it to the end.", do: [{ tap: "Read and sign", then: "memo", how: "up", on: "Tap" }, { look: "The office closes*", on: "read" }] },
        { text: "Below it, you can see who has signed, and who hasn't yet.", do: [{ show: "list", on: "signed", look: "Signatures" }] },
        { text: "Then tap Sign. The ERP puts your saved signature on it.", do: [{ tap: "Sign", then: "signed", on: "Sign" }] },
        { text: "It says Signed now, and the bar is gone. That's all.", do: [{ ring: "first:Signed Dec*", on: "Signed", up: 1, pad: 6 }, { show: "clear", how: "down", on: "gone" }] },
        { text: "No signature yet? Tap Sign anyway. You make one right there, once.", pause: 1, do: [{ show: "pad", how: "up", on: "Sign", look: "Your Signature" }] },
      ],
      async record({ open, shot }) {
        const page = await open("ana", "/", "Read and sign")
        await shot(page, "home")
        await page.getByText("Read and sign").first().click()
        await page.getByText("The office closes at noon").waitFor()
        await page.waitForTimeout(900)
        await shot(page, "memo")
        await scrollTo(inWindow(page).getByText("Signatures", { exact: true }), 0.25)
        await page.waitForTimeout(400)
        await shot(page, "list")
        await inWindow(page).getByRole("button", { name: /^\W*Sign$/ }).last().click()
        await page.waitForTimeout(1200)
        const again = page.getByRole("button", { name: /^\W*(Sign|Sign memo|Confirm)$/i }).last()
        if (await again.isVisible()) await again.click().catch(() => {})
        await page.waitForTimeout(6500)
        await shot(page, "signed")
        const home = await open("ana", "/", "Needs me today")
        await shot(home, "clear")
        // Someone who has no signature yet
        const { id, path } = await db(async (client) => {
          const id = (await people(client)).leo
          const path = (await client.query("select signature_path from public.employees where id = $1", [id])).rows[0].signature_path
          await client.query("update public.employees set signature_path = null where id = $1", [id])
          return { id, path }
        })
        const leo = await open("leo", "/", "Read and sign")
        await leo.getByText("Read and sign").first().click()
        await scrollTo(inWindow(leo).getByText("Signatures", { exact: true }), 0.25)
        await inWindow(leo).getByRole("button", { name: /^\W*Sign$/ }).last().click()
        await leo.getByText("Your Signature").first().waitFor()
        await leo.waitForTimeout(700)
        await shot(leo, "pad")
        await db((client) => client.query("update public.employees set signature_path = $2 where id = $1", [id, path]))
      },
    },
    "help-find-memo": {
      number: "7.2",
      title: "Where are the old memos?",
      level: "basic",
      action: { label: "Open Memos", to: "/memos" },
      steps: [
        "Open Memos in the side menu. It lists every memo meant for you.",
        "Turn on To sign to see only the ones you haven't signed.",
        "Press a memo to read it again.",
        "Under Signatures, see who signed and who hasn't yet.",
      ],
      lines: [
        { text: "Signed a memo last week, and need to read it again?", pause: 0.5, do: [{ show: "list" }] },
        { text: "Open Memos. Every memo that was meant for you is here.", do: [{ ring: "css:main table", on: "Every", pad: 4 }] },
        { text: "Turn on To sign, to see only the ones that still need you.", do: [{ tap: "css:main [role=switch]", then: "to-sign", on: "Turn" }] },
        { text: "Tap a memo to open it.", do: [{ show: "list", on: "memo" }, { tap: "New parking slots", then: "memo", how: "up", on: "open" }] },
        { text: "Go down to Signatures. You can see who signed, and who hasn't yet.", pause: 1, do: [{ show: "signatures", on: "Signatures" }, { ring: ["Everyone*", "Signed (*"], on: "signed", pad: 8 }] },
      ],
      async record({ open, shot }) {
        // One memo still to sign
        await seed()
        await seedMemos()
        const page = await open("ana", "/memos", "New parking slots")
        await shot(page, "list")
        await page.locator("main [role=switch]").first().click()
        await page.waitForTimeout(700)
        await shot(page, "to-sign")
        const again = await open("ana", "/memos", "New parking slots")
        await again.getByText("New parking slots").last().click()
        await again.getByText("The slots beside the gate").waitFor()
        await again.waitForTimeout(900)
        await shot(again, "memo")
        await scrollTo(inWindow(again).getByText("Signatures", { exact: true }), 0.2)
        await shot(again, "signatures")
      },
    },
  },
}
