import { inWindow, picture } from "../screen.mjs"
import { db, people, put } from "../seed.mjs"
import first, { again, condition, dated, finished, fresh, makeRelease, mark, openReleases, part, press, see, tick } from "./commission.mjs"

/** The database's functions that read today's date for the scores and the target. */
const TODAY = ["_commission_kpi_today", "_commission_kpi_day", "_commission_kpi_cycles", "_commission_kpi_items", "_commission_sor_release", "_commission_person_sors", "_commission_sor_entry", "commission_person"]
/** Lets these screens believe it is `day` while `work` runs: what they show only starts in April 2027. */
const onDay = async (day, work) => {
  const own = await db(async (c) => (await c.query("select pg_get_functiondef(p.oid) as code from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any ($1)", [TODAY])).rows.map((r) => r.code))
  const set = (codes) => db(async (c) => { for (const code of codes) await c.query(code) })
  const tell = (value) => set(own.map((code) => code.replaceAll("(now() at time zone 'Asia/Manila')::date", `date '${value}'`)))
  await tell(day)
  try {
    return await work(tell)
  } finally {
    await set(own)
  }
}

/** What one half year of Ben's work looked like: the tasks with their grades, and the Group Tasks with their dates. Every number is made up. */
const GRADED = [["Count the harness stock", "2027-04-16", 5], ["Pack the order for Sample Tower", "2027-05-12", 4], ["Label the new shelves", "2027-06-09", 4], ["Check the returned ropes", "2027-07-21", 3], ["Load the August deliveries", "2027-08-18", 5]]
const DATED = [["Mid-year stock count", "2027-06-30", "2027-06-28", 5], ["Move the helmets to the new racks", "2027-07-30", "2027-07-29", 4], ["Prepare the client day", "2027-08-27", "2027-08-26", 4], ["Clean the warehouse", "2027-09-10", "2027-09-13", 4]]
const halfYear = () =>
  db(async (c) => {
    const id = await people(c)
    await c.query("set session_replication_role = replica")
    for (const table of ["committee_task_members", "committee_task_due_moves", "committee_tasks", "tasks"]) await c.query(`delete from public.${table}`)
    for (const [grade, points] of [[5, 100], [4, 85], [3, 65], [2, 45], [1, 25]]) await c.query("insert into public.commission_grade_points (grade, points) values ($1, $2) on conflict (grade) do update set points = excluded.points", [grade, points])
    await c.query("delete from public.commission_kpi_bands")
    for (const row of [[0, 39, null], [40, 69, 50], [70, 100, 100]]) await c.query("insert into public.commission_kpi_bands (from_score, to_score, keep_percent) values ($1, $2, $3)", row)
    await c.query("insert into public.commission_kpi_cycles (cycle_start) values ('2027-04-01') on conflict do nothing")
    for (const [title, day, grade] of GRADED)
      await c.query(
        `insert into public.tasks (logged_by, reported_to, category_id, project_title, task_description, priority, status, start_at, end_at, created_at, grade, evaluated_by, evaluated_at, hr_verified, remarks)
         values ($1, $2, 'S-STOCK', $3, '', 'LOW', 'COMPLETED', $4, $5, $4, $6, $2, $5, true, '')`,
        [id.ben, id.cara, title, `${day}T09:00:00+08:00`, `${day}T15:00:00+08:00`, grade],
      )
    for (const [title, due, done, grade] of DATED) {
      const task = (await c.query("insert into public.committee_tasks (title, description, created_by, due_date, start_date, status, created_at) values ($1, '', $2, $3, $4, 'COMPLETED', $5) returning id", [title, id.cara, `${due}T17:00:00+08:00`, due, "2027-06-01T09:00:00+08:00"])).rows[0].id
      await c.query("insert into public.committee_task_members (committee_task_id, employee_id, task_description, role, status, done_at, grade) values ($1, $2, 'My part', 'HELPER', 'DONE', $3, $4)", [task, id.ben, `${done}T15:00:00+08:00`, grade])
    }
  })

