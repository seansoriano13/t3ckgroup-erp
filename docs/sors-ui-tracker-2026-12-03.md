# SORS UI tracker (2026-12-03)

A UI sweep of the SORS module on staging (`https://t3ckgroup-erp-staging.vercel.app`; `origin/staging` was at `3fe68747`, the live bundle was not matched to that commit). It checks whether the screens look the same as the rest of the app (DESIGN.md) and whether any layout breaks. It does not test business rules. Nothing was fixed. Spec: #1471.

**What was checked**

- SOR Register (`/sors`): all six views (My work, List, Board, Overview, Archived, Deleted), the Filters popover, the no-results state, and Overview's other displays on a phone.
- The Register SOR form (opened, not saved).
- The SOR window, opened on SOR-260: Summary, This stage, Products, PMS, History, Commission and Notes, in the shipped layout (H).
- A Sales Flow version page (`/flow-versions/:id`).
- `/my-sors` and `/crm` only redirect (read in code).
- Widths 390 (phone), 768 (tablet) and 1366 (laptop band, so rem sizes read about 6% smaller). Dark mode at 1366 on List, Board, Overview, Deleted and the SOR Summary; only List and the Summary were looked at by eye. Dark was switched on by script, not by the Theme setting.
- Logins: `101@staging` (Super Admin) for everything; `dani@staging` (sales) on My work, Overview and List at 390 and 1366. Dani sees the same layout.
- Measured by script: control heights, text sizes, sideways overflow, tap targets. Scripts and screenshots: `scratch/sors-ui-2026-12-03/` (not committed; screenshots in `shots/`).

**Second pass, same day** (test SORs made on staging: SOR-271 archived, SOR-272 Closed Lost, SOR-273 on a restricted Stage; all named "ZZ UI sweep")

- Register SOR after picking the Project Sale Type, its error messages, and a product line.
- The Edit SOR form, the More actions menu, Mark as Lost and Delete SOR at all three widths. The Board's Move dialog at 1366 by eye. Archive has no dialog: it happens at once.
- Archived with one row, and a Closed Lost SOR.
- The SOR seen as a participant and as someone with no access (`jade@staging`), locked (`ayla@staging`), and as a Deal Owner shut out of a restricted Stage (`dani@staging`). Quick View as `101@staging` and `jade@staging`.
- Error states, by blocking the SOR reads in the test browser. My work and Overview showed their error with Retry. List, Archived, Deleted and the SOR window were still loading after 16 seconds (the app retries), so their error screens were not seen.

**Not covered**

- The extra fields of Sale Types other than Project, and Delete forever.
- The Move dialog for a Return or a blocked move.
- The error screens of List, Archived, Deleted and the SOR window (see above).
- The layout preview bar and layouts A to G and I: staging only, not in production.
- Commission Dashboard (`/sors/commission`, swept 2026-12-02) and Flow Canvas (Super Admin sweep).

Severity: **P1** broken at some width (cut off, unreachable, unreadable), **P2** clearly different from the house style or a bad layout, **P3** polish.

