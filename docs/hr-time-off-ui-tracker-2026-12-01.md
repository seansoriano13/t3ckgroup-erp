# HR and Time Off — UI sweep tracker (2026-12-01)

**What was checked:** every screen of the HR and Time Off module on staging, at 390, 768 and 1366 wide: My Requests (Requests and Calendar tabs, the File Time Off / Overtime form), Time Off & Overtime (Pending, Calendar, Request History, Document Center, Employee Balances, the File for Employee form, the request sheet, the employee balance sheet), HR Management (Employees, Categories Config, Leave & Form Config, the Add Employee form) and the Approval Center's Time Off & Overtime queue with its review sheet. `/hr` and `/approvals/hr-verification` only redirect, so they have no screen of their own.

**Commit:** `af827a55` (origin/staging). **Login:** `101@staging` (Super Admin). **Tool:** playwright-cli; each screen measured by script (control heights, font sizes, corner radius, sideways overflow, clipped boxes, off-screen buttons). Screenshots and numbers in `scratch/hr-time-off-ui-2026-12-01/` (git-ignored, local only).

**Not covered:** dark mode; a plain employee login (My Requests looks the same for 101, so it was not repeated); My Requests with rows in it (December is empty for 101); the Approve Offset / Overtime / Undertime confirm dialogs (opening them starts a decision); the Edit Category and Edit Employee forms; the employee balance sheet at 1366 (the click timed out).

Severity: **P1** broken at some width, **P2** clearly different from the house style or a bad layout, **P3** polish.

## Summary

| | P1 | P2 | P3 | Total |
|---|---|---|---|---|
| A. Not the same | 0 | 3 | 5 | 8 |
| B. Bad layout | 1 | 2 | 1 | 4 |
| **Total** | **1** | **5** | **6** | **12** |

## A. Not the same

| ID | Sev | Screen | What differs | Should be | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| A1 | P2 | Time Off & Overtime, HR Management (phone) | On a phone the level-1 tabs turn into a 46px "Section" select ("Pending ▾"). My Requests, in the same module, keeps its underline tabs at 390. | One way to switch sections on a phone. | `hr-pending-390.png` vs `my-requests-390.png`; `hr/management/index.jsx:289` | Needs a choice (see Decisions). | — (decision) |
| A2 | P2 | HR Management > Categories Config | "Add Category" is a dark, full-width button inside a card, with its own round 40px search above it. Every other page puts its one main action in the header (red) and uses the 36px FilterBar search. | DESIGN.md "Page main action"; FilterBar. | `mgmt-categories-390.png`, `-1366.png`; `components/HRCategoriesConfig.jsx:113` | Move Add Category to the PageShell action slot when this tab is open; use the FilterBar search. | #1371 |
| A3 | P2 | HR Management > Employees | The Super Admin / HR / Head role tags are hand-made `rounded-lg` blocks with their own fills, not StatusBadge pills. | StatusBadge (one pill style). | `hr/management/index.jsx:445-452` (code only; the column shows at wide screens) | Use StatusBadge with the same words. | #1370 |
| A4 | P3 | HR Management | Switching tabs moves the whole header: Employees uses the wide frame (title at x 247), Categories and Leave & Form Config the narrow one (title at x 371). | A page's title stays put when you change tabs. | `mgmt-employees-1366.png` vs `mgmt-leaveconfig-1366.png`; `hr/management/index.jsx:269` | One frame for every tab, or keep the header fixed and narrow only the body. See Decisions. | #1372 |
| A5 | P3 | Document Center, Employee Balances | More search and select heights: Document Center search 40px (`h-10`), Balances "Group by" select 36px (`h-9`), next to 36px FilterBar search. Part of the app-wide A2/A8 in the 2026-11-11 tracker. | One field height (known, A2). | `DocumentCenterTab.jsx:43`, `BalancesTable.jsx:58` | Drop the hand-set heights; use the FilterBar search. | #1373 |
| A6 | P3 | File Time Off / Overtime, File for Employee | The form wears the "P" (Purchasing) badge in its header. | A badge that fits the module. | `dlg-apply-390.png` | Already filed for ModalShell in the Activity scheduling sweep. | #1335 |
| A7 | P3 | Phone top bar | The top bar name differs from the page title: "Offsets" over My Requests, "HR Offsets" over Time Off & Overtime, "Time Off & Overtime" over the Approval Center. | The top bar shows the page's own title (or its nav name). | `my-requests-390.png`, `hr-pending-390.png`, `appr-leaves-390.png`; `lib/routeTitle.js:9,23,26` | Use the nav names already in `constants/navigation.js`. | #1372 |
| A8 | P3 | Document Center | Empty steps are hand-made boxes (solid and dashed), not EmptyState; the Print button is a grey filled block when disabled. | EmptyState; a disabled Button at 50% opacity. | `hr-docs-1366.png` | Use EmptyState and the plain disabled Button. | #1373 |

