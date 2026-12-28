import { date } from "../business.mjs"
import { inWindow, scrollTo } from "../screen.mjs"
import { at, db, pdf, people, put, rpc, upload } from "../seed.mjs"
import { approved, closed, formAsPicture, head, mark, officeHours, openSection, orders, ready, record, withoutAmounts, yourMove } from "./ipas.mjs"
import { snug } from "./purchase-requests.mjs"

const action = { label: "Open IPAS", to: "/purchasing/ipas" }

const option = (list, label) => db(async (c) => (await c.query("select id from ipas_options where list = $1 and label = $2", [list, label])).rows[0].id)
/** Ella records the harness order's down payment, which pays the request for it. */
const payDown = async ({ a }, { pesos = null } = {}) => {
  const ask = await db(async (c) => (await c.query("select id from ipas_payment_asks where ipas_id = $1 and purpose = 'down_payment'", [a.id])).rows[0].id)
  const proof = await upload("ella", "attachments", "Bank slip.pdf", "application/pdf", pdf("Bank slip", "Sample only"))
  await rpc("ella", "ipas_save_payment", { p_ipas_id: a.id, p_payment_id: null, p_kind: "down_payment", p_paid_on: date(-1), p_amount: 2400, p_forex_rate: null, p_doc_stamp_php: null, p_misc_fee_php: null, p_charge_fee_php: null, p_method_id: await option("payment_method", "Bank TT"), p_check_no: null, p_proof_url: proof.url, p_proof_urls: [proof.url], p_ask_id: ask, p_php_debited: pesos })
  await officeHours()
}
/** Dan asks for a delivery fee on the helmets' order. */
const askFee = async ({ b }) => {
  await rpc("dan", "ipas_ask_for_payment", { p_ipas_id: b.id, p_amount: 1500, p_purpose: "charge", p_priority: "high", p_charge_kind_id: await option("charge_kind", "Delivery Fee"), p_currency: "PHP" })
  await officeHours()
}
/** Ella records that fee as paid, with its receipt. */
const payFee = async ({ b }) => {
  const ask = await db(async (c) => (await c.query("select id from ipas_payment_asks where ipas_id = $1 and closed_at is null", [b.id])).rows[0].id)
  await rpc("ella", "ipas_add_charge", { p_ipas_id: b.id, p_kind_id: await option("charge_kind", "Delivery Fee"), p_charged_on: date(0), p_amount_php: 1500, p_ask_id: ask })
  const { url } = await upload("ella", "attachments", "Delivery receipt.pdf", "application/pdf", pdf("Delivery receipt", "Sample only"))
  await put("ipas_charges set attachment_url = $2 where ipas_id = $1", [b.id, url])
  await officeHours()
}
const queueRow = (page, name) => page.getByTestId("payment-queue-row").filter({ hasText: name }).first()
/** The bar at the bottom of a phone that opens Your move, or Next move when it is someone else's. */
const bar = (page) => mark(page.getByText(/^(Your|Next) move ·/).last().locator("xpath=ancestor-or-self::button[1]"), "bar")
const blur = (page) => page.evaluate(() => document.activeElement?.blur())

