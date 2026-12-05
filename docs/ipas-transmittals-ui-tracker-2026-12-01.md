# IPAS, Transmittals and Packing Lists: UI tracker (2026-12-01)

A UI pass over the IPAS, Transmittal and Packing List screens on staging (commit `af827a55`).
Nothing was fixed. This file only lists what was found. Spec: #1375 (tickets #1376–#1382).

**How it was checked**

- Screens: IPAS list, Transmittals list, Packing Lists list, IPAS record (Order-Draft and Ordered), IPAS sections 1, 2, 3 and 6 open, IPAS section 1 in edit mode, IPAS Status menu, Transmittal record and an open line, Packing List record, New Packing List dialog, Raise a Transmittal (refused state), empty tab and no-results states, IPAS Sign-offs and Transmittal Check by (Approval Center).
- Widths: 390 x 844 (phone), 768 x 1024 (tablet), 1366 x 800 (laptop band, 15px root). Dark mode once on the IPAS list, IPAS record and Transmittal record.
- Measured by script: control heights, text sizes, corner radius, sideways overflow, tap targets under 40px on phone, text under 12px, and which element is on top of a button.
- Logins: `101@staging` (Super Admin) for everything; `101@demo` (IPAS approval list) and `jen@demo` (Transmittal Check by list) for the two approval pages.
- Screenshots and scripts: `scratch/ipas-transmittals-ui-2026-12-01/` (git-ignored, local only).

**Not covered:** Raise a Transmittal form itself (101 is not on a raising list, so only the refusal shows), the Raise IPAS flow, IPAS sections 4 and 5 open, the Preview / print view, the Packing List box editor, the IPAS settings tab (lives in Settings), Return / sign dialogs (no data change allowed), tablet width for records and dialogs, and dark mode on phone.

Severity: **P1** broken at some width, **P2** clearly different from the house style or a bad layout, **P3** polish.

Known app-wide items seen again and not re-logged: **A1** (New Packing List is the small 28px main action), **A3** (Approval Center has its own toolbar), **A10** (the 9px "P" badge and `Esc` key hint in ModalShell), **B3** (small tap targets in general).

---

## Summary

| Sev | A. Not the same | B. Bad layout | Total |
|---|---|---|---|
| P1 | 0 | 1 | 1 |
| P2 | 5 | 4 | 9 |
| P3 | 4 | 4 | 8 |
| **Total** | **9** | **9** | **18** |

---

## A. Not the same

| ID | Sev | Screen | What differs | Should be | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| A1 | P2 | IPAS record header | Buttons in one record come in 6 heights: 13, 16, 23, 26, 28 and 30px at 1366 (14 to 32px at 390). "Move to Delivered" and "Add remark" are 23px; the Status pill is 30px; Preview / More are 26px. | Two sizes at most (DESIGN.md Buttons: 32px default, 28px sm). | `ipO-1366` measure; `shots/ipO-1366-a.png` | Use the default or `sm` Button for the inline actions; same height as the property pills. | #1379 |
| A2 | P3 | IPAS record header | The Status pill is a grey filled box with smaller text; the pills beside it (Entity, Priority, Source, Purpose, SOR) are outlined. | PropertyPill look, with its dropdown arrow. | `shots/ipO-1366-a.png` | Render Status as a PropertyPill with the menu. | #1379 |
| A3 | P2 | Transmittal and Packing List records vs IPAS record | Transmittal and Packing List put the "Next move" button above the property pills; IPAS puts the pills first and "Your move" below the remark. Same RecordWithRail, two orders. | One order on every record (sibling rule). | `shots/tr3-1366-a.png` vs `shots/ipO-1366-a.png` | Pick one place for the rail button in RecordWithRail and use it on all three records. | #1378 |
| A4 | P2 | Record section headings | IPAS "Sections" is 15px / 600; Transmittal "Lines · 7" and Packing List "Boxes · 1" are 15px / 900. | One section heading style (DESIGN.md Headline / Title). | `ipO-1366-info.hx`, `tr3-1366-info.hx`, `pl-1366-info.hx` | Use one heading component for record sections. | #1378 |
| A5 | P2 | IPAS edit form | The "Needed" tag beside a required label is 9px text. | 11px floor (`text-label`). | `ipD-sec1-edit-390` tiny list; `src/components/ipas/record/FormFields.jsx:17` | Set the tag to `text-label`. | #1381 |
| A6 | P2 | New Packing List dialog | "Find an SOR" is required (a Packing List is for one SOR; Make stays off until one is picked) but shows no red asterisk. Only the other field says "(Optional)". | Every required field gets the red `RequiredMark`. | `shots/plnew-1366.png`; 0 asterisks found; `src/pages/purchasing/packing-lists/index.jsx:116` | Add `RequiredMark` to the SOR picker label. | #1381 |
| A7 | P3 | IPAS list toolbar | The Columns button is a grey filled, raised control with a count chip; the Export button beside it is outlined. | Toolbar buttons share one look (FilterBar). | `shots/ipas-1366.png` | Give ColumnsMenu the outline toolbar button look. | #1377 |
| A8 | P3 | Phone top bar | On the IPAS list the bar says "IPAS"; on Transmittals and Packing Lists it says "Purchasing". | The page's own name, as on IPAS. | `shots/ipas-390.png`, `shots/tr-390.png`, `shots/pl-390.png` | Give both pages their own top bar title. | #1382 |
| A9 | P3 | Every record window | The first header button (Preview, More or Copy link) opens with the heavy dark focus ring, even when opened by mouse. | Focus ring only for keyboard focus (`focus-visible`). | `shots/ipO-1366-a.png`, `shots/tr3-1366-a.png`, `shots/ipO-390-a.png` | Send first focus to the window itself, or show the ring only on keyboard focus. | #1378 |

