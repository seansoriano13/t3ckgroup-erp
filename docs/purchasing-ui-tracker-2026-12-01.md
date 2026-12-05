# Purchasing: UI sweep tracker (2026-12-01)

**What was checked:** the Purchase Requests list (`/purchasing`), a Purchase Request window (`?open=pr:…`), the Canvasses list (`/purchasing/canvasses`), a Canvass window (the Canvass grid over its request), the Purchasing Dashboard (`/purchasing/dashboard`) and its SOR panel, the Packing Lists list and a Packing List window, and the New Purchase Request and New Packing List dialogs (opened, then closed without saving). `/purchasing/order-monitoring` now sends you to the Dashboard.
**Where:** staging, at `origin/staging` 5b947e21.
**Widths:** 390 (phone), 768 (tablet), 1366 (laptop band). Dark mode once at 1366 for the requests list, request window, Dashboard and Packing List window.
**Login:** `101@staging` (Super Admin). Read-only: nothing was created or changed.
**Screenshots:** `scratch/purchasing-ui-2026-12-01/shots/` (`<screen>-<width>.png`, `dark-<screen>.png`). Measuring scripts are in the same folder (git-ignored).

**Spec:** #1351. **Not covered:** IPAS and Transmittals (another sweep covers them); the PMS page (`/purchasing/pms/:id`, reached from an SOR); a plain employee's view (a requester without Purchasing access); the Deleted requests, Members, Chat, Add a supplier, Add a box and box contents dialogs; empty and error states (staging has rows on every list); business rules (the E2E sweep #1307 covers those, not repeated here).

**Severity:** **P1** broken at some width (cut off, unreachable, unreadable). **P2** clearly different from the house style, or a bad layout. **P3** polish.

## Summary

| | P1 | P2 | P3 | Total |
|---|---|---|---|---|
| A. Not the same | 0 | 3 | 3 | 6 |
| B. Bad layout | 1 | 7 | 3 | 11 |
| **Total** | **1** | **10** | **6** | **17** |

Known app-wide problems seen here, not logged again: A1 (the page main action is the small 28px button on Purchase Requests and Packing Lists), A8 (the Unit select is 46px beside 38px inputs in New Purchase Request), A10 (10px numbers in the Dashboard count circles and tab counts), B3 (sort headers 15px tall, Copy link and Close 30x30 on a phone).

## A. Not the same

| ID | Sev | Screen | What differs | Should be (DESIGN.md or sibling) | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| UA1 | P2 | Purchase Requests list | The "New Purchase Request" button is black. Every other page's main action is red (Packing Lists' "New Packing List" is red). | DESIGN.md Buttons, "Page main action": a plain Button straight in PageShell's `action` slot turns red. | `requests-390.png` vs `packing-390.png`; `src/pages/purchasing/index.jsx:364-375` wraps both buttons in a `div`, so the `[data-page-actions] > button` rule in `index.css:879` does not reach it. | Put the buttons straight in the action slot (or make the rule reach one level down), so the main action is red. | #1352 |
| UA2 | P2 | Purchase Request window, header | "Create a PO in Odoo" is underlined text next to two outlined buttons ("Open SOR", "More"). Its text is wider than its box (56px of content in 52px). | Its siblings in the same header: an outline Button with an icon. | `request-rec2-1366.png`; `src/components/ui/NewOdooPoLink.jsx` | Make it an outline Button (external link) like "Open SOR". | #1353 |
| UA3 | P2 | New Purchase Request, New Packing List | Required fields ("What is it for?", "Product", "Quantity", "Find an SOR") have no red asterisk; only the optional ones are marked "(optional)". | DESIGN.md FieldBox `required` / RequiredMark: every required field gets the red asterisk. | `new-request-1366.png`, `new-packing-1366.png`; `src/components/purchase-request/NewPurchaseRequestDialog.jsx:169-214` | Pass `required` to the FieldBoxes the dialog will not send without. | #1354 |
| UA4 | P3 | Every Purchasing record window | The window opens with a dark focus ring on the first header control ("Create a PO in Odoo", "More", or Copy link), so it looks pressed before anyone touches it. | DESIGN.md Buttons, "Focus": the ring is for keyboard focus. | `request-rec-1366.png`, `packing-rec-1366.png`, `canvass-rec2-1366.png`, `request-rec-390.png` | In ModalShell, put first focus on the window (or its title), not on a header button. | #1353 |
| UA5 | P3 | Dashboard SOR panel | "1 items" next to a stage with one item. | "1 item", like the row beside it ("1 item"). | `dash-panel-1366.png` (To purchase · 1 items) | Use the singular for 1. | #1355 |
| UA6 | P3 | Canvasses list (1366), Dashboard (390) | Search placeholders are cut off: "Search number, request, supplie", "Search SOR,". | Placeholder fits, like the Packing Lists search. | `canvasses-1366.png`, `dashboard-390.png` | Shorter placeholder, or let the box grow. | #1355, #1357 |

