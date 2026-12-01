# Release Notes and Bug Reports E2E tracker (2026-12-01)

A Playwright pass over **Bug Reports** (the "Report a bug" button on every page, `/bug-reports` for readers, "My Bug Reports" for senders, Notes, Resolved / Reopen) and **Release Notes** (`/release-notes`) on the hosted staging site (commit `6ed8b7af`), driven with `playwright-cli`, a few `run-code` scripts, API calls with each person's own token, and read-only database reads on staging.
Nothing was fixed. This file lists what was found and the fix for each item. The fixes are filed as spec **#1302** and its sub-issues (see the Ticket column).

This was the first sweep of either screen.

**How it was checked**

- 5 mock logins: Dani (Sales Executive, no Bug Reports right, sender), Jade (Warehouse, no right, sender), Geane (HR, no right), Sean (IT, has the Bug Reports right, reader), 101 (Super Admin, reader).
- Sending from the button as Dani on `/tasks?x=1`, with one text file attached; then Dani's "My reports" view and the report's sheet.
- API as Jade: an empty report, a report of only newlines and tabs, 6 files, a file path in Dani's folder, a `../` path, attachments that are not a list, a 200,000-character report with a 100,000-character page and made-up Environment / Version / Browser.
- Role gates through the API: reading, noting and resolving another person's report; inserting, updating and deleting rows straight on `bug_reports` and `bug_report_notes`; the one-year file purge as a sender and on a new report.
- Notes: empty, only whitespace, 4,001 characters, a normal back-and-forth; Resolved twice; Resolved with an unknown report id and with no true/false value.
- Storage: uploading to your own folder without sending a report, reading and signing another person's file (plain and with `../`), deleting your own file.
- Reader page as Sean: the list, the long report, the blank report, a link to a report that does not exist, phone width (390).
- Release Notes as Dani: every tab, a bad `?tab=` / `?open=` link, clicking every button on the SORs, Purchasing and For admins demos while recording every non-GET request, phone width on three tabs.
- Scripts, screenshots and raw results: `scratch/bugs-e2e-2026-12-01/` (not committed).

