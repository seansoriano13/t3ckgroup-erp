# Activity scheduling UI tracker (2026-12-01)

A UI sweep of Activity scheduling on staging (`origin/staging` at `6ed8b7af`): the Calendar page (Month, Gantt, phone agenda, full screen), its Filters, the day panel, My Activities, an entry's detail panel, the New Activity form, the Approval Center's Activities queue, and Settings > Activities and Settings > Venues.

It checks whether these screens look like the rest of the app (DESIGN.md and the shared components) and whether any layout is bad. It does not test business rules. Nothing was fixed in this pass. Spec: #1331, tickets #1332 to #1337.

**How it was checked**

- Widths 390, 768 and 1366. 1366 sits in the laptop band, so rem sizes there read about 6% smaller (32px shows as 30px). The numbers below are given at 768, where the root size is 16px.
- Logins: `101@staging` (Super Admin) everywhere; `jade@staging` (plain employee) on the Calendar at 1366 and 390. Jade sees the same layout.
- Dark mode once per screen at 1366 (Month, Gantt, Filters, entry detail, New Activity, Settings).
- Measured by script: control heights, font sizes, corner radius, sideways overflow, tap targets under 40px on a phone, text under 12px.
- Screenshots: `scratch/activity-scheduling-ui-2026-12-01/shots/` (git-ignored). Raw numbers: `r1.json` to `r6.json` in the same folder.

**Not covered**

- The Activities review panel in the Approval Center: the queue was empty on staging, so only its empty state was seen.
- My Activities with rows: `101` has none on staging. Its row layout is judged from the code only.
- Pending, Returned and multi-day Activities, Time Off and Overtime entries: staging had only two approved Meetings (Oct 26 and 27).
- The edit form, the Withdraw button, and the Group Task Calendar button.

Severity: **P1** broken at some width (overflow, unreachable button, unreadable). **P2** clearly different from the house style, or a bad layout. **P3** polish.

---

## Summary

| | P1 | P2 | P3 | Total |
|---|---|---|---|---|
| A. Not the same | 0 | 3 | 4 | 7 |
| B. Bad layout | 0 | 3 | 2 | 5 |
| **Total** | **0** | **6** | **6** | **12** |

