# Retail UI sweep tracker — 2026-12-02

**What was checked:** the Retail page (`/retail`) on staging, commit `179e804c` (origin/staging): header and range control (pills, phone Range select, Custom dates), filter line and Filters sheet, Order Income headline and stats, Monthly Order Income chart, Marketplace breakdown, Orders by month (opened), Missing / Suspect income (opened), and the "no access" empty state.

**Widths:** 390, 768, 1366 (plus tall full-page shots at each). Dark mode once at 1366.

**Logins:** `101@staging` (Super Admin, sees everything); `geane@staging` (HR, no Retail access: sees the empty state).

**Scripts and screenshots:** `scratch/retail-ui-2026-12-02/` (git-ignored). Shots are in `shots/`, raw numbers in `r1.txt` and `r2.txt`.

Retail is a read-only report. The review queue is hidden on purpose; it is not a finding.

**Not covered:** the loading and "could not load" states (code only, not forced on staging); the arrival flash on new orders; a Marketplace Order ID search with results; the "From is after To" warning; a salesperson with Retail access but not Super Admin (same layout expected).

## Severity

- **P1** broken at some width (overflow, cut off, unreadable).
- **P2** clearly different from the house style, or a bad layout.
- **P3** polish.

## Summary

| Section | P1 | P2 | P3 | Total |
|---|---|---|---|---|
| A. Not the same | 0 | 3 | 2 | 5 |
| B. Bad layout | 1 | 3 | 2 | 6 |
| **Total** | **1** | **6** | **4** | **11** |

## A. Not the same

| ID | Sev | Screen | What differs | Should be | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| A1 | P2 | Marketplace breakdown, Orders by month, Missing / Suspect income | The three cards use `rounded-2xl` (21.6px corner; 20.25px at 1366). | DESIGN.md Shapes: cards use `xl` (16.8px). | `r2.txt` cards-390/768/1366; `MarketplaceBreakdown.jsx`, `OrdersByMonth.jsx`, `IncomeChaseList.jsx` | Use the Card corner (`rounded-xl`). | #1413 |
| A2 | P2 | Header range control | Three control heights in one header: Custom dates 40px, phone Range select 46px, filter chips 36px; at 768 the pill track is 36px. | One height, as the filter line beside it. | `r2.txt` custom-768 / custom-390; `shots/custom-768.png`, `shots/custom-390.png` | Give the date inputs and the phone Range select the filter line's height. | #1411 |
| A3 | P3 | Filter line | "All Statuses" shows inline at 768 but is folded into Filters at 1366, so the same line has different chips on a bigger screen. | The same chips at every width above phone. | `r1.txt` page-768 vs page-1366 heights; `shots/dark-1366.png` | Check FilterBar's overflow rule for Retail; keep the chips stable. | #1413 |
| A4 | P3 | Orders by month rows | The Marketplace name is a hand-built pill (`span` with border, 12px bold). | The shared Badge / StatusBadge look. | `OrdersByMonth.jsx` (code); `shots/retail-open-1366.png` | Use the shared badge component, same words. | #1413 |
| A5 | P2 | Marketplace breakdown at 390 | The table scrolls sideways (355 of 878px shown) while the order tables below stack into cards on a phone. | Same as its sibling tables: `stackOnPhone`. | `r1.txt` page-390 scrollers `355/878`; `shots/tall-open-390.png` | Use `stackOnPhone` with Marketplace as title. | #1413 |

## B. Bad layout

| ID | Sev | Screen | Width | Problem | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| B1 | P1 | Orders by month rows | 390 | The longest month total runs into the right edge and loses its last pixels; the row has no room to wrap. | `r2.txt` rows-390: total right 374 > row 373, scrollWidth 355 > 353; `shots/retail-open-390.png` | Let the row wrap (total on its own line under the month), or drop the order count to a second line on phones. | #1410 |
| B2 | P2 | Order Income headline | 1366 | The figure column is fixed at 18rem, so its lines wrap ("Order Income ÷ OK orders", "Suspect income … Order Amount") while the chart beside it has a wide empty band. | `shots/dark-1366.png`; `RetailHeadline.jsx` `lg:grid-cols-[minmax(0,18rem)_…]` | Widen the figure column (for example 22–24rem) so the notes fit on one line. | #1412 |
| B3 | P2 | Order cards on a phone (opened month or salesperson) | 390 | The Marketplace Order ID and its "Same Marketplace Order ID as …" note are squeezed into a thin column beside the label. | `shots/tall-open-390.png` | Put the label above the value in the stacked card, or let the note span the card. | #1410 |
| B4 | P2 | Custom range | 768, 390 | The two date boxes sit on their own line above the range control, not next to it. | `shots/custom-768.png`, `shots/custom-390.png` | Keep dates and range on one line at 768; on a phone put the dates under the Range select. | #1411 |
| B5 | P3 | Headline stats | 768, 390 | Three stats in a two-column grid leave "This month" alone on a row. | `shots/retail-768.png` | Three columns from 768, or one column on phones. | #1412 |
| B6 | P3 | Opened order tables | 768 | They scroll sideways (600 of 1008px) with no edge fade; Marketplace breakdown has one. | `r1.txt` open-768 scrollers | Pass `scrollCue` to `RetailOrderTable`. | #1410 |

**Known, not re-logged:** A2 (search box 36px), A8 (46px select in the Filters sheet), A10 (10–11px chart axis and table heads), B3 (tap targets: "Open in Odoo" 16px tall, Filters sheet "Done" 28px), B13 (Retail stat sizes) from `docs/ui-consistency-tracker-2026-11-11.md`. The old B5 (range tabs cut off on a phone) is fixed: phones now get a Range select.

## What already looks right

- No sideways page scroll at any width (`docOverflow` 0).
- The phone filter line folds into search + Filters, and the Filters sheet is tidy.
- Dark mode reads well; chart colours flip correctly.
- The "no access" empty state uses the shared EmptyState and reads well at 390 and 1366.
- Income status uses StatusBadge.

## Decisions for the user

- B1: on a phone, should the month total sit on a second line, or should the order count move there? Either fixes the cut.