**Cleanup:** Bug Reports are never deleted (by design, CONTEXT.md), so the 5 test reports, all titled "E2E TEST ... safe to delete", stay on staging, ticked **Resolved** by Sean. Three test files stay in the `bug-reports` bucket (Dani's `e2e-test-secret.txt`, Jade's `e2e-orphan.bin`, the button's `e2e-note.txt`): nobody can delete a file under a year old (see B1). Each test report and note notified every staging reader. All browsers closed.

**Not covered:** pasting a screenshot into the box (no clipboard image in a headless browser); a 50 MB upload; the one-year purge actually deleting files (no report is a year old); the "What's new" popup's link into Release Notes; prod (the same migrations run there, so A1–A4 are very likely on prod too, from code only); dark mode; tablet size.

**Environment notes (not app bugs):** the only console errors were Google sign-in messages on the login page ("FedCM get() rejects", "Provider's accounts list is empty"). No failed requests on either screen.

Severity: **P1** fix before release, **P2** fix in the next pass, **P3** polish.

---

## Summary

| Area | P1 | P2 | P3 |
|---|---|---|---|
| A. Sending and Notes | 0 | 2 | 3 |
| B. Files | 0 | 0 | 1 |
| C. Screens | 0 | 0 | 2 |
| **Total (8)** | **0** | **2** | **6** |

Both screens held up well. Every role gate held (screen, menu and API), nobody can write the tables directly, a sender cannot reach anyone else's report or file, and Release Notes never saved anything. The worst findings: **a report made of only newlines and tabs is accepted and pings 14 readers** with a blank line (A1); **a note made of only whitespace is accepted** the same way (A2); and **a report has no length limit**, so a 200,000-character report went through (A3).

---

## A. Sending and Notes

| ID | Sev | Finding | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|
| A1 | P2 | A report of only newlines and tabs is accepted. `btrim()` strips spaces only, so the server check passes. 14 readers got a "New bug report" with an empty message, and the list row and sheet title are blank. The button itself blocks it, so this needs the API or an older client. | `submit_bug_report` with `"   \n\t "` → 200, stored as `"\n\t"` (2 chars), 14 notifications. Sean's list row read "Jade (staging) · Dec 1 · OPEN" with no text. | Check with `btrim(x, E' \t\r\n')` (or `regexp_replace(x, '\s', '', 'g')`) in `submit_bug_report` and in the table's check. | #1303 |
| A2 | P2 | A note of only whitespace is accepted for the same reason, and notifies the other side. | `add_bug_report_note` with `" \n "` → 200, stored body `"\n"`. | Same trim in `add_bug_report_note`. | #1303 |
| A3 | P3 | No length limit on the report or on Page, Browser, Version, Environment. Notes stop at 4,000; reports do not. | 200,000-character report with a 100,000-character page → 200. The sheet shows the whole thing. | Cap the report (e.g. 10,000), Page (2,000) and the other facts (500) in `submit_bug_report`, with a plain message; add `maxLength` to the box. | #1303 |
| A4 | P3 | Calling Resolved with no true/false value reopens the report but writes no "reopened" line. The report shows Open while its thread's last line still says "marked this resolved". The screen never sends this; the API does. | Resolve → `p_resolved: null` → 204; `resolved_at` back to null; thread rows: note, note, note, resolved (no reopened). | Refuse a null value ("Say resolved or not."). | #1303 |
| A5 | P3 | An attachment is checked only for its folder. A path such as `<me>/../other/x.png`, or any made-up file name or size, is stored; the list then counts a file that does not exist. | Report "traversal" stored with 1 attachment; Sean's list showed Files = 1; storage refused to sign it ("Either the object does not exist..."). | Require `<employee id>/<uuid>.<ext>` with no `..`, and that the file exists in `storage.objects`, in `submit_bug_report`. | #1303 |

## B. Files

| ID | Sev | Finding | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|
| B1 | P3 | Anyone can upload files to the `bug-reports` bucket without sending a report, and nobody can delete them: the sender is refused, readers only after a year, and the purge only touches files listed on a report. Files from a send that failed after uploading are left too. | Jade uploaded `e2e-orphan.bin` → 200; Jade deleting it → 403 "Access denied". The file is still in `storage.objects`. | A daily cleanup (service role) that deletes files older than a day that no report lists; or let a sender delete their own file within a day. | #1304 |

## C. Screens

| ID | Sev | Finding | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|
| C1 | P3 | A reader opening a link to a report that is not there sees "This request is not waiting on you any more." The words come from approvals, not Bug Reports. | Sean on `/bug-reports?record=0000...` → toast text read from the page. | "This bug report could not be found." | #1305 |
| C2 | P3 | A sender opening a link to a report they cannot see gets nothing: no sheet, no message, and `?record=` stays in the address. The "gone" message is only wired for readers. | Dani on `/bug-reports?record=7c3252bf...` (Jade's): 0 dialogs, no toast, URL unchanged. | Show the C1 message for everyone and clear the address. | #1305 |

---

## What held up

- Read gate: Sean and 101 see every report; Dani, Jade and Geane see none but their own (API read returned 0 rows of others).
- Only readers see the Bug Reports menu link; senders reach "My Bug Reports" from the button's "My reports".
- A sender cannot resolve (even their own), cannot note on someone else's report, and cannot read its notes.
- Direct insert on both tables → 403; direct update and delete → 0 rows changed.
- 6 files → "At most 5 attachments."; another person's folder → "Attachment is not one of your uploads."; not a list → refused.
- A sender cannot read or sign another person's file, also with `../` or `%2e%2e`.
- The purge is refused for a sender and for a report under a year old.
- A 4,001-character note → "Keep a note under 4000 characters."
- Resolved twice does not add a second "resolved" line; an unknown report id → "Bug report not found."
- Notifications go the right way: a reader's note to the sender only, the sender's note to every reader.
- The button blocks Send for empty and whitespace-only text, sends with a file, records the page with its query (`/tasks?x=1`), and shows "Bug report sent. Thank you!".
- A `<script>` tag in Browser is shown as plain text.
- Phone width (390): list and sheet fit, no sideways scroll.
- Release Notes: 9 tabs; 97 demo buttons clicked on three tabs with **no write requests** (only the app frame's own read calls); a bad `?tab=` falls back to Overview; no sideways scroll at 390 on three tabs; no page errors.

## Watch list

- Environment, Version and Browser are whatever the sender's browser says. A test report showed "production" and "9.9.9 fake" as facts. Fine while readers know that; not filed.
- A report sent from a page with private words in its address (a search box in `?q=`) stores them in Page. Not seen, from code.

## Decisions made for this spec

- Reports stay undeletable (CONTEXT.md). Test reports are cleaned up by ticking them Resolved.
- The server checks match the button: whatever the button blocks, the server refuses too.