## B. Bad layout

| ID | Sev | Screen | Width | Problem | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| B1 | P1 | Time Off & Overtime > Pending, Request History, File for Employee behind it | 768 | The type pills row does not shrink, so the Search box and Filters button are pushed past the card's right edge and cut off. The table's last column (attachment icon) is also cut. Row measured 767px inside a 634px box. | `hr-pending-768.png`; toolbar `div.flex.flex-wrap…lg:[&>*:last-child]` 767>634 | Let Search and Filters wrap to their own line below `lg`, or let the pills row scroll inside its share. | #1369 |
| B2 | P2 | HR Management > Categories Config | 390 | Category ID chips break onto two lines and the text spills over the chip's box ("PURCHASE REQUESTS"); the Actions column sits off-screen (right edge 695px); rows are about 95px tall. | `mgmt-categories-390.png` | On phones show each category as a one-line liner (ID chip, description, actions) like the Employees cards; keep chips on one line (truncate). | #1371 |
| B3 | P2 | HR Management > Employees | 1366 | The table is wider than a laptop: the Company column is cut to "No co" under the sticky Actions column. | `mgmt-employees-1366.png` | Hide a low-value column below 1440 (as `WIDE_ONLY` does) or narrow Email; no column cut at 1366. | #1370 |
| B4 | P3 | Time Off & Overtime > Employee Balances | 768 | The table runs past the right edge (Pending, Undertime, LWOP off-screen) and every "No company set" wraps onto two lines. | `hr-balances-768.png`; off-screen headers at 854 and 1005px | Keep "No company set" on one line (or a dash); hide the month columns below `lg`. | #1373 |

## What already looks right

- No screen scrolls sideways at any width (page `scrollWidth` = viewport every time).
- Long tab and pill rows (level-1 tabs at 768, type pills and Approval Center queues at 390) scroll with the TabGroup edge fade.
- The request sheet and the Approval Center review sheet use SlideOver: full screen on a phone, 560px on tablet and laptop, with position count and arrows.
- Every required field in the File Time Off / Overtime form and Add Employee shows the red asterisk.
- Page main actions (File Time Off / Overtime, File for Employee, Add Employee) are red, 32px, in the header.
- Phone lists turn into cards with liner rows (Pending, Employees, Approval Center), no nested tables.

## Decisions for the user

1. **A1, section switch on phones.** Option 1: keep the "Section" select on HR pages and give My Requests one too. It is one tap to see all sections, but hides which ones exist. Option 2: use underline tabs everywhere (they already scroll with a fade). Shows every section, but six tabs need a sideways swipe. No ticket until you pick.
2. **A4, HR Management frame.** Option 1: one wide frame for all three tabs. The title never moves, but the short config tabs sit in a wide empty page. Option 2: keep narrow bodies but hold the header in the wide frame. Ticket #1372 assumes option 1 unless you say otherwise.