## B. Bad layout

| ID | Sev | Screen | Width | Problem | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| UB1 | P1 | Purchasing Dashboard | 1366 | The row of stage totals runs past the right edge of the page. "Value open" (the money totals) is cut to "Valu…" and cannot be reached; there is no scroll. | `dashboard-1366.png`; page `div.wrapper` scrollWidth 1395 > 1133; `StageChips.jsx:13` (`laptop:overflow-visible`) | Let the chips wrap, or put Value open on its own line under them. | #1355 |
| UB2 | P2 | Purchasing Dashboard | 768 | The stage totals turn into a big 2x3 stat grid, a third look (chips at 390 and 1366). Under it the table scrolls sideways: "PURCHASED (NOT" is cut and Next move and Deadline are off-screen. | `dashboard-768.png` | One look for the totals at every width (the chips). At tablet, hide or narrow the count columns so Next move stays on screen. | #1355 |
| UB3 | P2 | Purchasing Dashboard | 768, 1366 | The SOR column is cramped: names are cut to two lines with "…", while four count columns each hold one small circle with lots of empty space. | `dashboard-1366.png` ("CDO High Angle Rescu…") | Give the SOR column more width and the count columns less. | #1355 |
| UB4 | P2 | Purchasing Dashboard | 390 | The stage chips scroll sideways with no sign they do: 2 of 6 show, and Value open is out of sight. | `dashboard-390.png` | Add the fade cue at the edge, or wrap the chips. | #1355 |
| UB5 | P2 | Purchase Request window | 390 | The Requested Items table is wider than the window (369px in 355px). The fourth column is cut to "S" with no cue. | `request-rec-390.png`; `TABLE.w-full` 369 > 355 | Stack the item row on a phone (like the requests list does), or hide the extra columns. | #1356 |
| UB6 | P2 | Canvass window (grid) | 390 | The supplier column is cut at the right edge: "No hold or lead ti…", "Pick" half hidden, no cue that it scrolls. | `canvass-rec2-390.png` | Add the edge fade, or show one supplier per screen with a switcher. | #1357 |
| UB7 | P2 | Canvass window (grid) | 1366 | With one supplier, the grid leaves about 580px empty on the right, while line names wrap to three lines in a narrow column. | `canvass-rec2-1366.png` | Let the line column take the spare width when there are few suppliers. | #1357 |
| UB8 | P2 | Packing Lists list | 768 | A five-column table scrolls sideways and cuts the State column, while the Number column has lots of room. | `packing-768.png` | Fit the columns at 768 (narrower Number, or stack like the phone view). | #1358 |
| UB9 | P3 | Packing Lists list | 390 | The state tabs are cut at the right edge ("All 5") with no cue. | `packing-390.png` | Add the fade cue, or shorter tabs. | #1358 |
| UB10 | P3 | Packing List window | 390 | The property pills are cut at the right edge ("Boxes 1", Weight hidden) with no cue. | `packing-rec-390.png` | Wrap the pills on a phone. | #1358 |
| UB11 | P3 | Purchase Request window | 390 | "Requested Items" breaks onto two lines beside the Canvass and Ask for a product buttons. | `request-rec-390.png` | Put the buttons under the heading on a phone. | #1356 |

## What already looks right

- No page scrolls sideways at any width (`scrollWidth` = `clientWidth` on every screen).
- Dark mode holds on all four screens checked; StatusBadges and the red title word read well.
- The Dashboard's SOR panel is a clean slide-over at 1366 and a full sheet at 390, with Open SOR pinned at the bottom.
- The Purchase Requests list stacks into readable cards on a phone.
- The New Packing List and New Purchase Request dialogs use the ModalShell layout, with default-size footer buttons.

## Decisions for the user

- **Dashboard totals (UB1, UB2, UB4):** keep the chip row everywhere and let it wrap (taller header), or keep it on one line and move Value open to its own line. Either way the 768 stat grid goes.
- **Canvass grid on a phone (UB6):** a fade cue on the sideways scroll is the small fix; one supplier per screen with a switcher is a bigger change and needs a prototype first.
