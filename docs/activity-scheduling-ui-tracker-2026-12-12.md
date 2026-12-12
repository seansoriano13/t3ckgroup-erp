# Activity scheduling UI tracker (2026-12-12)

A second UI sweep of Activity scheduling on staging (`origin/staging` at `a8b4aef`, version 1.32.2): the Calendar page (Month, Gantt, phone agenda), its Filters, the day panel, My Activities, an entry's detail panel, the New Activity form with the new Repeat control and Save as template, the Approval Center's Activities queue, and Settings > Activities and Settings > Venues.

The first sweep (2026-12-01, spec #1331, tickets #1332 to #1337) is fixed. This pass looks again at those screens and at what came after it: repeating Activities (the Repeat control, the dates list, the repeat mark on entries), templates, and the Activities queue on the approval engine. It checks whether the screens look like the rest of the app (DESIGN.md and the shared components) and whether any layout is bad. It does not test business rules. Nothing was fixed in this pass. Spec: #1672, tickets #1673 to #1680.

**How it was checked**

- Widths 1352, 768 and 500, in a cloud browser. 1352 is the widest the window gave at a 1366 setting and sits in the laptop band (root 15px). 500 is the narrowest the browser allows; it is below `md`, so it shows the phone layout.
- Login: `IT Admin` (Super Admin) only.
- Data: the three `TEST pr1669 … (safe to delete)` repeating series on staging (monthly on the 18th, 20th and 21st; one pending HR) and the older "as" Meeting.
- Numbers come from screenshots and the code. No script measured the page this time.
- Screenshots: `activity-scheduling-ui-2026-12-12/` in the project files (not committed): `month-1352.png`, `month-768.png`, `month-500.png`, `gantt-1352.png`, `day-panel-1352.png`, `entry-detail-1352.png`, `my-activities-1352.png`, `my-activities-500.png`, `new-activity-1352.png`, `repeat-custom-1352.png`, `approvals-empty-1352.png`, `settings-activities-1352.png`.

**Not covered**

- 390px: the browser does not go below 500px. The phone layout was checked at 500 only.
- A plain employee's view, and dark mode.
- The Activities review panel: the queue was empty for this login, so only its empty state was seen.
- SOR dates on the Calendar (none in the weeks seen), Full screen, the Gantt's 4 weeks range, and the edit form.
- Measured sizes (control heights, font sizes, tap targets): read from screenshots and classes, so exact pixels are "code only".

Severity: **P1** broken at some width (overflow, unreachable button, unreadable). **P2** clearly different from the house style, or a bad layout. **P3** polish.

---

## Summary

| | P1 | P2 | P3 | Total |
|---|---|---|---|---|
| A. Not the same | 0 | 3 | 3 | 6 |
| B. Bad layout | 1 | 3 | 2 | 6 |
| **Total** | **1** | **6** | **5** | **12** |

Known app-wide items seen again (not counted): **A8** (field heights: the 46px selects sit beside 40px date, number and text boxes in the New Activity form, the Repeat row and Settings > Activities), **A10** (10px "to cancel"), **C2** (one-word title "Calendar" fully red).

---

## A. Not the same

| ID | Sev | Screen | What differs | Should be (DESIGN.md or sibling) | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| A1 | P2 | Entry detail panel | The status is plain text in a Status row ("Waiting for HR", "Approved"). The panel's header has no badge. My Activities shows the same status as a StatusBadge. | DESIGN "SlideOver": `identity` → `{ ref, title, badge, subtitle }`; StatusBadge is the only status pill (the Approval Center review puts it in the header). | `entry-detail-1352.png`. Code: `components/calendar/MeetingDetail.jsx:74`, `components/calendar/EntryDetail.jsx:61` (identity has no `badge`). | Pass a StatusBadge as the identity `badge` with the same words; drop the Status row or keep it as plain text, not both. | #1675 |
| A2 | P2 | Entry detail panel | Edit, Cancel, Save as template and Withdraw sit in the scrolling body, under the rows. Withdraw is a small outline button in its own block. | DESIGN "Container rule": a slide-over has "a scrolling body, and a pinned decision footer" (`SlideOverFooter`). | `entry-detail-1352.png`. Code: `MeetingDetail.jsx:81-82` (inside `SlideOverBody`), `EntryDetail.jsx:74-84`. | Move the actions into `SlideOverFooter`; same buttons, same words, standard size. | #1675 |
| A3 | P2 | Approval Center, Activities | The empty state reads "No Activitie is waiting for approval". | The Purchase Requests queue reads "No Purchase Request is waiting for approval". | `approvals-empty-1352.png`. Code: `pages/approvals/_components/EngineQueue.jsx:255` cuts a final "s" off the queue label ("Activities" → "Activitie"). | Give each queue a singular name next to its label (`useApprovalQueues.js`) and use it here. The words stay the team's ("No Activity is waiting for approval"). | #1678 |
| A4 | P3 | Month lines, day panel, Gantt, Filters | Times ("1:15p", "1:15p–2:15p", the "8a … 6p" ruler, the Gantt room blocks) and counts (day panel and Gantt group counts, Filters counts) are in mono. The phone agenda shows the same times in the sans ("1:15 PM to 2:15 PM"). | DESIGN "Figure": mono for record numbers, amounts and version badges, where a machine is accountable for the value. | `month-1352.png`, `day-panel-1352.png`, `gantt-1352.png`. Code: `CalendarMonth.jsx:135`, `DayRail.jsx:19, 116, 123, 152, 177`, `CalendarGantt.jsx:94, 128`, `calendarParts.jsx:58, 154`. | Drop `font-mono` and keep `tabular-nums`, as the phone agenda does. | #1680 |
| A5 | P3 | My Activities | The StatusBadge moves: under a long title it drops to its own line on the left; beside a short title ("as") it sits on the right. Rows are `rounded-lg` boxes. "Show the dates" is a bare `<details>` with the browser's triangle. | DESIGN cards use the xl corner; collapsible content uses the `.reveal` pattern (`record/Reveal.jsx`), as Liner list rows do. | `my-activities-1352.png`, `my-activities-500.png`. Code: `components/calendar/MyMeetingRequests.jsx:35-36` (`flex-wrap justify-between`), `:48-49`. | Keep the badge top right and let the title wrap beside it (`items-start`, title `min-w-0 flex-1`); xl corners; use Reveal for the dates. | #1677 |
| A6 | P3 | Month view | Pending looks different in three places. The colour key shows a dashed box; a one-day month line is only grey italic (no dash); a Gantt bar is dashed and adds "· pending". | One sign for pending: the key's dashed outline. | `month-1352.png` (Feb 22, the pending HR series). Code: `calendarParts.jsx:188` (key), `CalendarMonth.jsx:99` (only multi-day bars get `border-dashed`), `:128-131`. | Give a pending one-day line the same dashed outline as the key and the bars. | #1673 |

## B. Bad layout

| ID | Sev | Screen | Width | Problem | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| B1 | P1 | Calendar Month | 768 | Every entry line loses its title. A weekday cell (about 104px) shows the dot, the time and the repeat mark, with a stray first letter; a weekend cell (about 57px) cannot fit even that, and Saturday's line runs out of its cell into Sunday's. Nobody can tell what is on the day. | `month-768.png`. Code: `CalendarMonth.jsx:17` (weekend columns `0.55fr`), `:128-136` (time and repeat mark never shrink, so the title is cut first and the line is not clipped to its cell). | Let the title win: hide the time below the laptop band (the day panel has it) and keep the repeat mark only when there is room; clip each line to its cell. | #1673 |
| B2 | P2 | Calendar Month | 1352 | Same cause, smaller: Saturday's line shows "1:15p ·" and the repeat mark with no title; weekday lines cut at "TEST pr1669 …". | `month-1352.png`. Code as B1. | As B1; at this width the time can stay on weekdays. | #1673 |
| B3 | P2 | Calendar Gantt | 1352, 768 | A one-day bar shows "TE…"; a weekend bar shows only the repeat mark (cut in half at 768). The name is only in the hover title. | `gantt-1352.png`. Code: `CalendarGantt.jsx:18` (day 4.25rem, weekend 2.5rem), `:194-205` (repeat mark before the label). | Put the title first and drop the repeat mark when a bar is one day wide; keep the hover title. | #1674 |
| B4 | P2 | Day panel | 1352 | The time column is a fixed 7rem in mono, so in the 326px panel the title gets about 120px: "TEST pr1669 mont…". | `day-panel-1352.png`. Code: `components/calendar/DayRail.jsx:123, 152` (`w-28 shrink-0`). | Put the time under the title, as the phone agenda does ("Admin Task · 1:15 PM to 2:15 PM"), so the title gets the full width. | #1676 |
| B5 | P3 | Day panel | 1352 | The date shows twice at the top: the panel title "Fri · Feb 19" and, under it, "Friday / February 19". | `day-panel-1352.png`. Code: `Calendar.jsx:202` (SidePanel title), `DayRail.jsx` banner. | Keep one: drop the banner's date and keep "Book a room" in the panel. | #1676 |
| B6 | P3 | New Activity form, Repeat set to Custom | 1352 | The dates list scrolls inside a box (`max-h-44`) inside the form's own scroll, so the form has two scroll bars. The "Every" row puts a plain-text word beside a 40px box and a 46px select. | `repeat-custom-1352.png`. Code: `components/calendar/RepeatControl.jsx:55`, `:129-141`. | Show the dates list at full height (it is capped by the series limit), or show the first few with "Show all"; give "Every" the field label style. | #1679 |

---

## What already looks right

- The fixes from the first sweep hold: New Activity is red, Month / Gantt and 2 weeks / 4 weeks are TabGroup pills, the month has no empty band, required fields have the red asterisk, ModalShell wears the Calendar badge, My Activities uses StatusBadge.
- The phone agenda at 500 is clean: full titles, times in plain text, the day's entries in a card under the month.
- My Activities opens as a bottom sheet at 500 and every row's buttons are reachable.
- The Repeat control's summary line reads clearly, and the Save as template dialog follows the Dialog pattern, with the asterisk on the name.
- Leaving a filled form asks before it throws the work away.
- Settings > Venues is tidy at 1352 and 768. Settings > Activities' table reads well, and the cut "Anyone who can open t…" now has a hover title.
- No page scrolls sideways at 1352, 768 or 500. The Gantt scrolls inside its box with a visible bar.

## Decisions for the user

1. **"1 later date" (Change which dates?).** After moving one date of a series, the note calls the moved date itself "1 later date … (Fri, Feb 19)". That is copy, so it is not in a ticket. Reword it?
2. **"4 of 4 on" in Settings > Activities.** The table lists five types, all on; Group Task is left out of the count on purpose. Show "5 of 5 on", or keep it?
3. **Purpose error twice.** "Write the purpose of the Activity." shows under the box and again pinned above the buttons before anything is typed. Keep, or show the pinned line only after a first try to send?
4. **The page shifts sideways.** Moving between Month and Gantt (and between Settings tabs) moves the header sideways, because the page's scroll bar comes and goes. A fix is app-wide (`scrollbar-gutter: stable` on the page shell), so it is not in this module's tickets.
5. **"Cancel" in My Activities** cancels the Activity but looks the same as Edit. Make it pale red, or keep it quiet?
6. **"Gantt needs a wider screen."** shows on a phone when the link asks for Gantt. Keep the line, or drop it quietly?