Known app-wide items seen again and not logged again (`docs/ui-consistency-tracker-2026-11-11.md`): A6 (Overview's own 24px display toggle), A8 (46px selects in Register SOR), A10 (9 and 10px text in badges and avatars), B3 (small phone tap targets), C1 (the "OPP" badge on Register SOR), C3 (the active Overview toggle icon is red).

## Summary

| Section | P1 | P2 | P3 | Total |
|---|---|---|---|---|
| A. Not the same | 0 | 6 | 4 | 10 |
| B. Bad layout | 5 | 16 | 2 | 23 |
| **Total** | **5** | **22** | **6** | **33** |

The worst, all on a phone: **B1** the List shows no Status, **B2** the SOR Summary is wider than the screen, **B3** prices overlap in Products, **B4** History hides the Stage names, and **B19** Quick View has no way to open the full SOR.

## A. Not the same

| ID | Sev | Screen | What differs | Should be (DESIGN.md or sibling) | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| A1 | P2 | List, Board, SOR window | SOR numbers are red in List, on Board cards and in the window header. The Sales Reference is red in Key facts but black in the header. My work and Deleted show SOR numbers in black. Products' "Refresh" is red too. | The One Red Object Rule: red is for actions with consequences. Figures are mono in ink, as in My work. | `list-1366.png`, `sor-top-1366.png`, `mywork-1366.png`; `pages/sors/index.jsx:1222`, `OpportunityBoard.jsx:634`, `SorModalHeader.jsx:348`, `summary/shared.jsx:61,210`, `DetailsTab.jsx:220,660`, `ItemsTab.jsx:113,230` | Use ink for references and the neutral link style for Refresh. | #1479 |
| A2 | P2 | List, Overview, Archived | Empty states sit in a big bordered box with an icon tile. My work, on the same page, uses the plain one. | DESIGN.md "Empty state": muted icon, title, one line, no box. | `empty-390.png`, `archived-390.png`, `dani-Overview-1366.png` vs `dani-first-390.png` | Use the shared `EmptyState`. Keep the words. | #1475 |
| A3 | P2 | List, Board | The toolbar builds its own search box and Filters popover. My work, on the same page, uses the shared filter bar with inline chips and Save as default. Inside the popover the fields are 46px and the toggles 36px. | DESIGN.md "Filter bar": FilterBar is the only filter surface. | `filters-1366.png` vs `mywork-1366.png`; `pages/sors/index.jsx:760-1040` | Move the toolbar to FilterBar with the same filters. | #1474 |
| A4 | P2 | View switch, phone | The six views shrink to six icons with no words. Nothing on screen says which view is open. | The Activity Log turns its tabs into one named picker on a phone. | `list-390.png`, `deleted-390.png` | Show the view's name on a phone, the way the Activity Log does. | #1474 |
| A5 | P2 | SOR window: header, This stage, History | Status words sit in filled colour blocks: "BLOCKED: 1", "0 OF 1", "ALL MET", "1 UNMET", "1 SKIPPED". Products, in the same window, uses outlined badges. | StatusBadge is the only status pill. | `sor-history-1366.png` vs `sor-products-1366.png`; `JourneyTab.jsx:354-472` | Use `StatusBadge` with the same words and tones. | #1477 |
| A6 | P3 | List, Deleted | List dates read "Nov 10, '26" and Deleted reads "Oct 30, 2026, 10:35 AM" on two lines. The Purchasing lists read "Nov 10". | `utils/listDates.js`: "Oct 22", with the year only when it is not this year. | `list-1366.png`, `deleted-1366.png` | Use the shared list date. Keep the full date and time in the tooltip. | #1472 |
| A7 | P3 | SOR window, Summary | The heading says "22 days" while the chart beside it says "23 days" for the same Stage. | One number. | `sor-top-1366.png`; `useDigest.js` rounds down, `SummaryCharts.jsx:95` rounds to nearest | Use `daysSince`'s rounding in both. | #1476 |
| A8 | P2 | Edit SOR, Mark as Lost | Edit has no red asterisks, while Register marks Lead Source, Company, Contact Person, Project and Deal Owner. With "Other", the Lost note says "(required)" in words only. | Every required field gets a red asterisk. | `dlg-edit-1366.png`, `dlg-lost-other-1366.png`, `reg2-a-1366.png` | Add `RequiredMark` to the fields Edit already requires. | #1481 |
| A9 | P3 | Delete SOR | The question comes as a toast at the top with uppercase pill buttons. The other SOR dialogs are centred with normal buttons. | The shared `ConfirmDialog`. | `dlg-delete-1366.png`, `dlg-delete-390.png`; `SorModalHeader.jsx:516` | Use `ConfirmDialog`, same words. | #1481 |
| A10 | P3 | Edit SOR, locked view | Raw dates: "2026-12-03" in Edit and "11/10/2026" in the locked view. | Dates as elsewhere ("Nov 10", or "November 10, 2026" in records). | `dlg-edit-1366.png`, `acc-locked-1366.png`; `LockedSorSlideOver.jsx:55` | Use the shared date helpers. | #1481 |

## B. Bad layout

| ID | Sev | Screen | Width | Problem | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| B1 | P1 | List | 390 | The Status badge, with its Blocked mark, is off the screen on every card. The cards keep the desktop table's minimum width: 976px inside a 355px frame, so the badge starts at x = 777. | `list-390.png`; measured cell 777-1010; `style={{ minWidth }}` on the `Table` in `pages/sors/index.jsx` | Apply the minimum width only from 768px up. | #1472 |
| B2 | P1 | SOR window, Summary | 390 | The page below the figures is 570px wide. "Go", the money amounts, the day counts, half of Key facts and "Open notes" are cut off until you scroll sideways. | `sor-top-390.png`, `sor-s2-390.png`, `sor-s4-390.png`; scroller 390 / 570; `summary/SummaryLayout.jsx:24` | Let the single column shrink (`minmax(0,1fr)` / `min-w-0`), and give the Stage chart narrower side columns on a phone (`SummaryCharts.jsx:97,118`). | #1476 |
| B3 | P1 | SOR window, Products | 390 | Unit Price prints over Line Total, product names stop at about 12 letters, and the Product Line Total is cut at the edge. | `sor-products-390.png`; a fixed 12-column grid in `ItemsTab.jsx:237,254,286` | On a phone, put the name on its own line and quantity, price and total on the line below. | #1477 |
| B4 | P1 | SOR window, History | 390 | Every earlier Stage row loses its Stage name. Only dates show, and the result pill runs past the card and the screen. | `sor-history-390.png`; scroller 390 / 510; `JourneyTab.jsx:438-477` (the name shrinks to nothing, everything else is fixed) | On a phone, put the Stage name on the first line and the dates and pill on the second. | #1477 |
| B5 | P2 | Deleted and Archived | 390, 768 | The table does not fold into cards. Restore and Delete forever are off to the right (1,123px table in a 355px frame), and Company wraps to 7 lines. | `deleted-390.png`, `deleted-768.png`, `arch-rows-390.png` (915px table in 355; 859 in 632 at 768); no `stackOnPhone` in `DeletedOpportunitiesView.jsx:147` and `ArchivedOpportunitiesView.jsx:102` | Use `stackOnPhone`, keep the row buttons on the card, and cut Company to one line with a tooltip. | #1473 |
| B6 | P2 | My work | 390, 768 | The table does not fold into cards. "Your move", the column people come for, is off screen on a phone; "Now on" and "Waiting" are off screen on a tablet. | `mywork-390.png`, `mywork-768.png`; 860px table in 355 / 632; `MySorsTable.jsx:200` | Use `stackOnPhone` with SOR as the title, Now on as the badge and Your move as a line. Let it fit at 768. | #1473 |
| B7 | P2 | List | 768, 1366 | The column headings scroll away on a 25-row page. | `list-scrolled-1366.png`; after scrolling, the heading sat 238px above the top of the window at 1366 and 102px at 768 | Make the headings stick, the way the Activity Log does (`ActivityLogParts.jsx`). Same for My work and Deleted, which use the same kind of table (not measured there). | #1472, #1473 |
| B8 | P2 | Overview | all | The cards sit in a 500px box with its own scrollbar. At 768 and 1366 the box cuts cards in half with empty page under it; on a phone it makes a scroll inside a scroll. | `overview-768.png`, `overview-1366.png`; 500 / 1120 at 1366; `sor/EmployeeOpportunityMatrix.jsx:280` | Let the page scroll on `/sors`. The Dashboard (`pages/index.jsx`) uses the same panel; keep its height there. | #1475 |
| B9 | P2 | Register SOR | all | "The fields below depend on the Sale Type you choose." is printed across the bottom border of the card above. The Product List heading touches the card above it, and "Fetch from Odoo" sits against the card's corner. | `register-390.png`, `register-end-390.png`, `register-1366.png`; `OpportunityFormModal.jsx:560` (`-mt-2`) | Remove the negative margin and use one gap between sections. | #1478 |
| B10 | P2 | List and Board Filters | 390 | Three filters share one row, so their words are cut: "Any R…", "All S…", "All St…", "All Ty…". You cannot tell which filter is which. | `filters-390.png` | One or two per row on a phone. FilterBar (A3) should settle this. | #1474 |
| B11 | P2 | SOR window header | 390 | The header and section row take the first 320px of an 844px screen (38%) and stay there while you scroll. "Can't move on" is said twice. | `sor-top-390.png`; the section row ends at y = 320 | On a phone, use the one-line Stage control the 1366 header already has. Keep every action. | #1476 |
| B12 | P2 | List, Status column | 768, 1366 | When the Stage name is long, the red Blocked mark is cut to a sliver (SOR-260), so a blocked SOR looks fine. | `list-1366.png`, `list-768.png`, first row | Let the Stage badge shrink first and always keep the mark whole. | #1472 |
| B13 | P2 | SOR window, Summary figures | 768 | Expected Value is cut off with "…" (a seven-digit amount does not fit). | `sor-top-768.png`; `DigestSummary.jsx:73` (five columns from 640px) | Use fewer columns at tablet width so the amount fits. | #1476 |
| B14 | P2 | SOR window, PMS | 390, 1366 | At 1366, "Open on its own page" and BETA touch the Print and Open S0 Evaluation buttons. At 390 one IPAS line does not wrap, so the tab scrolls sideways. | `sor-pms-1366.png`, `sor-pms-390.png`; button 41-452, scroller 390 / 452; `PmsTab.jsx:16` | Give the two header lines a gap, and let the IPAS line wrap. | #1477 |
| B15 | P3 | SOR window | all | A grey shadow shows down the right edge while Notes is closed. | `sor-top-1366.png`, `sor-thisstage-390.png`; `summary/NotesDrawer.jsx:25` | Only draw the drawer's shadow while it is open. | #1476 |
| B16 | P2 | Register SOR, Product List | 390 | Qty, Unit Price, Total and the remove button are out of sight. The row is 600px wide in a 348px frame with no hint that it scrolls. | `reg2-item-390.png`; measured 348 / 600 | Stack the row on a phone. | #1478 |
| B17 | P2 | Edit SOR, Sales Division | all | The value is cut by its button: "S" at 390, "SSP — S" at 768, "SSP — Single Salesp" at 1366. At 390 the button also leaves its card. | `dlg-edit-s1-390.png`, `dlg-edit-768.png`, `dlg-edit-1366.png`; `DetailsTab.jsx:509` | Put the button on its own line when there is no room. | #1481 |
| B18 | P2 | Edit SOR, title | 390 | The title field is about 225px wide, so the name is cut while there is free space beside it. | `dlg-edit-390.png` | Let it span the window. | #1481 |
| B19 | P1 | Quick View | 390 | There is no "View Full Details" button, so a person on a phone cannot get from Quick View to the SOR. | `acc-quick101-390.png` vs `acc-quick101-1366.png`; `ui/SlideOver.jsx:104` (`max-md:hidden`, from #1009) | Show it for Quick View on a phone. Keep the Approval Center as it is. | #1482 |
| B20 | P2 | SOR window header | all | A green "CLEAR TO MOVE" shows on a Closed Lost SOR, and on a restricted Stage where the next line says it cannot be moved. | `sor-lost-1366.png`, `acc-restricted-1366.png`; `SorModalHeader.jsx:244,331` | Show it only when the viewer can move the SOR. | #1476 |
| B21 | P3 | Closed Lost SOR, Stage strip | 390 | The strip stops at Project Delivery and Collection; Closed Lost, the Stage it is on, is out of sight. | `sor-lost-390.png` | Scroll the strip to the current Stage. | #1476 |
| B22 | P2 | Mark as Lost (shared Dialog) | 390, 1366 | The Close button is covered by the sticky title bar: it is not visible, and a tap on its spot hits the title. Cancel still works. Other dialogs with the same header are likely the same (not checked). | `dlg-lost-390.png`, `dlg-lost-1366.png`; `elementFromPoint` on the button's centre returns the title at 390; `ui/dialog.jsx:72` | Lift Close above the header in the shared Dialog. | #1482 |
| B23 | P2 | Deleted, Archived | all | Code only: neither view has an error state, so a failed load cannot say so or offer Retry. | `DeletedOpportunitiesView.jsx`, `ArchivedOpportunitiesView.jsx` have no `QueryError` | Use `QueryError` like List and Overview. | #1483 |

## What already looks right

- No screen makes the whole page scroll sideways at any width.
- At 1366 the List, Board and SOR window are clear and dense, with one red main action.
- The Register SOR form marks its required fields with a red asterisk, scrolls inside the dialog, and keeps its footer in view.
- The Board shows one Stage at a time on a phone, with a Stage picker.
- The locked, no-access and participant views fit every width and say plainly why the person sees what they see.
- The Register form's error messages sit under their fields in red, and the Move dialog is clear.
- Dark mode reads well on the List and the SOR Summary.
- The Sales Flow version page has its "best on desktop" notice, and its zoom buttons are all reachable.

## Decisions for the user

None of these is in a ticket.

- **D1. The totals above the Board.** With one Sales Flow picked, the totals still count every SOR. This may be meant. If the totals follow the picked flow, they match the columns below. If they stay, they show the whole register.
- **D2. The word "opportunity".** Two empty states still say it ("hiding every opportunity", "once opportunities have a deal owner"). CONTEXT.md says SOR. Changing it is a copy change, so it needs your yes.
- **D3. "Archived" in the Delete question.** Deleting an SOR says "The record is archived, not erased", but Archive is now its own action with its own view. If the words change (for example "moved to Deleted, not erased"), people will not look for it in Archived. If they stay, the two can be mixed up.