## B. Bad layout

| ID | Sev | Screen | Width | Problem | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| B1 | P1 | IPAS record, a section in edit mode | 390 | The sticky edit bar (Next empty / Done / Save all) sits under the sticky "Your move" bottom bar. At every scroll point but the very end, a tap on Save all lands on the "Your move" bar. | `elementFromPoint` on Save all (y 791) hits "Your move · Your turn…"; `shots/ipD-sec1-edit-390.png`, `shots/ipD-sec1-edit-390-scroll0.5.png` | While a section is in edit mode, hide the phone rail bar, or stack the edit bar above it. | #1376 |
| B2 | P2 | IPAS list toolbar | 1366, 768 | At 1366 the Columns and Export buttons drop to a second line under the search, with empty space beside them. At 768 the toolbar stacks into four rows on the right half of the page beside the tabs (about 170px tall). Transmittals and Packing Lists fit on one line. | `shots/ipas-1366.png`, `shots/ipas-768.png` | Let the toolbar take a full row under the tabs below ~1440px, or fold the two status dropdowns into Filters at tablet width. | #1377 |
| B3 | P2 | IPAS list toolbar | 390 | The search box is squeezed to 100px ("Search I…") because Filters, Columns and Export share its row. The Columns picker shows on phone though the phone list is cards, not columns. | measure `36x100 Search IPAS…`; `shots/ipas-390.png` | Hide Columns below `sm` and let search take the row, like Transmittals (197px) and Packing Lists (313px). | #1377 |
| B4 | P2 | IPAS sections 3 Costs and 6 Sign-offs | all | Bordered tables (Freight and charges, Landed Cost) and a bordered sign-off list sit inside the expanded section row, inside the bordered Sections card: three borders deep. At 390 the Freight table cuts off its File column and "Spread over the lines" wraps onto 3 lines. | `shots/ipO-1366-0.35.png`, `shots/ipO-sec6-1366.png`, `shots/ipO-390-0.35.png` | Show the charges and sign-offs as liner rows (one line each) on phone; drop the inner card border on desktop. Landed Cost stays a table on desktop only. | #1380 |
| B5 | P2 | IPAS, Transmittal and Packing List records | 390 | The property pill row runs off the right edge ("Source", "Compan…" cut) with no fade or hint that it scrolls. | `shots/ipO-390-a.png`, `shots/tr3-390-a.png` | Let the pills wrap on phone, or add the fade cue. | #1378 |
| B6 | P3 | IPAS, Transmittals, Packing Lists list tabs | 390 | The last tab ("All 37", "All 10", "All 5") is cut at the right edge with no hint. Same pattern as known B5 on Retail. | `shots/ipas-390.png`, `shots/tr-390.png`, `shots/pl-390.png` | Add the fade cue to the scrolling tab row. | #1382 |
| B7 | P3 | IPAS list, Payment status column | 768 | "37.1% paid · 62.9% left" wraps onto 3 lines and is cut by the next column. | `shots/ipas-768.png` | Keep the bar and put "left" on the hover, or give the column a min width. | #1382 |
| B8 | P3 | IPAS record | 1366 | The lone "Your move" button sits in its own band between the remark line and the money card, with about 30px of empty space above and below. | `shots/ipO-1366-a.png` | Put the rail button on the pill row (see A3). | #1379 |
| B9 | P3 | "You don't have access" page (both approval routes) | 390 | "Go to the Dashboard" is a 20px tall text link. | measure `20x140 Go to the Dashboard`; `shots/apIpas-390.png` | Use a Button (32px, 40px tap area on phone). | #1382 |

---

## What already looks right

- No screen scrolls sideways at 390, 768 or 1366. Wide tables scroll inside their own box.
- Lists use the shared 36px FilterBar search and Filters (34px in the laptop band), 28px pill tabs, and StatusBadge pills.
- Lists turn into tidy cards on phone, with uppercase key labels.
- The IPAS edit form shows red asterisks on every required field it has (5 found) and a clear "Needed" tag.
- The Transmittal line detail opens as one-line liners (Line, PO, SOR, Warehouse), not a table.
- The IPAS Status menu is clean, shows "Current", and links to "What do these mean?".
- Dark mode reads well on the IPAS list and both records.
- Empty states have an icon, a title and one plain sentence.

## Decisions for the user

1. **Rail button place (A3, B8).** Above the pills (Transmittal, Packing List) or below them (IPAS)? Above gives the next step first; below keeps the facts first.
2. **Charges on phone (B4).** Liner rows (one line per charge, amount on the right) or keep the table and let it scroll sideways? Liners match the house rule; the table keeps the same columns as desktop.
