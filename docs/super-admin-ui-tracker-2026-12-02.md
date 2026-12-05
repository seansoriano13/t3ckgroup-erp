# Super Admin UI tracker (2026-12-02)

A UI pass over the **Super Admin** module on the hosted staging site (`origin/staging` at `179e804c`). It checks how the screens look and lay out, not the business rules (those were checked in `docs/super-admin-e2e-tracker-2026-11-19.md`). Nothing was fixed. The fixes are filed as spec **#1432** and its sub-issues (see the Ticket column).

**What was checked**

- Activity Log (`/super-admin/activity-log`): all five tabs (Task Logs, Group Task Logs, SOR Logs, System Logs, HR Logs) at 390, 768 and 1366 wide; the empty state (a search that finds nothing); the Filters popover at 1366 and the Filters sheet at 390; a row click (opens the task panel, then closed); dark mode once at 1366; whether the table header sticks on a long page.
- Flow Canvas (`/super-admin/flow-canvas`): first view at 390, 768 and 1366. Nothing was edited.
- The three old routes (`/super-admin`, `/super-admin/commission`, `/super-admin/lead-sources`): each still sends you to its new home (Settings Announcements, Commission Formula tab, Settings Sales).
- Login: `101@staging` (Super Admin). Measured by script: control heights, font sizes, corner radius, sideways overflow, tap targets on phone, text under 12px.
- Scripts and screenshots: `scratch/super-admin-ui-2026-12-02/` (not committed). Screenshot names below are in its `shots/` folder.

**Not covered:** a plain HR person's view of the Activity Log (only the HR Logs tab; same panel as checked here); Flow Canvas beyond its first view (Stage panels, Registration form, Access settings, Publish); dark mode at 768 and 390; the pages the old routes now open (they belong to Settings and Commission); error state of the log (could not be caused without changing data).

**Known app-wide items seen here, not counted again** (`docs/ui-consistency-tracker-2026-11-11.md`): A10 small text (the 10px Type word, 11px names, 8px avatar letters), B3 small tap targets on phone (36px search and Filters, 32px pager, 15px sort headers), A8 field heights (the 46px tab picker on phone).

Severity: **P1** broken at some width, **P2** clearly different from the house style or a bad layout, **P3** polish.

---

## Summary

| Area | P1 | P2 | P3 |
|---|---|---|---|
| A. Not the same | 0 | 3 | 2 |
| B. Bad layout | 2 | 3 | 1 |
| **Total (11)** | **2** | **6** | **3** |

The worst: **B1** HR Logs does not fold into cards on a phone, so the table scrolls sideways and the Activity text runs one word per line; **B2** on a tablet the Flow Canvas toolbar covers the Sale Type menu and runs off the right edge; **A3** System and SOR Logs show raw codes such as "[OFFSET_LEAVE]" as the subject.

---

## A. Not the same

| ID | Sev | Screen | What differs | Should be (DESIGN.md or sibling) | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| A1 | P2 | Activity Log, HR Logs tab | The HR Logs table is built apart from the other four tabs: no sort arrows, no phone cards, no scroll hint, and the date shows the year ("Dec 1, 2026, 7:49 AM") where the others say "Dec 1, 7:49 AM". | The same Table as the other tabs: `SortHead`, `stackOnPhone`, `scrollCue`, same date format. | `al-hr-1366.png` vs `al-system-1366.png`; `src/components/hr/HrLogsPanel.jsx:192` (`<Table>` with no props) | Give HR Logs the same Table props, sort heads and date format as the page's other tabs. | #1433 |
| A2 | P2 | Activity Log, all tabs | Type and category badges are hand-built small rectangles (`rounded-sm`, own colour list), and they differ between tabs: square on Task/System/SOR, uppercase on HR. | DESIGN.md: badges and pills are fully round; the app has `StatusBadge`. | `src/pages/super-admin/activity-log/index.jsx:129-137, 472, 478`; `HrLogsPanel.jsx:221, 226`; `al-system-1366.png`, `al-hr-1366.png` | Show the Type, entity and HR category badges with the shared badge (round pill), one style in every tab. Keep the words. | #1434 |
| A3 | P2 | Activity Log, System and SOR Logs | When a row has no name to show, the Subject shows the raw database code in brackets: "[UNDERTIME_REQUESTS]", "[OFFSET_LEAVE]", "[OVERTIME]", "[ACTIVITY]", "[OPPORTUNITY]". The Type badge on the same row already shows the plain word ("Offset leave"). | Plain words, as the Type badge (`ENTITY_TYPE_LABELS`) already does. | `al-system-1366.png` rows 1-6, `al-sor-1366.png` row 7; `src/services/systemAuditLogService.js:128` builds the bracketed fallback | Fall back to the existing plain label, not the bracketed code. No new words. | #1434 |
| A4 | P3 | Activity Log, SOR Logs | Every row's Type column says "System · Opportunity", the same on all rows, and the subject says "Opportunity S03204". The app's word is SOR (PRODUCT.md, CONTEXT.md). | See "Decisions for the user". | `al-sor-1366.png` | Needs a choice (below). | — |
| A5 | P3 | Activity Log, Filters sheet on phone | In the sheet, "All employees" is 46px tall next to 36px chips, and Done is a 28px black button. | One field height (36px) and the sheet footer button at the default 32px. | `al-hr-filters-390.png`; measured heights 36 / 46 / 28 | Use the same field height for the employee picker and the default button size for Done. | #1435 |