export default {
  seed: orders,
  tutorials: withoutAmounts({
    "help-ipas-two-requests": {
      number: "21.15",
      title: "Can I ask for two payments on the same order?",
      level: "tricky",
      action,
      steps: [
        "Yes. Open the IPAS, then 2 · Payments. Every request waits in the same list.",
        "Press Add payment for the supplier, and Add charge for another cost, such as Duties & Taxes. Each one is its own request.",
        "The most urgent request is on top. Its Priority decides.",
        "When one is recorded as paid, only that one leaves the list.",
        "A Full payment must be the only request to the supplier. For the rest of an order, pick Balance.",
      ],
      lines: [
        { text: "Yes. An order can wait for more than one payment at the same time.", do: [{ show: "queue" }] },
        { text: "Here, the supplier's down payment and the taxes are both in the list.", do: [{ ring: "css:.down", on: "down", pad: 2 }, { ring: "css:.duties", on: "taxes", pad: 2 }] },
        { text: "For the supplier, tap Add payment. For other costs, tap Add charge.", do: [{ ring: "css:.payment", on: "Add", pad: 4 }, { ring: "css:.charge", on: "charge", pad: 4 }] },
        { text: "The most urgent one is on top.", do: [{ ring: "css:.urgent", on: "urgent", pad: 6 }] },
        { text: "When Finance pays one, only that one leaves. The other keeps waiting.", pause: 1, do: [{ show: "after", on: "leaves", look: "css:.duties" }, { ring: "css:.duties", on: "waiting", pad: 2 }] },
      ],
      async record({ open, shot }) {
        const made = await orders()
        const name = async (page) => {
          await openSection(page, 2)
          await mark(queueRow(page, "Duties & Taxes"), "duties")
        }
        const page = await record(open, "dan")
        await name(page)
        await mark(queueRow(page, "Down payment"), "down")
        await mark(queueRow(page, "Down payment").getByText("Very High"), "urgent")
        for (const [label, c] of [["Add payment", "payment"], ["Add charge", "charge"]]) await mark(inWindow(page).getByRole("button", { name: label }).first(), c)
        await shot(page, "queue")
        await payDown(made, { pesos: 121500 })
        const after = await record(open, "dan")
        await name(after)
        await shot(after, "after")
      },
    },
    "help-ipas-pesos": {
      number: "21.16",
      title: "I paid in dollars. Which pesos do I type?",
      level: "tricky",
      action,
      steps: [
        "Type the pesos that the bank really took. They are on the bank's debit memo.",
        "You can type them while you record the payment, under Pesos taken from the bank.",
        "Or add them later: open the IPAS, press Your move, then Type pesos in 3 · Costs.",
        "Don't type the rate. The ERP works it out. If it looks far off, a yellow note asks you to check for a missing or extra zero.",
        "Press Save all. An IPAS can't be filed while a payment still has no pesos.",
      ],
      lines: [
        { text: "The supplier is paid in dollars, but the ERP still needs the pesos.", do: [{ show: "costs", look: "css:.paid" }, { ring: "css:.paid", on: "dollars", pad: 2 }] },
        { text: "Tap Your move, then the button to type the pesos.", do: [{ tap: "css:.bar", then: "move", how: "up", on: "Tap", look: "css:.forex" }, { tap: "css:.type", then: "form", how: "up", on: "button", look: "css:.pesos" }] },
        { text: "Copy the pesos your bank really took, from the bank's debit memo.", do: [{ ring: "css:.pesos", on: "pesos", pad: 6 }, { show: "typed", on: "took", look: "css:.pesos" }] },
        { text: "Don't work out a rate. The ERP does that for you.", do: [{ ring: "css:.rate", on: "ERP", pad: 6 }] },
        { text: "Is there a zero too many? A yellow note tells you.", do: [{ show: "wrong", on: "zero", look: "css:.note" }, { ring: "css:.note", on: "yellow", pad: 6 }] },
        { text: "Then tap Save all. Without the pesos, the order can't be filed.", pause: 1, do: [{ show: "typed", on: "Then", look: "css:.save" }, { tap: "css:.save", then: "after", how: "down", on: "Save", look: "css:.paid" }] },
      ],
      async record({ open, shot }) {
        await payDown(await orders())
        const name = async (page) => {
          await openSection(page, 3)
          await mark(inWindow(page).getByTestId("paid-summary-liners").getByRole("listitem").first(), "paid")
        }
        const page = await record(open, "ella")
        await name(page)
        await bar(page)
        await shot(page, "costs")
        await yourMove(page)
        const item = page.getByTestId("ipas-journey-forex").last()
        await mark(item, "forex")
        const press = item.getByRole("button", { name: "Type pesos in 3 · Costs" })
        await mark(press, "type")
        await scrollTo(item, 0.4)
        await shot(page, "move")
        await press.click()
        await page.waitForTimeout(1800)
        const box = page.locator("[id^=pay-][id$=-phpDebited]").first()
        const around = box.locator("xpath=ancestor::div[.//label][1]")
        const name2 = async () => {
          await mark(around, "pesos")
          await scrollTo(box, 0.3)
        }
        await name2()
        await shot(page, "form")
        const save = inWindow(page).getByRole("button", { name: /^Save all/ })
        for (const [typed, key] of [["1215000", "wrong"], ["121500", "typed"]]) {
          await box.fill(typed)
          await blur(page)
          await page.waitForTimeout(1500)
          await name2()
          if (key === "wrong") await mark(page.getByTestId("payment-rate-typo").first(), "note")
          await mark(inWindow(page).getByText("Rate (pesos per USD)").first().locator("xpath=ancestor::div[1]"), "rate")
          await mark(save, "save")
          await shot(page, key)
        }
        // The dots that hide the amount took the typed value's place
        await box.fill("121500")
        await save.click()
        await page.waitForTimeout(6500)
        await officeHours()
        const after = await record(open, "ella")
        await name(after)
        await shot(after, "after")
      },
    },
    "help-ipas-not-twice": {
      number: "21.17",
      title: "How do I avoid paying the same thing twice?",
      level: "tricky",
      action,
      steps: [
        "Before you add a payment, look in 2 · Payments. The request may be there already.",
        "If it is, press Record as paid beside it. Don't add a new one.",
        "If you add it as a new payment, the ERP says Already in the queue. Press Yes, same one if it is the same payment.",
        "Fill the rest and press Save all. The request leaves the list, so nobody pays it again.",
        "If you skip the note, the request stays in the list, and someone may pay it a second time.",
      ],
      lines: [
        { text: "Did you pay for an order? Look in Payments first. It may be asked for already.", do: [{ show: "queue", on: "Look" }, { ring: "css:.down", on: "asked", pad: 2 }] },
        { text: "If it's there, use its own button, Record as paid.", do: [{ ring: "css:.own", on: "button", pad: 4 }] },
        { text: "What if you added a new payment instead? The ERP tells you it's already in the queue.", do: [{ show: "note", on: "new", look: "css:.note" }, { ring: "css:.note", on: "already", pad: 4 }] },
        { text: "If it's the same payment, tap Yes, same one.", do: [{ tap: "css:.same", then: "picked", on: "Yes", look: "css:.note" }] },
        { text: "Fill the rest, and save it.", do: [{ ring: "css:.save", on: "save", pad: 4 }] },
        { text: "Now the request leaves the list, so nobody pays it again.", pause: 1, do: [{ show: "after", how: "down", on: "leaves", look: "css:.list" }] },
      ],
      async record({ open, shot }) {
        const made = await orders()
        const page = await record(open, "ella")
        await openSection(page, 2)
        await mark(queueRow(page, "Down payment"), "down")
        await mark(inWindow(page).getByRole("button", { name: "Record as paid: Down payment" }), "own")
        await shot(page, "queue")
        await inWindow(page).getByRole("button", { name: "Add payment" }).click()
        await page.waitForTimeout(1300)
        await inWindow(page).getByText("Paid already", { exact: true }).first().click()
        await page.waitForTimeout(900)
        const keep = async (name) => {
          const note = page.getByTestId("already-in-queue").first()
          await mark(note, "note")
          await mark(inWindow(page).getByRole("button", { name: /^Save all/ }), "save")
          await scrollTo(note, 0.45)
          await shot(page, name)
        }
        const same = page.getByRole("button", { name: "Yes, same one" })
        await mark(same, "same")
        await keep("note")
        await same.click()
        await page.waitForTimeout(900)
        await page.locator("[id^=pay-new][id$=-method], [id^=pay-new][id$=-methodId]").first().click()
        await page.getByRole("option", { name: "Bank TT", exact: true }).click()
        await page.waitForTimeout(500)
        await keep("picked")
        await payDown(made, { pesos: 121500 })
        const after = await record(open, "ella")
        await openSection(after, 2)
        await mark(inWindow(after).getByRole("list", { name: "For payment" }), "list")
        await shot(after, "after")
      },
    },
    "help-ipas-bill-differs": {
      number: "21.18",
      title: "What if the supplier's bill and the PO don't match?",
      level: "tricky",
      action,
      steps: [
        "Look at the Supplier bill check in the IPAS. It compares the total of the Odoo PO with the P.I/QT Amount, which is the total on the supplier's paper.",
        "If they differ, it says by how much. Compare the PO with the supplier's paper and ask the supplier if you aren't sure.",
        "If the typed amount is wrong, open 1 · Order, press Edit section, correct the P.I/QT Amount and press Save all. Only Purchasing can.",
        "If the PO is wrong, correct it in Odoo, then open the IPAS again.",
        "If the supplier put its freight on the same bill, type the Freight amount in 1 · Order and tick Billed by the supplier.",
        "The check only warns. It doesn't stop the order, but the approver sees it too.",
      ],
      lines: [
        { text: "The ERP compares two totals. The one in Odoo, and the one on the supplier's bill.", do: [{ show: "differs", look: "css:.check" }, { ring: "css:.check", on: "two", pad: 0 }] },
        { text: "When they don't match, it tells you by how much.", do: [{ ring: "css:.verdict", on: "tells", pad: 4 }] },
        { text: "So look at the supplier's paper again. Which one is wrong?", do: [{ look: "css:.check", on: "look" }] },
        { text: "If you typed the bill wrong, correct it in Order, and save.", do: [{ show: "form", how: "up", on: "typed", look: "css:.amount" }, { ring: "css:.amount", on: "correct", pad: 6 }, { tap: "css:.save", then: "matches", how: "down", on: "save", look: "css:.check" }] },
        { text: "If the order itself is wrong, correct it in Odoo, not here.", do: [{ rows: [["The typed bill is wrong", "Correct it in the IPAS"], ["The PO is wrong", "Correct it in Odoo"]], on: "itself" }] },
        { text: "When both totals are the same, it turns green.", pause: 1, do: [{ show: "matches", on: "both", look: "css:.check" }, { ring: "css:.verdict", on: "green", pad: 4 }] },
      ],
      async record({ open, shot }) {
        const { b } = await orders()
        await put("ipas set pi_qt_amount = pi_qt_amount + 1800 where id = $1", [b.id])
        const name = async (page) => {
          const check = page.getByTestId("ipas-bill-check").last()
          await mark(check, "check")
          await mark(page.getByTestId("bill-check-verdict").last(), "verdict")
          await scrollTo(check, 0.2)
        }
        const page = await record(open, "dan", "P90502")
        await closed(page)
        await name(page)
        await shot(page, "differs")
        await openSection(page, 1)
        await inWindow(page).getByRole("button", { name: "Edit section" }).first().click()
        await page.waitForTimeout(1500)
        const box = page.locator("#f-piQtAmount")
        await box.fill("64500")
        await blur(page)
        await page.waitForTimeout(500)
        await mark(box.locator("xpath=ancestor::div[.//label][1]"), "amount")
        const save = inWindow(page).getByRole("button", { name: /^Save all/ })
        await mark(save, "save")
        await scrollTo(box, 0.4)
        await shot(page, "form")
        await box.fill("64500")
        await save.click()
        await page.waitForTimeout(6500)
        await officeHours()
        const after = await record(open, "dan", "P90502")
        await closed(after)
        await name(after)
        await shot(after, "matches")
      },
    },
    "help-ipas-bank-changed": {
      number: "21.19",
      title: "The supplier's bank account changed. What do I do?",
      level: "tricky",
      action,
      steps: [
        "Purchasing types the bank details in 2 · Payments, with Edit section, and presses Save all.",
        "If the Account # differs from the supplier's last IPAS, a red box says Account # changed.",
        "Stop, and don't pay yet. Call the supplier on a number you already know, not on one from the new bill or email.",
        "If it was a mistake, type the right account and save. The red box goes away.",
        "If the supplier says the change is real, the red box stays, so the approver knows about it too.",
        "An approval already given for 2 · Payments is cleared, so it is approved again with the new account.",
      ],
      lines: [
        { text: "You type the supplier's bank details, and save them.", do: [{ show: "form", look: "css:.fields" }, { ring: "css:.fields", on: "bank", pad: 6 }, { tap: "css:.save", then: "flagged", on: "save", look: "css:.bank" }] },
        { text: "A red box says the account changed. It's not the one from the last order.", do: [{ ring: "css:.red", on: "red", pad: 2 }] },
        { text: "Stop here. Someone may be trying to steal the payment.", do: [{ look: "css:.bank", on: "Stop" }] },
        { text: "Call the supplier, on a number you already know. Not the one on the new bill.", do: [{ rows: [["Yes", "A number you used before"], ["No", "The number on the new bill or email"]], on: "Call" }] },
        { text: "Was it a mistake? Type the right account, and the red box goes away.", do: [{ show: "flagged", on: "Was", look: "css:.bank" }, { show: "fixed", on: "right", look: "css:.bank" }, { ring: "css:.bank", on: "goes", pad: 4 }] },
        { text: "Is the change real? The box stays, so the approver sees it too.", pause: 1, do: [{ show: "flagged", on: "real", look: "css:.bank" }, { ring: "css:.red", on: "stays", pad: 2 }] },
      ],
      async record({ open, shot }) {
        const { a, b } = await orders()
        // The helmets' order becomes the same supplier's last one. The accounts are words, never a number.
        await db((c) => c.query("update ipas set odoo_copy = jsonb_set(odoo_copy, '{supplier}', (select odoo_copy->'supplier' from ipas where id = $1)) where id = $2", [a.id, b.id]))
        const bank = (order, account) => rpc("dan", "ipas_set_bank_details", { p_ipas_id: order.id, p_bank_name: "Sample Bank", p_account_name: "North Supply (sample)", p_account_number: account })
        await bank(b, "SAMPLE ACCOUNT ONE")
        const page = await record(open, "dan")
        await openSection(page, 2)
        await inWindow(page).getByRole("button", { name: "Edit section" }).first().click()
        await page.waitForTimeout(1500)
        for (const [box, value] of [["bankName", "Sample Bank"], ["accountName", "North Supply (sample)"], ["accountNumber", "SAMPLE ACCOUNT TWO"]]) await page.locator(`#f-${box}`).fill(value)
        await blur(page)
        await page.waitForTimeout(400)
        await mark(page.locator("#f-bankName").locator("xpath=ancestor::div[contains(@class,'grid')][1]"), "fields")
        const save = inWindow(page).getByRole("button", { name: /^Save all/ })
        await mark(save, "save")
        await scrollTo(page.locator("#f-bankName"), 0.2)
        await shot(page, "form")
        await save.click()
        await page.waitForTimeout(6500)
        const keep = async (name) => {
          await officeHours()
          const after = await record(open, "dan")
          await openSection(after, 2)
          const box = after.getByTestId("ipas-bank-details").last()
          await mark(box, "bank")
          if (await box.getByRole("alert").count()) await mark(box.getByRole("alert"), "red")
          await scrollTo(box, 0.3)
          await shot(after, name)
        }
        await keep("flagged")
        await bank(a, "SAMPLE ACCOUNT ONE")
        await keep("fixed")
      },
    },
    "help-ipas-not-asked": {
      number: "21.20",
      title: "What do I do with the charges under Not asked yet?",
      level: "tricky",
      action,
      steps: [
        "They are reminders. An order from abroad starts with the usual charges, so nobody forgets one.",
        "Open the IPAS, then 2 · Payments, and open Not asked yet.",
        "Must it still be paid? Press Ask for payment. Is it paid already? Press Record as paid.",
        "Doesn't this order have that charge? Press Not needed.",
        "The IPAS can't be sent for signing until each one has an answer.",
        "Purchasing can also drop all the rest at once: Mark Landed Cost final asks about them, and you press Not needed, mark final.",
      ],
      lines: [
        { text: "An order from abroad starts with the usual charges, so nobody forgets one.", do: [{ show: "queue", look: "css:.usual" }, { ring: "css:.usual", on: "usual", pad: 4 }] },
        { text: "Tap Not asked yet. Each one needs an answer.", do: [{ tap: "css:.usual", then: "open", on: "Not", look: "css:.usual" }] },
        { text: "Must it be paid? Ask for payment. Is it paid already? Record it.", do: [{ ring: "css:.ask", on: "Ask", pad: 4 }, { ring: "css:.paid", on: "Record", pad: 4 }] },
        { text: "And if this order doesn't have that charge, tap Not needed.", do: [{ tap: "css:.drop", then: "dropped", on: "tap", look: "css:.usual" }] },
        { text: "Don't leave them there. The signing waits until each one has an answer.", pause: 1, do: [{ show: "move", how: "up", on: "leave", look: "css:.waits" }, { ring: "css:.waits", on: "waits", pad: 2 }] },
      ],
      async record({ open, shot }) {
        await orders()
        const page = await record(open, "dan")
        await openSection(page, 2)
        const usual = () => inWindow(page).getByRole("button", { name: /^Not asked yet/ })
        await mark(usual(), "usual")
        await scrollTo(usual(), 0.5)
        await shot(page, "queue")
        await usual().click()
        await page.waitForTimeout(800)
        for (const [name, c] of [["Ask for payment: Brokerage Fee", "ask"], ["Record as paid: Brokerage Fee", "paid"], ["Not needed: Origin Charges", "drop"]]) await mark(inWindow(page).getByRole("button", { name }), c)
        await scrollTo(usual(), 0.12)
        await shot(page, "open")
        await inWindow(page).getByRole("button", { name: "Not needed: Origin Charges" }).click()
        await page.waitForTimeout(6000)
        await scrollTo(usual(), 0.12)
        await shot(page, "dropped")
        await yourMove(page)
        const item = page.getByTestId("ipas-journey-charges").last()
        await mark(item, "waits")
        await scrollTo(item, 0.4)
        await shot(page, "move")
        await officeHours()
      },
    },
    "help-ipas-draft-again": {
      number: "21.21",
      title: "Why did the Landed Cost go back to Draft?",
      level: "tricky",
      action,
      steps: [
        "Something about the money changed after it was marked final. Open the IPAS, then 3 · Costs, and read the yellow box.",
        "Often it is a new request for payment. Record it as paid, or withdraw it if it isn't needed.",
        "It can also be a payment that has no pesos yet. Type them in 3 · Costs.",
        "When that is settled, the Landed Cost is final again by itself.",
        "If the figure changed after the costs were sent or approved, they must be sent and approved again in 6 · Sign-offs. The approvals of the other sections stay.",
        "History, at the bottom, says what changed and when.",
      ],
      lines: [
        { text: "The Landed Cost was final, and now it says Draft again.", do: [{ show: "draft", look: "css:.mark" }, { ring: "css:.mark", on: "Draft", pad: 4 }] },
        { text: "The yellow box says why.", do: [{ ring: "css:.why", on: "yellow", pad: 4 }] },
        { text: "Here, somebody asked for a delivery fee, and it isn't paid yet.", do: [{ show: "queue", how: "up", on: "somebody", look: "css:.fee" }, { ring: "css:.fee", on: "fee", pad: 2 }] },
        { text: "Once it's paid, the Landed Cost is final again by itself.", do: [{ show: "final", how: "down", on: "Once", look: "css:.mark" }, { ring: "css:.mark", on: "final", pad: 4 }] },
        { text: "But the figure is new, so Purchasing sends it for signing again.", pause: 1, do: [{ show: "send", how: "up", on: "new", look: "css:.row" }, { ring: "css:.row", on: "sends", pad: 2 }] },
      ],
      async record({ open, shot }) {
        const made = await orders()
        await ready(made)
        await approved(made)
        await askFee(made)
        const costs = async (name) => {
          const page = await record(open, "dan", "P90502")
          await openSection(page, 3)
          const title = inWindow(page).getByText("Landed Cost", { exact: true }).last()
          await mark(inWindow(page).getByText(/^(draft|final)$/i).last(), "mark")
          const why = page.getByTestId("landed-cost-why")
          if (await why.count()) await mark(why.last(), "why")
          await scrollTo(title, 0.25)
          await shot(page, name)
          return page
        }
        const page = await costs("draft")
        await openSection(page, 2)
        await mark(queueRow(page, "Delivery Fee"), "fee")
        await shot(page, "queue")
        await payFee(made)
        const after = await costs("final")
        await openSection(after, 6, 0.12)
        await mark(inWindow(after).getByRole("button", { name: "Sign", exact: true }).first().locator("xpath=ancestor::li[1]"), "row")
        await shot(after, "send")
      },
    },
    "help-ipas-cant-approve": {
      number: "21.22",
      title: "I'm an approver. Why can't I sign this one?",
      level: "tricky",
      action,
      steps: [
        "Open the IPAS and press Next move at the bottom of a phone. On a computer it is at the side. Approve says who sent it for signing.",
        "Whoever sent it can't approve it, even if they are on the approvers list. Two people must look at every order.",
        "Ask someone else on the list. Their names are beside Approve.",
        "The end works the same way: whoever gave the Check can't press Approve and file.",
        "Is nobody else on the list? A Super Admin adds someone in Settings, under Approvers.",
      ],
      lines: [
        { text: "You're an approver, but this order has no Sign button for you.", do: [{ show: "mine", look: "css:.row" }, { person: "Dan, buyer and approver", on: "approver" }, { ring: "css:.row", on: "button", pad: 2 }] },
        { text: "Tap Next move at the bottom, and look at Approve.", do: [{ tap: "css:.bar", then: "why", how: "up", on: "Next", look: "css:.approve" }] },
        { text: "You sent this one for signing yourself. So someone else must approve it.", do: [{ ring: "css:.approve", on: "yourself", pad: 2 }] },
        { text: "Here, Cara is on the list too, and has the Sign button.", do: [{ show: "other", on: "Cara", look: "css:.row" }, { person: "Cara, approver", on: "list" }, { ring: "css:.sign", on: "Sign", pad: 4 }] },
        { text: "It's the same at the end. Whoever checks the order can't file it.", pause: 1, do: [{ rows: [["Sent it for signing", "Can't approve it"], ["Checked it", "Can't file it"]], on: "same" }] },
      ],
      async record({ open, shot }) {
        // Dan, who sends the order, is on the approvers list too. The next orders() puts the lists back
        const made = await orders()
        await ready(made)
        const ids = await db((c) => people(c))
        for (const list of ["s1_approved", "s3_approved", "s6_approved"]) await db((c) => c.query("insert into ipas_signer_lists (list_key, employee_id) values ($1, $2) on conflict do nothing", [list, ids.dan]))
        for (const section of [1, 3, 6]) await rpc("dan", "ipas_sign", { p_ipas_id: made.b.id, p_section: section, p_role: "prepared", p_decline_signature: true })
        await officeHours()
        const show = async (who, name) => {
          const page = await record(open, who, "P90502")
          await openSection(page, 6, 0.12)
          await mark(inWindow(page).locator("#ipas-signoff-approve"), "row")
          const sign = inWindow(page).locator("#ipas-signoff-approve").getByRole("button", { name: "Sign", exact: true })
          if (await sign.count()) await mark(sign, "sign")
          await bar(page)
          await shot(page, name)
          return page
        }
        const page = await show("dan", "mine")
        await page.getByText(/^Next move ·/).last().click()
        await page.waitForTimeout(1200)
        const item = page.getByTestId("ipas-journey-approve").last()
        await mark(item, "approve")
        await scrollTo(item, 0.35)
        await shot(page, "why")
        await show("cara", "other")
        await db((c) => c.query("delete from ipas_signer_lists where employee_id = $1 and list_key in ('s1_approved', 's3_approved', 's6_approved')", [ids.dan]))
      },
    },
    "help-ipas-return": {
      number: "21.23",
      title: "What else is cleared when I return a section?",
      level: "tricky",
      action,
      steps: [
        "Only an approver of a section can take it back, and only before the IPAS is filed. Open 6 · Sign-offs.",
        "Return is for a section that is sent, but not approved. It clears the sending, so Purchasing fixes it and sends it again.",
        "Undo approval is for a section that is approved. It clears only the approval, so it waits for an approver again.",
        "If Finance already gave the Check, either one clears it too. The window names who gave it, and you tick a box to say you know.",
        "Write the reason. The people whose sign-offs are cleared are told.",
        "The other sections keep their approvals.",
      ],
      lines: [
        { text: "An approver can still take a section back, until the order is filed.", do: [{ show: "return", look: "css:.back" }] },
        { text: "Is it only sent? Then you can Return it, and Purchasing sends it again.", do: [{ ring: "css:.back", on: "Return", pad: 4 }] },
        { text: "Is it approved already? Then it says Undo approval.", do: [{ show: "undo", on: "approved", look: "css:.back" }, { ring: "css:.back", on: "Undo", pad: 4 }] },
        { text: "But be careful. It also clears the Check that came after.", do: [{ tap: "css:.back", then: "dialog", how: "up", on: "careful", look: "css:.clears" }, { ring: "css:.clears", on: "clears", pad: 2 }] },
        { text: "So tick the box, say why, and tap Undo approval.", do: [{ show: "filled", on: "tick", look: "css:.reason" }, { ring: "css:.reason", on: "why", pad: 6 }, { tap: "css:.press", then: "after", how: "down", on: "Undo", look: "css:.six" }] },
        { text: "Only that section waits again. The others stay approved.", pause: 1, do: [{ ring: "css:.waits", on: "waits", pad: 2 }] },
      ],
      async record({ open, shot }) {
        const made = await orders()
        await ready(made)
        const sign = (who, role) => Promise.all([1, 3, 6].map((section) => rpc(who, "ipas_sign", { p_ipas_id: made.b.id, p_section: section, p_role: role, p_decline_signature: true })))
        await sign("dan", "prepared")
        await officeHours()
        const show = async (name, button) => {
          const page = await record(open, "cara", "P90502")
          await openSection(page, 6, 0.12)
          await mark(head(page, 6), "six")
          await mark(inWindow(page).locator("#ipas-signoff-approve"), "waits")
          const press = inWindow(page).getByRole("button", { name: button }).first()
          await mark(press, "back")
          if (name !== "after") await scrollTo(press, 0.5)
          await shot(page, name)
          return { page, press }
        }
        await show("return", /^Return section 1/)
        await sign("cara", "approved")
        await rpc("ella", "ipas_sign_check", { p_ipas_id: made.b.id, p_decline_signature: true })
        await officeHours()
        const { page, press } = await show("undo", /^Undo approval of section 1/)
        await press.click()
        await page.waitForTimeout(1000)
        const dialog = inWindow(page)
        await mark(dialog.getByRole("alert"), "clears")
        await shot(page, "dialog")
        await dialog.getByRole("checkbox").click()
        await dialog.locator("textarea").fill("The supplier's name is wrong.")
        await blur(page)
        await page.waitForTimeout(400)
        await mark(dialog.locator("textarea"), "reason")
        const go = dialog.getByRole("button", { name: "Undo approval", exact: true })
        await mark(go, "press")
        await shot(page, "filled")
        await go.click()
        await page.waitForTimeout(6500)
        await officeHours()
        await show("after", /^Return section 1/)
      },
    },
    "help-ipas-on-hold": {
      number: "21.24",
      title: "How do I put an order On-Hold?",
      level: "tricky",
      action,
      steps: [
        "Open the IPAS, press More at the top, then Put On-Hold. Purchasing and Finance can.",
        "Write why it stopped, so others know. Then press Put On-Hold.",
        "The Status keeps its step, with On-Hold in front of it. Order Monitoring doesn't count the order as late.",
        "On-Hold locks nothing. People can still open and change the IPAS.",
        "When it moves again, press More, then Clear On-Hold, and Clear On-Hold again.",
        "Filing the IPAS also takes it off hold.",
      ],
      lines: [
        { text: "Did an order stop on purpose? Put it On-Hold, so nobody chases it.", do: [{ show: "record" }] },
        { text: "At the top, tap More, then Put On-Hold.", do: [{ tap: "css:.more", then: "menu", on: "More", look: "css:.item" }, { tap: "css:.item", then: "form", how: "up", on: "Put" }] },
        { text: "Say why it stopped, and tap Put On-Hold.", do: [{ show: "typed", on: "why", look: "css:.note" }, { ring: "css:.note", on: "stopped", pad: 6 }, { tap: "css:.go", then: "held", how: "down", on: "Put", look: "css:.status" }] },
        { text: "Now everyone sees it, and it doesn't count as late.", do: [{ ring: "css:.status", on: "sees", pad: 4 }, { ring: "css:.why", on: "late", pad: 6 }] },
        { text: "Is it moving again? Tap More, then Clear On-Hold.", do: [{ tap: "css:.more", then: "menu2", on: "More", look: "css:.item" }, { tap: "css:.item", then: "clear", how: "up", on: "On-Hold" }] },
        { text: "Tap Clear On-Hold once more, and the order goes on.", pause: 1, do: [{ tap: "css:.go", then: "record", how: "down", on: "On-Hold", look: "css:.status" }, { ring: "css:.status", on: "goes", pad: 4 }] },
      ],
      async record({ open, shot }) {
        const { a } = await orders()
        await rpc("dan", "ipas_set_status", { p_ipas_id: a.id, p_step: "ordered", p_reached_on: date(-2) })
        await officeHours()
        const start = async (name) => {
          const page = await record(open, "dan")
          await mark(inWindow(page).getByRole("button", { name: /Status/ }).filter({ hasText: /Status/ }).first(), "status")
          await mark(inWindow(page).getByRole("button", { name: "More" }).first(), "more")
          const why = page.getByTestId("ipas-record-on-hold-note")
          if (await why.count()) await mark(why.last(), "why")
          await scrollTo(inWindow(page).getByText("Dan Demo").first(), 0.5)
          await shot(page, name)
          return page
        }
        const step = async (page, item, menu, form) => {
          await inWindow(page).getByRole("button", { name: "More" }).first().click()
          await page.waitForTimeout(700)
          const pick = page.getByText(item, { exact: true }).last().locator("xpath=ancestor-or-self::*[self::button or @role='menuitem'][1]")
          await mark(pick, "item")
          await shot(page, menu)
          await pick.click()
          await page.waitForTimeout(1000)
          await snug(page)
          await mark(inWindow(page).getByRole("button", { name: item, exact: true }), "go")
          await shot(page, form)
          return inWindow(page)
        }
        const page = await start("record")
        const form = await step(page, "Put On-Hold", "menu", "form")
        await form.locator("textarea").fill("The client is checking the sizes.")
        await blur(page)
        await page.waitForTimeout(400)
        await snug(page)
        await mark(form.locator("textarea"), "note")
        await shot(page, "typed")
        await form.getByRole("button", { name: "Put On-Hold", exact: true }).click()
        await page.waitForTimeout(6500)
        await officeHours()
        await step(await start("held"), "Clear On-Hold", "menu2", "clear")
      },
    },
    "help-ipas-direct": {
      number: "21.25",
      title: "What if the supplier delivers straight to the client?",
      level: "tricky",
      action,
      steps: [
        "Open the IPAS, then 4 · Delivery, and press Edit section. Purchasing or Logistics can.",
        "Tick Direct delivery to client, and press Save all.",
        "Now the IPAS asks for no Item Location and no Transmittal, because the goods never reach our warehouse.",
        "When the client has the goods, set the Status at the top to Delivered.",
        "Logistics still signs, in 6 · Sign-offs.",
      ],
      lines: [
        { text: "Sometimes the goods go from the supplier straight to the client.", do: [{ show: "delivery", look: "css:.four" }] },
        { text: "Then open Delivery, and tap Edit section.", do: [{ tap: "css:.edit", then: "form", on: "Edit", look: "css:.tick" }] },
        { text: "Tick Direct delivery to client, and tap Save all.", do: [{ tap: "css:.tick", then: "ticked", on: "Tick", look: "css:.tick" }, { tap: "css:.save", then: "saved", on: "Save", look: "css:.four" }] },
        { text: "Now nobody asks you for an Item Location, or a Transmittal.", do: [{ ring: "css:.direct", on: "nobody", pad: 6 }] },
        { text: "When the client has the goods, set the Status to Delivered.", do: [{ show: "top", on: "client", look: "css:.status" }, { tap: "css:.status", then: "list", on: "Status", look: "css:.pick" }, { tap: "css:.pick", then: "delivered", on: "Delivered", look: "css:.status" }] },
        { text: "After that, Logistics signs it, as always.", pause: 1, do: [{ show: "sign", how: "up", on: "Logistics" }, { ring: "css:.logs", on: "always", pad: 2 }] },
      ],
      async record({ open, shot }) {
        const { a } = await orders()
        await rpc("dan", "ipas_set_status", { p_ipas_id: a.id, p_step: "ordered", p_reached_on: date(-2) })
        await officeHours()
        const page = await record(open, "dan")
        await openSection(page, 4)
        await mark(head(page, 4), "four")
        const edit = inWindow(page).getByRole("button", { name: "Edit section" }).first()
        await scrollTo(head(page, 4), 0.2)
        await mark(edit, "edit")
        await shot(page, "delivery")
        await edit.click()
        await page.waitForTimeout(1500)
        const tick = inWindow(page).getByText("Direct delivery to client", { exact: true }).last().locator("xpath=ancestor-or-self::label[1]")
        const keep = async (name) => {
          await mark(tick, "tick")
          await mark(inWindow(page).getByRole("button", { name: /^Save all/ }), "save")
          await scrollTo(tick, 0.3)
          await shot(page, name)
        }
        await keep("form")
        await tick.click()
        await page.waitForTimeout(700)
        await keep("ticked")
        await inWindow(page).getByRole("button", { name: /^Save all/ }).click()
        await page.waitForTimeout(6500)
        await officeHours()
        const after = await record(open, "dan")
        await openSection(after, 4)
        await mark(head(after, 4), "four")
        await mark(after.getByTestId("ipas-direct-delivery-note").last(), "direct")
        await scrollTo(head(after, 4), 0.2)
        await shot(after, "saved")
        const status = async (page_, name) => {
          const pill = inWindow(page_).getByRole("button", { name: /Status/ }).filter({ hasText: /Status/ }).first()
          await mark(pill, "status")
          await scrollTo(inWindow(page_).getByText("Dan Demo").first(), 0.5)
          await shot(page_, name)
          return pill
        }
        await (await status(after, "top")).click()
        await after.waitForTimeout(700)
        const pick = after.getByText("Delivered", { exact: true }).last()
        await pick.evaluate((el) => el.scrollIntoView({ block: "center" }))
        await after.waitForTimeout(400)
        await mark(pick, "pick")
        await shot(after, "list")
        await pick.click()
        await after.waitForTimeout(6500)
        await officeHours()
        await status(await record(open, "dan"), "delivered")
        const ben = await record(open, "ben")
        await openSection(ben, 6, 0.12)
        await mark(inWindow(ben).locator("#ipas-signoff-logistics"), "logs")
        await shot(ben, "sign")
      },
    },
    "help-ipas-po-changed": {
      number: "21.26",
      title: "What if the PO changes in Odoo after I raise the IPAS?",
      level: "tricky",
      action,
      steps: [
        "Don't raise a new IPAS. Open the one you have, and it reads the order from Odoo again.",
        "Open 1 · Order. A blue box says what was added, removed or changed.",
        "Look at the Supplier bill check. If the supplier sent a new bill, correct the P.I/QT Amount too, and attach the new bill in 5 · Documents.",
        "Approvals already given for the order, the payments and the costs are cleared, because the order isn't the same anymore. Send it again in 6 · Sign-offs.",
        "A filed IPAS doesn't change. It only shows a yellow box: Odoo has changed since filing.",
      ],
      lines: [
        { text: "Someone changed the order in Odoo, and you have the IPAS already.", do: [{ show: "record" }] },
        { text: "Don't raise a new one. Just open it, and it reads the order again.", do: [{ show: "order", how: "up", on: "open", look: "css:.blue" }] },
        { text: "Under Order, a blue box says what changed.", do: [{ ring: "css:.blue", on: "blue", pad: 2 }] },
        { text: "Then look at the supplier's bill. Does it still match?", do: [{ show: "bill", how: "down", on: "bill", look: "css:.check" }, { ring: "css:.verdict", on: "match", pad: 4 }] },
        { text: "Was the order approved already? That's cleared, so send it for signing again.", pause: 1, do: [{ show: "send", how: "up", on: "cleared", look: "css:.row" }, { ring: "css:.row", on: "send", pad: 2 }] },
      ],
      async record({ open, shot }) {
        const made = await orders()
        await ready(made)
        await approved(made)
        const before = await record(open, "dan", "P90502")
        await closed(before)
        await scrollTo(inWindow(before).getByText("Dan Demo").first(), 0.5)
        await shot(before, "record")
        // Two helmets more, as Odoo would say it
        const copy = structuredClone(await db(async (c) => (await c.query("select odoo_copy from ipas where id = $1", [made.b.id])).rows[0].odoo_copy))
        copy.lines[0].quantity = 32
        copy.lines[0].price_subtotal = 32 * 2150
        copy.po.amount_untaxed = copy.po.amount_total = 32 * 2150
        await db(async (c) => {
          const email = (await c.query("select email from employees where id = $1", [(await people(c)).dan])).rows[0].email
          await c.query("select ipas_refresh_from_odoo($1, $2, $3)", [email, made.b.id, JSON.stringify(copy)])
          await c.query("select set_config('request.jwt.claims', '', false)")
        })
        await officeHours()
        const page = await record(open, "dan", "P90502")
        await openSection(page, 1)
        const blue = inWindow(page).getByText(/^Odoo PO changed/).first().locator("xpath=..")
        await mark(blue, "blue")
        await scrollTo(blue, 0.25)
        await shot(page, "order")
        const check = page.getByTestId("ipas-bill-check").last()
        await mark(check, "check")
        await mark(page.getByTestId("bill-check-verdict").last(), "verdict")
        await scrollTo(check, 0.2)
        await shot(page, "bill")
        await openSection(page, 6, 0.12)
        await mark(inWindow(page).locator("#ipas-signoff-send"), "row")
        await shot(page, "send")
      },
    },
    "help-ipas-cant-file": {
      number: "21.27",
      title: "Why can't I press Approve and file?",
      level: "tricky",
      action,
      steps: [
        "Press Sign beside Approve and file, and read the red box. It names what the IPAS still waits for.",
        "Still open: a request for payment. Finance records it as paid in 2 · Payments, or withdraws it if nobody needs it anymore.",
        "Still blank: the pesos of a payment in another currency. Type them in 3 · Costs, under Pesos taken from the bank.",
        "Then open the window again, and the button works.",
        "If that changes the Landed Cost, as taking a request back does, the costs are sent and approved again first.",
        "No Sign button at all? Then it isn't your turn yet, or you gave the Check yourself.",
      ],
      lines: [
        { text: "Everyone has signed, but Approve and file stays grey.", do: [{ show: "blocked", look: "css:.press" }, { ring: "css:.press", on: "file", pad: 4 }] },
        { text: "Read the red box at the top. It says what is missing.", do: [{ look: "css:.red", on: "Read" }, { ring: "css:.red", on: "red", pad: 2 }] },
        { text: "Here, a request for payment is still open.", do: [{ show: "queue", how: "down", on: "request", look: "css:.fee" }, { person: "Ella, Finance", on: "payment" }, { ring: "css:.fee", on: "open", pad: 2 }] },
        { text: "Finance records it as paid. Or takes it back, if nobody needs it anymore.", do: [{ ring: "css:.pay", on: "paid", pad: 4 }, { ring: "css:.back", on: "back", pad: 4 }] },
        { text: "The red box can also ask for the pesos of a payment. Type them under Costs.", do: [{ rows: [["Still open", "Pay the request, or take it back"], ["Still blank", "Type the pesos the bank took"]], on: "also" }] },
        { text: "When nothing is left, the button works.", pause: 1, do: [{ show: "free", how: "up", on: "nothing", look: "css:.press" }, { person: "Cara, filing approver", on: "left" }, { ring: "css:.press", on: "button", pad: 4 }] },
      ],
      async record({ open, shot }) {
        const made = await orders()
        await ready(made)
        await askFee(made)
        await approved(made)
        await rpc("ella", "ipas_sign_check", { p_ipas_id: made.b.id, p_decline_signature: true })
        await officeHours()
        const window = async (name) => {
          const page = await record(open, "cara", "P90502")
          await openSection(page, 6, 0.12)
          await inWindow(page).locator("#ipas-signoff-file").getByRole("button", { name: "Sign", exact: true }).click()
          await formAsPicture(page)
          await mark(inWindow(page).getByRole("button", { name: "Approve and file", exact: true }), "press")
          const red = page.getByTestId("ipas-filing-open-asks")
          if (await red.count()) await mark(red.last(), "red")
          await shot(page, name)
        }
        await window("blocked")
        const ella = await record(open, "ella", "P90502")
        await openSection(ella, 2)
        await mark(queueRow(ella, "Delivery Fee"), "fee")
        await mark(inWindow(ella).getByRole("button", { name: "Record as paid: Delivery Fee" }), "pay")
        await mark(inWindow(ella).getByRole("button", { name: "Withdraw Delivery Fee" }), "back")
        await shot(ella, "queue")
        await payFee(made)
        await window("free")
      },
    },
    "help-ipas-reopen": {
      number: "21.28",
      title: "A filed IPAS is wrong. Who can reopen it?",
      level: "tricky",
      action,
      steps: [
        "Only a Super Admin can. Tell them the IPAS number and what is wrong.",
        "The Super Admin opens the IPAS, presses Reopen in the green box, writes the reason and presses Reopen again.",
        "The IPAS is open again, and you can correct it.",
        "The Check and the filing are cleared, so both are given again. The other approvals stay.",
        "If you change something that was approved, such as the costs, that part is sent and approved again too.",
        "The reason stays in History.",
      ],
      lines: [
        { text: "A filed IPAS is locked. Nobody can change it.", do: [{ show: "filed", look: "css:.green" }, { ring: "css:.green", on: "locked", pad: 2 }] },
        { text: "Is something wrong? Tell a Super Admin. Only they can open it again.", do: [{ show: "admin", on: "Super", look: "css:.green" }, { person: "Ivy, Super Admin", on: "Admin" }, { ring: "css:.reopen", on: "open", pad: 4 }] },
        { text: "They tap Reopen, write the reason, and tap Reopen again.", do: [{ tap: "css:.reopen", then: "dialog", how: "up", on: "Reopen", look: "css:.reason" }, { show: "filled", on: "write", look: "css:.reason" }, { tap: "css:.press", then: "open", how: "down", on: "again" }] },
        { text: "Now Purchasing can correct it.", do: [{ show: "dan", on: "Purchasing" }, { person: "Dan, Purchasing", on: "Purchasing" }] },
        { text: "Then Finance checks it again, and it's filed again.", pause: 1, do: [{ show: "signs", how: "up", on: "Then" }, { ring: "css:.check", on: "checks", pad: 2 }, { ring: "css:.file", on: "filed", pad: 2 }] },
      ],
      async record({ open, shot }) {
        const made = await orders()
        await ready(made)
        await approved(made)
        await rpc("ella", "ipas_sign_check", { p_ipas_id: made.b.id, p_decline_signature: true })
        await rpc("cara", "ipas_sign", { p_ipas_id: made.b.id, p_section: 7, p_role: "approved", p_decline_signature: true })
        await officeHours()
        const show = async (who, name) => {
          const page = await record(open, who, "P90502")
          const green = page.getByTestId("ipas-filed-notice")
          if (await green.count()) {
            await mark(green.last(), "green")
            const press = green.last().getByRole("button", { name: "Reopen" })
            if (await press.count()) await mark(press, "reopen")
            await scrollTo(green.last(), 0.4)
          } else await scrollTo(inWindow(page).getByText("Dan Demo").first(), 0.5)
          await shot(page, name)
          return page
        }
        await show("dan", "filed")
        const page = await show("ivy", "admin")
        await page.getByTestId("ipas-filed-notice").last().getByRole("button", { name: "Reopen" }).click()
        await page.waitForTimeout(1000)
        await snug(page)
        await mark(inWindow(page).locator("textarea"), "reason")
        await shot(page, "dialog")
        const dialog = inWindow(page)
        await dialog.locator("textarea").fill("The supplier sent a corrected bill.")
        await blur(page)
        await page.waitForTimeout(400)
        await mark(dialog.locator("textarea"), "reason")
        const press = dialog.getByRole("button", { name: "Reopen", exact: true })
        await mark(press, "press")
        await shot(page, "filled")
        await press.click()
        await page.waitForTimeout(6500)
        await officeHours()
        await show("ivy", "open")
        const dan = await show("dan", "dan")
        await openSection(dan, 6, 0.12)
        await mark(head(dan, 6), "six")
        for (const key of ["check", "file"]) await mark(inWindow(dan).locator(`#ipas-signoff-${key}`), key)
        await shot(dan, "signs")
      },
    },
  }),
}
