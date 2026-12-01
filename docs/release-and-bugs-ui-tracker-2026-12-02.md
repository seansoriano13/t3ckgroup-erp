# Release Notes and Bug Reports UI tracker (2026-12-02)

A UI sweep of the Release Notes and Bug Reports module on staging (`https://t3ckgroup-erp-staging.vercel.app`, `origin/staging` at `179e804c`). It checks whether the screens look the same as the rest of the app (DESIGN.md) and whether any layout breaks. It does not test business rules. Nothing was fixed.

**What was checked**

- `/release-notes`: the Overview, the SORs and Purchasing tabs, and a tab opened from an Overview line.
- `/bug-reports`: the list (open only, and with "Show resolved" on), a report opened in its side panel, and the "Report a bug" dialog (opened and cancelled).
- Widths 390 (phone), 768 (tablet) and 1366 (laptop band). Dark mode at 1366 for the Overview, the list and the side panel.
- Logins: `101@staging` (Super Admin, sees every report) and `jade@staging` (plain employee, sees "My Bug Reports").
- Measured by script: control heights, text sizes, corner radius, sideways overflow, tap targets under 40px on a phone. Scripts and screenshots: `scratch/release-and-bugs-ui-2026-12-02/` (not committed; screenshots in `shots/`).

Spec: #1415 (tickets #1416, #1417).

**Not covered**

- Sending a report, a note, or Resolved / Reopen (staging is read-only for this sweep). So the error toasts and the "Sending…" state were not seen.
- Jade's report side panel: Jade has no open reports, so only the empty state was seen.
- Only 3 of the 9 Release Notes tabs were opened, and none of the demo screens inside a line were played.
- The What's New popup (it belongs to Settings and was skipped).
- An error state (the list never failed to load).

Severity: **P1** broken at some width (cut off, unreachable, unreadable), **P2** clearly different from the house style or a bad layout, **P3** polish.

## Summary

| Sev | A. Not the same | B. Bad layout | Total |
|---|---|---|---|
| P1 | 0 | 1 | 1 |
| P2 | 1 | 0 | 1 |
| P3 | 1 | 2 | 3 |
| **Total** | **2** | **3** | **5** |

Also seen but already logged in `docs/ui-consistency-tracker-2026-11-11.md` (not counted): Release Notes intro and body text are 15-16px (known **A13**, **A14**); Overview lines are 22px tall on a phone, sort headers 15px, the side panel's back / next / close buttons and the dialog's close button 26-28px (known **B3**); the Beta tag is 9px (known **A10**); the phone dialog fills the screen with a large empty gap (known **B12**).

## A. Not the same

| ID | Sev | Screen | What differs | Should be | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| A1 | P2 | Report a bug dialog | The one required box ("What went wrong?") has no label and no red asterisk. Send just stays grey until you type. "Attachments" has a label, so the optional field looks more important than the required one. | Every required field shows a red asterisk. | `shots/bug-dialog-390.png`, `bug-dialog-1366.png`; script found one label ("Attachments"). `components/BugReportButton.jsx:111-128` | Add a visible label with the shared required mark above the box. | #1417 |
| A2 | P3 | My Bug Reports (plain employee) | The phone top bar says "Bug Reports" while the page title says "My Bug Reports". | The top bar uses the page's own title. | `shots/jade-bug-list-390.png`; `lib/routeTitle.js` | Give senders "My Bug Reports" in the top bar too. | #1417 |

## B. Bad layout

| ID | Sev | Screen | Width | Problem | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| B1 | P1 | Bug Reports list | 768 (tablet, up to about 900) | The table is forced to at least 768px (`md:min-w-[48rem]`) inside a 632px card. "Sent" and "Status" sit past the card's right edge (Status header at 751-870px, card ends at 735px). The card scrolls sideways but shows no scrollbar, so on a tablet you cannot see if a report is Open or Resolved. | `shots/bug-list-resolved-768.png`; measured by `check768.js`. `pages/bug-reports/index.jsx` (`Table ... className="md:min-w-[48rem]"`) | Drop the min width and hide "Page" and "Files" until `lg`, so Report, Sent by, Sent and Status fit at 768. Status must always be in view. | #1416 |
| B2 | P3 | Bug Reports list | 768 | "Sent by" names break onto two lines ("Jade / (staging)"), so every row is twice as tall. | `shots/bug-list-resolved-768.png` | Keep the name on one line (`whitespace-nowrap`, truncate), once B1 frees the space. | #1416 |
| B3 | P3 | Report side panel header | 390 | The date shown as the record number is set in the monospace record-number font, so "Dec 1, 2026, 7:35 AM" breaks onto two lines next to the "Bug Reports" crumb. | `shots/bug-sheet-390.png`; `ui/SlideOver.jsx:78` | Pass `monoRef: false` from the Bug Reports `identity` (SlideOver already supports it for plain words). | #1417 |

## What already looks right

- No screen scrolls the whole page sideways at any width (document overflow 0 everywhere).
- Release Notes: the 9 tabs turn into one dropdown on a phone, and at 768 the tab row shows the fade and arrow from DESIGN.md.
- Release Notes rows are one-line liners with role pills on the right; no tables in rows.
- Bug Reports on a phone stacks each report as a card with its badge; the side panel fills the screen and its footer buttons share the width.
- Status uses the shared `StatusBadge`; the empty state uses `EmptyState`; loading uses `PageLoading`.
- Dark mode swaps cleanly on all three screens.
- The Report a bug button follows DESIGN.md: outlined in the SideNav footer, a 40px bug icon in the phone top bar.

## Decisions for the user

None.