## B. Bad layout

| ID | Sev | Screen | Width | Problem | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| B1 | P1 | Activity Log, HR Logs tab | 390 | The table does not fold into cards like the other tabs. It scrolls sideways with no hint, and the Activity column is about 50px wide, so its text runs one word per line and is cut at the edge. | `al-hr-390.png` vs `al-system-390.png` | Same as A1: `stackOnPhone` with Activity as the title line. | #1433 |
| B2 | P1 | Flow Canvas | 768 (and 390) | The version pill toolbar ("Legacy Pipeline (Do not Use) · v3.1 · published") sits on top of the Sale Type menu, so the Sale Type picker, Rename, Archive and New Sale Type cannot be reached. The right side of the toolbar runs off the edge ("Registration fo…"); the shield and eye buttons are not visible. At 768 there is no "best on desktop" notice. | `fc-768.png`, `fc-390.png` vs `fc-1366.png` | Let the two toolbars wrap onto two rows below 1024px (or fold the right one into a menu), so nothing overlaps or leaves the screen. | #1436 |
| B3 | P2 | Activity Log, Task / Group / SOR / System tabs | 768 | The table scrolls sideways and the Details column, the one people read, gets about 60px, cut to "Department head…". The Type cell stacks its word over its badge, taking room. "By" is cut at the edge. | `al-system-768.png`, `al-task-768.png` | At tablet width give Details a fair minimum width: hide the Type column (as on phone) or move it under the subject, and let the table fit without sideways scroll at 768. | #1435 |
| B4 | P2 | Activity Log, all tabs | all | On a 50-row page the table header scrolls away. After scrolling, the header was 1,314px above the top of the view. | `al-task-1366-scrolled.png`; `thead` is `position: static` | Make the header row stick to the top of the page's scroll area. | #1433 |
| B5 | P3 | Activity Log, Group / SOR / System / HR tabs | 768 | The LIVE tag drops onto its own line under the filter row, leaving a row with one small word. | `al-system-768.png` | Keep LIVE on the filter row (after Filters) or beside the tabs. | #1435 |
| B6 | P2 | Flow Canvas | 1366, 768 | The mini map sits on top of the zoom controls: only "−" and Full screen show; Zoom In and Fit View are under it. | `fc-1366.png`, `fc-768.png` (measure found Zoom In and Fit View in the DOM) | Stack the mini map above the zoom controls, not over them. | #1436 |

## What already looks right

- No page-wide sideways scroll at any width (`scrollWidth = clientWidth` on every screen).
- On a phone, Task, Group, SOR and System Logs fold into tidy cards with the status pill at the top right.
- The tabs turn into one picker on phone, and the filters fold into the Filters sheet, as DESIGN.md asks.
- The empty state uses the shared EmptyState with "Clear all" beside the filters.
- Dark mode reads well; status pills keep their colours.
- The three old routes all land on the right new page.
- The phone Flow Canvas shows the "This page is best on desktop" notice.

## Decisions for the user

1. **SOR Logs words (A4).** The rows say "Opportunity S03204" and the badge "Opportunity", where the app's word is SOR. Options: (a) leave as is: no work, but the log keeps an old word; (b) show "SOR S03204" and a "SOR" badge: matches the rest of the app, but it changes words on screen, so it needs your yes. Also, the Type column says "System · Opportunity" on every row of this tab; hiding it on the SOR tab frees room for Details, but drops a column some people may use to scan.