Known app-wide items seen again (not counted): **A3** (Approval Center toolbar), **A8** (field heights 36 / 40 / 46px in one form), **A10** (9px "P" badge, 10px "to cancel"), **B3** (tap targets under 40px on a phone: nav arrows 28px, Venue move arrows 20px, a person's remove button 12px tall in Settings > Activities).

---

## A. Not the same

| ID | Sev | Screen | What differs | Should be (DESIGN.md or sibling) | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| A1 | P2 | Calendar header | "New Meeting" is black (ink fill). Every other page's main action is red. | DESIGN "Page main action": a plain Button straight in the header's action slot turns red through `[data-page-actions] > [data-slot=button]`. | `shots/cal-month-1366.png`, `dark-month.png`. Code: `src/pages/calendar/index.jsx:33` wraps the buttons in a `<div>`, so the rule's `>` no longer reaches the button. | Drop the wrapper `<div>` (or a fragment), so the button is a direct child again. | #1332 |
| A2 | P2 | Calendar toolbar | Month / Gantt is a hand-built switch at 32px; 2 weeks / 4 weeks is a second hand-built switch at 28px. Two sizes side by side. Known as A6 and B11 in the 2026-11-11 audit, never ticketed. | DESIGN "Display toggle": one small segmented control. Tasks uses TabGroup `pill` (28px) for Table / Grid. | `r1.json` month-768: Month, Gantt 32px; gantt-768: 2 weeks, 4 weeks 28px. `shots/cal-gantt-768.png`. Code: `LayoutSwitch` in `components/calendar/calendarParts.jsx:18`, `WeeksSwitch` in `components/calendar/Calendar.jsx:44`. | Use TabGroup `pill` for both (icons kept on Month / Gantt). | #1332 |
| A3 | P2 | New Activity form (and every non-Purchasing ModalShell) | The header shows the "P" badge, which DESIGN calls the Purchasing badge. The Calendar form, Apply Leave / OT, OPEX and SOR dialogs all wear it. | DESIGN "ModalShell": a neutral "P" badge for the Purchasing tabs. | `shots/new-1366.png`, `new-390.png`. Code: `components/ui/ModalShell.jsx:46` and its header. Users outside Purchasing: `calendar/MeetingRequestDialog.jsx`, `offsets/ApplyLeaveModal.jsx`, `opex/OpexDialogs.jsx`, `sor/modal/SorModal.jsx`. | Let the shell take the badge from its caller (a module letter or icon), default "P"; the Calendar form passes its own. | #1335 |
| A4 | P3 | My Activities panel | A request's status is a hand-made round pill (`rounded-full border px-2 text-xs font-medium`), sentence case, mauve. | DESIGN "Status badge": StatusBadge is the only status pill. | Code only: `components/calendar/MyMeetingRequests.jsx:28`. | Use StatusBadge with the same words. | #1336 |
| A5 | P3 | My Activities panel | The empty state is a bare grey line, "No Activities yet." | DESIGN "Empty state": one form, EmptyState (muted icon, title, one line). The Activities queue uses it. | `shots/my-activities-1366.png`. Code: `MyMeetingRequests.jsx:22`. | Use EmptyState with the same words. | #1336 |
| A6 | P3 | Entry detail panel | The breadcrumb's second part is the entry kind ("Meeting") in mono, because it fills the slide-over's reference slot. Mono is for record numbers and amounts. | DESIGN "Figure": mono only where a machine owns the value. | `shots/entry-1366.png`, `entry-390.png`. Code: `components/calendar/EntryDetail.jsx:62` (`ref: styleOf(e)?.label`). | Let SlideOver show a word ref without mono (as Record header does with `mono={false}`), or pass no ref. | #1336 |
| A7 | P3 | New Activity form (every ModalShell) | The window's shadow is indigo-tinted: `rgba(79,70,229,0.15)`. | DESIGN "Don't": never copy the indigo-tinted shadow; shadows are neutral black. | Code only: `components/ui/ModalShell.jsx:117`. | Use a neutral black shadow, like Dialog. | #1335 |

## B. Bad layout

| ID | Sev | Screen | Width | Problem | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| B1 | P2 | Calendar Month | 1366 (laptop band) | The month card has a fixed height, so a 5-week month leaves an empty band of about 80px under the last week, inside the card. | `shots/cal-month-1366.png`, `filters-1366.png`. Code: `components/calendar/CalendarMonth.jsx:234` (`laptop:h-[max(22rem,calc(100dvh-16rem))]`). | Let the weeks share the card's height (as full screen does with `flex-1` rows), or size the card to its rows. | #1333 |
| B2 | P2 | New Activity form | all | No required field has the red asterisk (Activity type, Venue, Date, Start, End, Lead, Purpose). Two of them show their red error the moment the form opens. | `shots/new-1366.png`, `new-390-scrolled.png`. Code: `components/calendar/MeetingRequestDialog.jsx:290-464` uses `FieldBox label=…` without `required`. | Pass `required` to the FieldBox of each required field. | #1334 |
| B3 | P2 | New Activity form, Guests row | 390 | The Name box takes most of the line; Email and Add drop to a second line, and Add (32px) sits lower than the 40px boxes beside it. The row looks broken. | `shots/new-390-scrolled.png`; `r2.json` new-390: Name / Email 40px, Add 32px. | Below `sm`, stack Name and Email full width with Add under them; at every width, Add matches the box height. | #1334 |
| B4 | P3 | Calendar Gantt | 768 | The day columns run past the card's right edge with no fade or hint that the grid scrolls sideways. | `shots/cal-gantt-768.png` (cut at "S 22"). Code: `CalendarGantt.jsx:257`. | Add the same edge fade as Table's `scrollCue`. | #1337 |
| B5 | P3 | Calendar Gantt; Settings > Activities | 768, 1366 | Text cut with no way to read it: the Gantt search placeholder ("Find a person or depa…"), and "Anyone who can open t…" in the Activity types table. | `shots/cal-gantt-1366.png`, `settings-tall-1366.png`. | A shorter placeholder ("Find someone"); a `title` on the cut cell. Keep the team's words. | #1337 |

---

## What already looks right

- No screen scrolls sideways at 390, 768 or 1366. The Gantt scrolls inside its own box.
- The phone gets the month as a compact agenda with the day's entries under it, and Gantt is hidden there on purpose.
- The Filters button is the shared FilterBar (36px), and on a phone it opens as a bottom sheet with a Done button.
- The day panel and My Activities use SidePanel; an entry opens in the shared SlideOver with DetailRow rows, like the Approval Center.
- Field labels are the 11px uppercase label everywhere; dialog footer buttons are 32px.
- Dark mode holds on every screen seen: no hard-coded light colours, the Gantt bars and room blocks keep their contrast.
- Full screen fills the window cleanly at 1366, and the plain employee sees the same layout as the Super Admin.

## Decisions for the user

1. **Errors before typing (B2).** "Choose a Venue." and "Write the purpose of the Activity." show in red as soon as the form opens. The sweep only adds the asterisks. Should those errors wait until the person tries to send? That changes behaviour, so it is not in a ticket.
2. **Full screen on a phone.** The button shows on a phone, where it only hides the page title. Hide it below `md`, or keep it? Not in a ticket.
3. **Copy link in a New form (A3).** ModalShell puts Copy link on every window, so the New Activity form has one that copies the Calendar's address. Keep it, or show it only on record windows? Not in a ticket.