/** Opens the commission of one sale from the Projects tab. */
const openSale = async (page, client) => {
  await page.locator('section[aria-label="Won projects"] tbody tr').filter({ hasText: client }).getByText(client).first().click()
  await inWindow(page).getByText("Release Conditions").first().waitFor()
  await page.waitForTimeout(2000)
}
/** Chooses `option` in the list called `label`. */
const choose = async (page, label, option) => {
  await inWindow(page).getByLabel(label).first().click()
  await page.getByRole("option", { name: option, exact: true }).click()
  await page.waitForTimeout(400)
}
const mine = { label: "Open my commission", to: "/sors/commission/mine" }
const projects = { label: "Open Commission", to: "/sors/commission?tab=projects" }

export default {
  seed: first.seed,
  tutorials: finished({
    "help-kpi-score": {
      number: "16.16",
      title: "What is my KPI Score, and can I question it?",
      level: "everyday",
      action: mine,
      steps: [
        "Open Commission, press My commission, and scroll to KPI Score. It covers one half of the year: April to September, or October to March.",
        "Half of the score comes from the grades on your tasks and Group Tasks. You need at least 5 grades before there is a score.",
        "The other half is how many Group Tasks had your own part marked done by the Due Date. It counts once you have 3 with a Due Date.",
        "The list below shows every task behind the score. A Due Date that was moved too late does not count: the old one does.",
        "When the half year is over, you have 7 days to press Ask about this score. You can send one question.",
        "A Commission Final Approver answers. They may keep your score or change it, and you read the reason.",
        "After those 7 days the score is fixed. Later grades and tasks don't move it.",
        "A head's score is not worked out by the app. A Commission Final Approver types it.",
        "Scores count for commission from the half year that starts on April 1, 2027. Until then they are only shown. The numbers in this video are samples.",
      ],
      lines: [
        { text: "Your KPI Score shows how your half year went, out of one hundred. It's on My commission.", do: [{ person: "Ben, warehouse" }, { show: "score", look: "css:.kpi-at" }, { ring: "css:.stat1-at", on: "hundred", pad: 6 }] },
        { text: "Half of it comes from the grades on your tasks.", do: [{ ring: "css:.stat2-at", on: "grades", pad: 6 }] },
        { text: "The other half is Group Tasks. Was your part marked done by the Due Date?", do: [{ ring: "css:.stat3-at", on: "Group", pad: 6 }] },
        { text: "Below, you see every task behind it, and the one that was late.", do: [{ show: "tasks", on: "Below", look: "css:.late-at" }, { ring: "css:.late-at", on: "late", pad: 4 }] },
        { text: "When the half year ends, you have seven days to ask about it. Say what looks wrong, and send it.", do: [{ show: "over", on: "When", look: "Ask about this score" }, { tap: "Ask about this score", then: "typed", on: "ask", look: "css:.ask-at" }, { ring: "css:.ask-at", on: "wrong", pad: 5 }, { tap: "Send question", then: "sent", on: "send", look: "css:.asked-at" }] },
        { text: "A Final Approver answers you. After those seven days, the score is fixed.", do: [{ ring: "css:.asked-at", on: "answers", pad: 5 }] },
        { text: "It counts for commission from April 2027. Until then, it's only shown.", pause: 1, do: [{ wide: true, on: "counts" }] },
      ],
      async record({ open, shot }) {
        await fresh()
        await halfYear()
        await onDay("2027-09-21", async (tell) => {
          const page = await open("ben", "/sors/commission/mine", "Commission Shares")
          await page.waitForTimeout(1500)
          const kpi = part(page, "KPI Score")
          const names = async () => {
            await mark(kpi, "kpi-at")
            for (const [label, name] of [["Score", "stat1-at"], ["Grades", "stat2-at"], ["Group Tasks on time", "stat3-at"]]) await mark(kpi.getByText(label, { exact: true }).last().locator(".."), name)
          }
          await names()
          await see(page, kpi, 0.08)
          await shot(page, "score")
          const late = kpi.locator("tr").filter({ hasText: "Clean the warehouse" })
          await mark(late, "late-at")
          await see(page, late, 0.25)
          await shot(page, "tasks")
          await tell("2027-10-02")
          await page.goto(`${page.url().split("?")[0]}?cycle=2027-04-01`)
          await page.getByText("Ask about this score").first().waitFor()
          await page.waitForTimeout(1500)
          const ask = kpi.getByRole("button", { name: "Ask about this score" })
          await see(page, ask, 0.45)
          await shot(page, "over")
          await ask.click()
          await page.waitForTimeout(500)
          const box = kpi.locator("textarea")
          await box.fill("I finished the warehouse on September 10. Can you check?")
          await mark(box, "ask-at")
          await page.waitForTimeout(300)
          await shot(page, "typed")
          await press(page, "Send question", 1500)
          for (const [table, column] of [["commission_kpi_records", "question_at"], ["commission_kpi_events", "created_at"]]) await put(`${table} set ${column} = '2027-10-02T10:20:00+08:00' where ${column} > now() - interval '10 minutes'`, [])
          await again(page, "You asked")
          await mark(kpi.locator('section[aria-label="Deciding this score"]'), "asked-at")
          await see(page, kpi.locator(".asked-at"), 0.3)
          await shot(page, "sent")
        })
      },
    },
    "help-negligence-case": {
      number: "16.17",
      title: "What happens in a Negligence Case?",
      level: "tricky",
      action: projects,
      steps: [
        "A Negligence Case is for one sale where someone's carelessness caused a problem. HR can file one, and so can the head of that department on the sale.",
        "Open Commission, press the sale on the Projects tab, scroll to Negligence Cases, and press File a case.",
        "Choose who it is about, the level, and the day it happened. Say what happened and attach at least one file as proof. Then press File case.",
        "The person it is about is told at once and has 5 days to give their side. They can answer once, with files if they help.",
        "After the answer, or after the 5 days, a Commission Final Approver decides the level or dismisses the case. A Critical one needs both Final Approvers.",
        "A decided case takes a part off that person's commission on that sale only. A dismissed case changes nothing.",
        "Co-workers don't see the case. Only the person named, whoever filed it, the head of that department on the sale, HR and those who manage commission do.",
        "Filed by mistake? Whoever filed it can press Withdraw this case until it is decided.",
        "Cases lower commission only from the half year that starts on April 1, 2027.",
      ],
      lines: [
        { text: "Did carelessness cause a problem on a sale? HR, or the head of that department, can file a case.", do: [{ person: "Finn, HR" }, { show: "sale" }, { look: "css:.cases-at", on: "HR" }, { tap: "File a case", then: "form", how: "up", on: "file" }] },
        { text: "Say who it's about, how serious it was, and what happened. Then add proof.", do: [{ show: "typed", on: "who", look: "css:.about-at" }, { ring: "css:.about-at", on: "about", pad: 4 }, { ring: "css:.level-at", on: "serious", pad: 4 }, { ring: "css:.what-at", on: "happened", pad: 4 }, { ring: "css:.proof-at", on: "proof", pad: 4 }] },
        { text: "The person gets a notice, and has five days to tell their side.", do: [{ person: "Ben, warehouse" }, { show: "case", how: "side", on: "person" }, { ring: "css:.until-at", on: "five", pad: 5 }] },
        { text: "You can answer only once, so check it before you send it.", do: [{ show: "answer", on: "answer", look: "css:.side-at" }, { ring: "css:.side-at", on: "check", pad: 5 }, { tap: "Send my answer", then: "sure", how: "up", on: "send" }] },
        { text: "Then a Final Approver reads both sides. They decide how serious it was, or dismiss it.", do: [{ person: "Hugo, Final Approver" }, { show: "both", how: "side", on: "reads", look: "css:.said-at" }, { show: "decide", on: "decide", look: "css:.choice-at" }, { ring: "Dismiss the case", on: "dismiss", pad: 4 }] },
        { text: "A decided case lowers that person's commission on this one sale. A dismissed one changes nothing.", do: [{ rows: [["Decided", "A part comes off that person's commission, on this sale only"], ["Dismissed", "Nothing changes"]], on: "decided", says: ["decided", "dismissed"] }] },
        { text: "Only the people on the case can see it. Co-workers can't.", pause: 1, do: [{ rows: [["Can see it", "The person named, whoever filed it, that department's head, HR and the Final Approvers"], ["Can't see it", "Co-workers"]], on: "Only", says: ["Only", "Co-workers"] }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        await tick(deals.tower)
        const hr = await open("finn", "/sors/commission?tab=projects", "Won projects")
        await hr.waitForTimeout(1200)
        await openSale(hr, "Sample Tower")
        const cases = inWindow(hr).locator('section[aria-label="Negligence Cases"]')
        await mark(cases, "cases-at")
        await see(hr, cases, 0.35)
        await shot(hr, "sale")
        await cases.getByRole("button", { name: "File a case" }).click()
        await hr.waitForTimeout(900)
        await shot(hr, "form")
        await choose(hr, /Department/, "Operations")
        await choose(hr, /Who it is about/, "Ben Demo")
        await choose(hr, /Level/, "Minor")
        await inWindow(hr).locator("input[type=date]").fill("2026-12-21")
        await inWindow(hr).locator("textarea").fill("Coffee was spilled on the delivery papers, so the delivery waited one day.")
        await inWindow(hr).locator("input[type=file]").first().setInputFiles(await picture(hr, "spill", "Delivery papers.jpg"))
        await hr.waitForTimeout(1200)
        await mark(inWindow(hr).getByLabel(/Who it is about/).first(), "about-at")
        await mark(inWindow(hr).getByLabel(/Level/).first(), "level-at")
        await mark(inWindow(hr).locator("textarea"), "what-at")
        await mark(inWindow(hr).getByText("Delivery papers", { exact: false }).last().locator(".."), "proof-at")
        await see(hr, inWindow(hr).getByText("Department").first(), 0.1)
        await shot(hr, "typed")
        await press(hr, "File case", 3000)
        const id = (await db((c) => c.query("select id from commission_negligence_cases order by filed_at desc limit 1"))).rows[0].id
        // Filed on a working morning, whatever the time of the filming
        for (const [column, table] of [["filed_at", "commission_negligence_cases"], ["created_at", "commission_negligence_case_events"], ["created_at", "commission_negligence_case_files"]]) await put(`${table} set ${column} = '2026-12-28T09:40:00+08:00' where ${column} > now() - interval '10 minutes'`, [])
        const ben = await open("ben", `/sors/commission/cases/${id}`, "Your side")
        await ben.waitForTimeout(1500)
        await mark(ben.getByRole("status").filter({ hasText: "Give your side" }), "until-at")
        await shot(ben, "case")
        const side = ben.getByLabel("Your side").last()
        await side.fill("Sorry, my cup fell. I printed new papers the same day and called the client.")
        await mark(side, "side-at")
        await see(ben, side, 0.35)
        await shot(ben, "answer")
        await press(ben, "Send my answer")
        await shot(ben, "sure")
        await press(ben, "Send my answer", 2500)
        for (const [column, table] of [["answered_at", "commission_negligence_case_people"], ["created_at", "commission_negligence_case_events"]]) await put(`${table} set ${column} = '2026-12-28T11:05:00+08:00' where ${column} > now() - interval '10 minutes'`, [])
        const hugo = await open("hugo", `/sors/commission/cases/${id}`, "Dismiss the case")
        await hugo.waitForTimeout(1500)
        await mark(hugo.locator('section[aria-label="The answer"]'), "said-at")
        await see(hugo, hugo.locator('section[aria-label="What was reported"]'), 0.1)
        await shot(hugo, "both")
        await hugo.getByPlaceholder("Say why. The person it is about reads this.").fill("It was an accident, and it was fixed the same day.")
        const dismiss = hugo.getByRole("button", { name: "Dismiss the case" })
        await mark(dismiss, "choice-at")
        await see(hugo, dismiss, 0.6)
        await shot(hugo, "decide")
      },
    },
    "help-warranty-hold": {
      number: "16.18",
      title: "What if the client keeps a part for the warranty?",
      level: "tricky",
      action: { label: "Open Commission", to: "/sors/commission?tab=releases" },
      steps: [
        "This is called a Warranty Hold. The commission does not have to wait for all of the money.",
        "Finance: open Commission, then Releases, and press the SOR. Under Full Collection, pick the day the client paid everything else.",
        "Beside it, under Kept back for the warranty, type the amount the client keeps. Then press Tick.",
        "The SOR joins its release as usual, without that part. The same part of every share waits.",
        "Everyone with a share sees how much of theirs waits, on My commission.",
        "When the client returns the money, Finance presses Record payment, picks the day, checks the amount, and presses Save payment.",
        "It may come back in several payments. Record each one. Each joins the first release it is in time for, by itself.",
        "Will the client never return the rest? Press The rest will not come back, and say why. That part is not paid.",
      ],
      lines: [
        { text: "Some clients keep a part of the payment until the warranty ends. Your commission doesn't wait for all of it.", do: [{ person: "Ella, Finance" }, { show: "window", look: "Full Collection*" }] },
        { text: "Finance picks the day the client paid the rest, and types the amount kept back. Then tap Tick.", do: [{ show: "typed", on: "picks", look: "Full Collection*" }, { ring: "css:.date-at", on: "day", pad: 5 }, { ring: "css:.held-at", on: "amount", pad: 5 }, { tap: "css:.tick-at", then: "held", on: "Tick", look: "css:.hold-at" }] },
        { text: "The sale can still join its release. Only that part of every share waits.", do: [{ ring: "css:.hold-at", on: "waits", pad: 4 }] },
        { text: "On My commission, you see how much of yours is waiting.", do: [{ person: "Ana, sales" }, { show: "share", how: "side", on: "commission", look: "css:.waits-at" }, { ring: "css:.waits-at", on: "much", pad: 5 }] },
        { text: "When the client gives it back, Finance taps Record payment, picks the day, and saves it.", do: [{ person: "Ella, Finance" }, { show: "back", how: "side", on: "When", look: "css:.hold-at" }, { tap: "Record payment", then: "when", on: "Record", look: "css:.hold-at" }, { ring: "css:.day-at", on: "day", pad: 5 }, { tap: "Save payment", then: "returned", on: "saves", look: "css:.hold-at" }] },
        { text: "It may come in parts, too. Each payment joins the next release by itself.", pause: 1, do: [{ ring: "css:.next-at", on: "next", pad: 5 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        await tick(deals.school)
        await tick(deals.tower, { only: ["finance_validation", "project_completion", "hr_clearance"] })
        const value = Number((await db((c) => c.query("select expected_value from sales_opportunities where id = $1", [deals.tower]))).rows[0].expected_value)
        let page = await openReleases(open, "ella", "Not ready yet")
        await page.locator("tr").filter({ hasText: "Sample Tower" }).click()
        await inWindow(page).getByText("HR Clearance").waitFor()
        await page.waitForTimeout(1500)
        const full = condition(page, "Full Collection")
        await shot(page, "window")
        await full.locator("input[type=date]").fill("2026-09-18")
        await full.locator("input[type=number]").fill(String(value / 10))
        await mark(full.locator("input[type=date]"), "date-at")
        await mark(full.locator("input[type=number]"), "held-at")
        await mark(full.getByRole("button", { name: "Tick Full Collection" }), "tick-at")
        // Its hint would stand in front of the date
        await full.locator("input[type=number]").blur()
        await page.mouse.move(4, 4)
        await page.waitForTimeout(900)
        await shot(page, "typed")
        await full.getByRole("button", { name: "Tick Full Collection" }).click()
        await page.waitForTimeout(1500)
        await dated("2026-09-21")
        await again(page, "HR Clearance")
        const hold = condition(page, "Warranty Hold")
        await mark(hold, "hold-at")
        await shot(page, "held")
        await makeRelease("released")
        const ana = await open("ana", "/sors/commission/mine", "Commission Shares")
        await ana.waitForTimeout(1500)
        const waits = part(ana, "Commission Shares").getByText(/waits for the warranty/).first()
        await mark(waits, "waits-at")
        await see(ana, waits, 0.45)
        await shot(ana, "share")
        page = await open("ella", `/sors/commission?tab=projects`, "Won projects")
        await page.waitForTimeout(1200)
        await openSale(page, "Sample Tower")
        const kept = condition(page, "Warranty Hold")
        const ready = async () => {
          await mark(kept, "hold-at")
          await see(page, kept, 0.3)
        }
        await ready()
        await shot(page, "back")
        await kept.getByRole("button", { name: "Record payment" }).click()
        await page.waitForTimeout(500)
        await kept.locator("input[type=date]").fill("2027-03-10")
        await mark(kept.locator("input[type=date]"), "day-at")
        await ready()
        await shot(page, "when")
        await kept.locator("input[type=date]").fill("2026-12-22")
        await kept.getByRole("button", { name: "Save payment", exact: true }).click()
        await page.waitForTimeout(2000)
        await put("commission_release_conditions set collected_on = '2027-03-10', ticked_at = '2027-03-11T10:20:00+08:00' where condition = 'warranty_return'", [])
        await page.reload()
        await inWindow(page).getByText("Returned").first().waitFor()
        await page.waitForTimeout(1800)
        await ready()
        await mark(kept.getByText(/^Release:/).first(), "next-at")
        await shot(page, "returned")
      },
    },
    "help-sales-target": {
      number: "16.19",
      title: "What is the sales target, and what if we miss it?",
      level: "everyday",
      action: projects,
      steps: [
        "Open Commission. The line at the top says how far the company is from its yearly sales target. You see it if you are in Sales.",
        "The year runs from April 1 to March 31. Every project with a PO date in it counts, with its contract value. Retail, lost and deleted ones don't.",
        "Did the company reach the target? Then nothing is taken off.",
        "Did it miss? Then a part comes off every Sales share, once, on the May release. Shares of other departments stay as they are.",
        "A Super Admin types the target and the deduction table on the Formula tab.",
        "People in Sales see the percentage only. People who see every amount also see the pesos.",
        "The first year is April 2027 to March 2028, so the first release it can lower is May 2028. The numbers in this video are samples.",
      ],
      lines: [
        { text: "How close is the company to its sales target? If you're in Sales, it's on top of the Commission page.", do: [{ person: "Ana, sales" }, { show: "line" }, { ring: "css:.target-at", on: "top", pad: 6 }] },
        { text: "Every project with a PO date from April to March counts, with its contract value.", do: [{ ring: "css:.dates-at", on: "date", pad: 4 }] },
        { text: "If we reach it, nothing is taken off. If we miss it, a part comes off every Sales share, once, on the May release. Other departments keep theirs.", do: [{ rows: [["Target reached", "Nothing is taken off"], ["Target missed", "A part comes off every Sales share, on the May release"], ["Other departments", "Their shares stay the same"]], on: "reach", says: ["reach", "miss", "Other"] }] },
        { text: "A Super Admin types the target, on the Formula tab.", do: [{ person: "Ivy, Super Admin" }, { show: "formula", how: "side", on: "types", look: "css:.keep-at" }, { tap: "css:.edit-at", then: "typed", how: "up", on: "target" }] },
        { text: "The first release this can lower is May 2028.", pause: 1, do: [{ show: "formula", look: "css:.keep-at" }, { ring: "css:.year-at", on: "release", pad: 5 }] },
      ],
      async record({ open, shot }) {
        const deals = await fresh()
        for (const [deal, signed] of [["tower", "2027-07-14"], ["school", "2027-08-11"], ["clinic", "2027-10-05"]]) await put("sales_opportunities set contract_date = $2, date_of_award = $2 where id = $1", [deals[deal], signed])
        const sold = Number((await db((c) => c.query("select sum(expected_value) as sold from sales_opportunities where contract_date >= '2027-04-01'"))).rows[0].sold)
        await db((c) => c.query("insert into commission_sales_targets (year_start, target) values ('2027-04-01', $1) on conflict (year_start) do update set target = excluded.target", [Math.round(sold / 0.8)]))
        await onDay("2027-12-06", async () => {
          const page = await open("ana", "/sors/commission?tab=projects", "Won projects")
          await page.waitForTimeout(1500)
          await mark(page.locator('section[aria-label="Sales target"] > div').first(), "target-at")
          await mark(page.locator('section[aria-label="Won projects"] tbody tr').first().locator("td").nth(2), "dates-at")
          await shot(page, "line")
          const boss = await open("ivy", "/sors/commission?tab=formula", "Departments")
          await boss.waitForTimeout(1800)
          const target = boss.locator("section").filter({ has: boss.locator("h3", { hasText: /^Sales target$/ }) }).last()
          await mark(target, "keep-at")
          const pencil = target.getByRole("button", { name: /Type the sales target Apr 2027/ })
          await mark(pencil, "edit-at")
          await mark(target.getByText("For the May 2028 release"), "year-at")
          await see(boss, target, 0.3)
          await shot(boss, "formula")
          await pencil.click()
          await boss.waitForTimeout(900)
          await shot(boss, "typed")
        })
      },
    },
  }),
}
