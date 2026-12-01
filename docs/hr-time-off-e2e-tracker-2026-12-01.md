# HR and Time Off E2E tracker (2026-12-01)

A second pass over the **Time Off & Overtime** module, this time on the hosted staging site (commit `6ed8b7af`), driven with `playwright-cli` and API calls made with each person's own token.
The first pass (`hr-time-off-e2e-tracker-2026-11-13.md`, spec #1000) looked at screens only and changed no data. This pass files, approves, withdraws and undoes real requests.
Nothing was fixed. This file lists what was found and the fix for each item. The fixes are filed as spec **#1317** and its sub-issues (see the Ticket column).

**Five findings are tracked privately until they are fixed** (IDs H1 to H5, draft advisory GHSA-f7r5-9mh6-g256). Their details will be added to this file once the fix is on production. Prod has the same rules, read with `pnpm db:query prod`.

**How it was checked**

- 5 mock logins on staging, each in its own browser session or with its own token: Dani (Sales Executive, no rights), Grace (head), Ysabelle (HR Assistant, can manage leaves), Jade (no flows), 101 (Super Admin, cleanup only).
- Happy path in the browser: Dani files overtime, Grace approves as head in the Approval Center, Ysabelle approves it as Offset hours, the balance goes from 0 to 21 hrs. Dani then files an Offset, withdraws it, and Grace's queue is checked.
- Form limits: empty submit, end time before start time, a date range longer than the balance, a time window that overlaps one already filed.
- API as each person: filing for someone else, filing an already-approved request, changing statuses and balances, running the HR decision as a head and as the requester, bad hours and dates.
- Role gates: Jade opening the four HR and approval pages. Phone width (390) for My Requests and the File form.
- Scripts, screenshots and raw results: `scratch/hr-e2e-2026-12-01/` (not committed).
- Cleanup: every test request (15 rows, all titled "E2E TEST HR 2026-12-01 ... safe to delete") is now Cancelled. The 21 hrs Offset approval was undone with HR's Undo, and Dani's, Grace's and Ysabelle's balances read back 0, as before. All browsers closed.

**Not covered:** SIL, LWOP and Undertime through the browser (only through the API); printing the TG-11 / TG-12 forms; File for Employee; HR Management (employees, categories); Employee Balances edits; the Calendar and Gantt; dark mode; tablet size; notifications and emails.

**Environment notes (not app bugs):**

- The login page logs Google errors ("Provider's accounts list is empty", "FedCM get() rejects") because the test browser has no Google account.
- The test browser closed by itself twice. The first time it closed right after a submit, so one request was filed without the screen showing it. That is the browser, not the app.
- The staging head list mixes mock people with real names and "demo" people, so "Your team" lists 6 heads.

Severity: **P1** fix before release, **P2** fix in the next pass, **P3** polish.

---

## Summary

| Area | P1 | P2 | P3 |
|---|---|---|---|
| H. Private (server rules) | 4 | 1 | 0 |
| A. Approvals | 1 | 1 | 0 |
| B. Hours and dates | 0 | 2 | 0 |
| C. Screens and words | 0 | 0 | 4 |
| **Total (13)** | **5** | **4** | **4** |

The worst finding is H1 to H4: the server does not stop people from approving requests they should not. The worst public one is A1: a request the employee withdrew stays in the head's queue as Pending, and the head can still approve it.

---

## H. Private

| ID | Sev | Finding | Ticket |
|---|---|---|---|
| H1 | P1 | Tracked in GHSA-f7r5-9mh6-g256. | #1318 |
| H2 | P1 | Tracked in GHSA-f7r5-9mh6-g256. | #1318 |
| H3 | P1 | Tracked in GHSA-f7r5-9mh6-g256. | #1318 |
| H4 | P1 | Tracked in GHSA-f7r5-9mh6-g256. | #1318 |
| H5 | P2 | Tracked in GHSA-f7r5-9mh6-g256. | #1318 |

## A. Approvals

| ID | Sev | Finding | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|
| A1 | P1 | **A withdrawn request stays in the head's queue.** Withdraw sets `status = CANCELLED` but leaves `head_status = PENDING`, and the head queue reads `head_status`. Grace still saw the Offset and the Undertime as PENDING, and pressing Approve worked: the cancelled Undertime now has `head_status = APPROVED`. | Dani withdrew Offset OFS-792FC in the browser; DB read back `status CANCELLED, head_status PENDING`; Grace's Approval Center listed it as "PENDING". After Approve on UT-A5DFD: `status CANCELLED, head_status APPROVED, head_decided_at 2026-11-30 23:50`. | Queue: show only rows with `status = 'PENDING'`. Server: the head step refuses any row whose status is not PENDING ("This request was withdrawn."). | #1319 |
| A2 | P2 | The head's panel shows the wrong Offset balance for a withdrawn request: "Available 25 hrs, After this 21 hrs", while Dani's real balance was 21 hrs. It adds the withdrawn request's 4 hrs back. | Screenshot `g3.png`; DB `offset_hours_balance = 21` at that moment. | Count only PENDING requests when working out "Available". Goes away for withdrawn rows once A1 hides them, but the math should not depend on that. | #1319 |

## B. Hours and dates

| ID | Sev | Finding | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|
| B1 | P2 | Overtime with the end time before the start time is filed as an overnight shift with no warning. 8:00 PM to 6:00 PM became **21 hrs**. The head approved it from the row with one click, and HR's confirm box said "requested 21 hrs" with nothing to flag it. | Form showed "Derived: 21 hrs"; DB row `start 20:00, end 18:00, hours 21`; HR list "8:00 PM - 6:00 PM · 21 hrs". | When the end is before the start, show "This ends the next day: 21 hrs. Is that right?" under the times and ask once more on submit. On the head row and in HR's confirm, mark overtime over 12 hrs with a plain warning line. Do not block it: real overnight work exists. | #1320 |
| B2 | P2 | The server accepts any hours and any date on overtime: -5 hrs, 0 hrs, 500 hrs, and the year 9999 all saved (SIL and LWOP already refuse 0 or less). | API as Dani: 4 inserts returned 201 (`hours -5`, `hours 0` with end before start, `9999-12-31` with `500` hrs). | Add `hours > 0 and hours <= 24` checks on `overtime_requests`, `offset_leaves` and `undertime_requests`, and a date range check (for example within 1 year back and 1 year ahead) on all five tables. Check existing rows first. | #1320 |

## C. Screens and words

| ID | Sev | Finding | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|
| C1 | P3 | Withdraw asks "withdraw this offset request?" but the button says **"Confirm Deletion"**. Nothing is deleted; the request is cancelled and stays in the list as WITHDRAWN. | Snapshot of the alert dialog on My Requests. | Button: "Withdraw request". | #1321 |
| C2 | P3 | My Requests is called **"Offsets"** in the phone top bar and in the browser tab ("[STAGING] Offsets"), while the page says "My Requests". Spec #1000 (C4) fixed this for other pages. | `phone-myreq.png`; page title read back. | Top bar and tab title: "My Requests". | #1321 |
| C3 | P3 | Jade (no access) opening `/approvals/hr-verification` is sent to the Task Approvals queue with no message. The other three HR pages show "You don't have access to this page". | URL read back as `/approvals/tasks`. | Show the same no-access screen ("This page needs HR access"). | #1321 |
| C4 | P3 | Head picker: every option starts with "Your team:", and it shows only the department ("SALES"), so Dani sees 6 "team" heads across the whole Sales department and cannot tell which one leads NGO. | Picker text read back: "Your team: Grace (staging) (SALES)", "Your team: Maey (staging) (SALES)" and 4 more. | One "Your team" group heading instead of the prefix, and show the sub-department ("SALES / NGO") on each option. | #1321 |

---

## What held up

- Filing for another employee through the API is refused (403, row-level security).
- An employee cannot raise their own balance through the API ("you can change only your avatar, banner, quote and signature").
- The empty File form marks every missing field at once with a red line and a red asterisk (spec #1000 works).
- An overlapping time window is refused: "This time window overlaps with an existing application on this date."
- An Offset longer than the balance is stopped before submit: "You have 21 Offset hours. This needs 48." and the button is disabled.
- The full flow works: head approve, HR approve as Offset with a confirm box, balance 0 → 21, HR Undo puts it back to 0.
- Jade gets a clear no-access screen on `/hr/offsets`, `/hr/management` and `/approvals/leaves`.
- No sideways scroll at 390 wide on My Requests or the File form.

## Watch list (not ticketed)

- The Offset date range counted Fri Dec 25 (Christmas) as a work day. There is no holiday list in the app, so this is a missing feature, not a bug.
- In the same range, Wednesday came out as 10 hrs and the other days as 9.5 hrs. Probably the day-shift schedule; check before calling it a bug.
- `checkOverlap` in `src/services/offsetService.js:56` calls the same `.or(...)` twice on undertime (code only, harmless).
- Every employee can read every employee's leave balances. Already part of GHSA-ch89-2q74-xcwc.

## Decisions made for this spec

None of these change who may approve what. They make the server enforce the rules the screens already follow.

1. A withdrawn request is out of every queue, and the server refuses any decision on it (A1).
2. Overnight overtime stays allowed; it is only made visible (B1).
3. Hours on one row are between 0 and 24 (B2).
