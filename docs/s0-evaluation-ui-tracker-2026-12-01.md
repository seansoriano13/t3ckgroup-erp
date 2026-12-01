# S0 Evaluation and Technical: UI sweep tracker (2026-12-01)

**What was checked:** the S0 Evaluation list (`/costing-matrix`), the S0 Evaluation window (the Costing Desk, `/costing-matrix/:id`, both an SOR one and a "No SOR" one), the Technical list (`/technical`) and the Technical sheet (`/technical/:id`).
**Where:** staging, at `origin/staging` c2d504db.
**Widths:** 390 (phone), 768 (tablet), 1366 (laptop band).
**Login:** `101@staging` (Super Admin). Read-only: nothing was created or changed.
**Screenshots:** `scratch/s0-evaluation-ui-2026-12-01/shots/` (`<screen>-<width>.png`; `-mid` = scrolled halfway). Measuring scripts are in the same folder.

**Not covered:** dark mode; a plain employee's view (Technical in-charge without Super Admin); the New evaluation dialog, the People and Overview panels, the Print view, and the Bid decision buttons (not opened); empty and error states (staging has rows on both lists).

**Severity:** **P1** broken at some width (cut off, unreachable, unreadable). **P2** clearly different from the house style, or a bad layout. **P3** polish.

## Summary

| | P1 | P2 | P3 | Total |
|---|---|---|---|---|
| A. Not the same | 0 | 1 | 1 | 2 |
| B. Bad layout | 3 | 2 | 3 | 8 |
| **Total** | **3** | **3** | **4** | **10** |

Known app-wide problems seen here, not logged again: B3 (Copy link and Close are 30x30 on a phone), B6 (record window header crowds the crumbs on a phone: "S…", "S…"), A10 (9–10px text in the shell).

## A. Not the same

| ID | Sev | Screen | What differs | Should be | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| UA1 | P2 | S0 Evaluation list | Stage is plain grey text ("NTP - Notice to Proceed"). The Technical list shows the same stage as a coloured StatusBadge. | Its sibling, the Technical list: `StatusBadge` with the flow stage tone. | `matrix-list-1366.png` vs `tech-list-1366.png`; `src/components/technical/TechnicalList.jsx:111` | Use the same `StatusBadge` + `flowStageTonesByName` in the S0 Evaluation list Stage cell. | #1326 |
| UA2 | P3 | Technical sheet | The "Evaluation of Specification" bar wraps its title to two lines at 768 while the right half is empty space. | One line, like at 1366. | `tech-record-768.png` | Let the badge and note wrap under the title, not the title itself. | — |

## B. Bad layout

| ID | Sev | Screen | Width | Problem | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| UB1 | P1 | S0 Evaluation window, lines table | 390 | The Go floor, SRP and Final Acquire columns are cut off at the right edge (only "Go" and the start of "SRP" show). There is no way to reach them. The Final Acquire picker is not visible at all. | `matrix-sor-390-mid.png`, `matrix-record-390.png` | On phones, show each line as a one-line liner (like the Technical sheet's `LinerList`), with the part's figures and picker under it. | #1327 |
| UB2 | P1 | S0 Evaluation window, "No SOR" | 390 | The note "Lines were pulled from the sale order in Odoo…" is squeezed into a column one word wide, about 190px tall, by the two buttons beside it. | `matrix-record-390.png`; `src/components/costing/desk/CostingDesk.jsx:179-196` | Let the note take the full row on phones and put the two buttons on the next line. | #1327 |
| UB3 | P1 | S0 Evaluation list | 390 | Every "No SOR" card looks the same: the SO number and project are hidden on phones, so five cards read "No SOR, Final offer —". You cannot tell which one to open. | `matrix-list-390.png`; `src/pages/costing-matrix/index.jsx:48-50` (`so` and `project` set to `phone: "hide"`) | Show the SO number on the phone card (as the title when there is no SOR). | #1326 |
| UB4 | P2 | Technical sheet | 768 | The table is wider than the window (896 > 694px), so the Verdict and Remark column, the one the page is for, starts off-screen. It only shows if you scroll the table sideways. | `tech-record-768.png`; `src/components/technical/TechnicalSheet.jsx:143-144` (`md:min-w-[56rem]`) | Use the phone liner list up to `lg`, or drop the fixed min width so the columns wrap. | #1328 |
| UB5 | P2 | Technical sheet | 390 | Each product name is cut to about 20 characters ("1.1 · [ZFMH-JXPY (DR…") while "Asks for" and "We offer" wrap to three lines below it. The name is what you judge. | `tech-record-390.png` | Let the product name wrap to two lines like the other lines in the liner. | #1328 |
| UB6 | P3 | S0 Evaluation window, lines table | 768 | Columns are uneven: "In the offer total" wraps to two lines, and there is a wide empty gap between the picker and the Margin column. | `matrix-sor-768-mid.png` | Tighten the column widths in the lines table. | — |
| UB7 | P3 | S0 Evaluation window, step cards | 1366 | The five step cards cut their second line ("Management · 12 of 12 l…", "Technical · not approve…"). | `matrix-sor-1366.png` | Allow two lines, or shorten by dropping the role on narrow cards. | — |
| UB8 | P3 | S0 Evaluation window, header | 390 | The title wraps to three lines and pushes People and Overview to the side; the "The deal" card then stacks every figure, so the first screen shows no lines at all. | `matrix-sor-390.png` | Put People and Overview under the title on phones. | — |

## What already looks right

- No page scrolls sideways at any width (`scrollWidth` = `clientWidth` on all 12 checks).
- Filter chips (36px), search, the pager and the table header match the other lists (FilterBar, TablePager, `table`).
- The page main action ("New evaluation from an S0") is the red default button, like every other page.
- Both windows use ModalShell `size="record"` with crumbs, like the Purchase Request and IPAS records.
- The Technical sheet already turns into a liner list on phones, and the Technical list uses StatusBadge for Stage and State.
- At 1366 the Costing Desk with the Bid decision rail reads well.

## Decisions for the user

- None needed for the P1/P2 tickets. UB1 (liners for the lines table on phones) follows the "detail panes as one-line liners" rule already agreed.
