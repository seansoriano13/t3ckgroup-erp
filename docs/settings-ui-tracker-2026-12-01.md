# Settings UI tracker (2026-12-01)

A UI sweep of the Settings module on staging (`https://t3ckgroup-erp-staging.vercel.app`, `origin/staging` at `5b947e21`). It checks whether the screens look the same as the rest of the app (DESIGN.md) and whether any layout breaks. It does not test business rules. Nothing was fixed.

**What was checked**

- All nine tabs of `/settings` (General, HR & Schedule, Venues, Activities, Sales Configuration, Purchasing, S0 Evaluation, Employee Groups, System Announcements), the Help & FAQ dialog, and the New Group inline form.
- Widths 390 (phone), 768 (tablet) and 1366 (laptop band). Dark mode once per tab at 1366.
- Login: `101@staging` (Super Admin), who sees every tab.
- Measured by script: control heights, text sizes, corner radius, sideways overflow, items off the right edge, tap targets under 40px on a phone. Scripts and screenshots: `scratch/settings-ui-2026-12-01/` (not committed; screenshots in `shots/`).

**Not covered**

- The FAQ Editor (`/settings/FAQEditor`): 101 was sent back to `/settings`, so it was only read in code.
- The What's New dialog and the System Updates manager dialog were opened but not measured.
- A plain employee (only the General tab). Not checked.
- Tabs HR & Activities at 390, and Venues & S0 Evaluation at 768: staging redeployed during the run and those passes landed on the login page. Each was seen at the other widths.
- Saving anything (read-only sweep). Error states (none could be triggered without saving).

Spec: #1344 (tickets #1345-#1349).

Severity: **P1** broken at some width (cut off, unreachable, unreadable), **P2** clearly different from the house style or a bad layout, **P3** polish.

## Summary

| Sev | A. Not the same | B. Bad layout | Total |
|---|---|---|---|
| P1 | 0 | 4 | 4 |
| P2 | 6 | 2 | 8 |
| P3 | 1 | 1 | 2 |
| **Total** | **7** | **7** | **14** |

Also seen but already logged in `docs/ui-consistency-tracker-2026-11-11.md` (not counted): switches are 32x18 tap targets and row icon buttons are 24px on a phone (known **B3**); the Beta tag is 9px (known **A10**); the phone tab dropdown is a 46px select (known **A8**); Settings rows misalign (known **B9**).

## A. Not the same

| ID | Sev | Screen | What differs | Should be | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| A1 | P2 | Every tab's cards | Cards use `rounded-2xl` (21.6px corner). | Cards use `xl` (16.8px), DESIGN.md "Shapes". | Measured 21.6px on General, Sales, Groups, Announcements. `pages/settings/index.jsx:93,157,182,232,277,293`, `DayShiftConfig.jsx:102`, `LeadSourceManager.jsx:50`, `VenueManager.jsx:56`, `MealBreakConfig.jsx:35`, `LeaveCategoriesConfig.jsx:116` | Use one shared settings card at 16.8px. | #1346 |
| A2 | P2 | Tab sections | Four header styles: grey bar with grey icon (App preferences, Employee groups, Meal Break), pink wash with red icon (Lead sources, Working week, System announcements), no card at all (Purchasing "IPAS lists", S0 Evaluation "Markup presets"), and a title inside the card with no bar (Leave categories). | One section header, as on App preferences. Red is only for the action with consequences (DESIGN.md). | `shots/sales-1366.png`, `hr-768.png`, `costing-390.png`, `purchasing-390.png`, `dark-hr-1366.png` | One settings section component (title, short text, optional action) used by every tab. | #1346 |
| A3 | P2 | Loading states | Four loading looks: bare text "Loading leave categories…", "Loading…" in a card, spinner with text (Markup presets), pulsing text (Lead sources). Lead sources still showed "Loading lead sources..." after 5 s in both runs. | One loading state (the `PageLoading` the Groups tab uses). | `shots/hr-768.png`, `costing-390.png`, `sales-390.png`, `sales-1366.png` | Use `PageLoading` everywhere. Check why Lead sources loads so long. | #1346 |
| A4 | P2 | Lead sources, Employee Groups inline forms; Groups rows; Announcements | Hand-set button sizes: Cancel/Save/Create `h-9` (36px), Restore/Archive/Delete `h-8 text-xs`, "Add New" 30px, "Manage Updates" 31px with 11px text. | Buttons are 32px with 14px text (DESIGN.md "Buttons"). | Measured Cancel 74x36 and Create 81x36 at 390. `LeadSourceManager.jsx:105,112`, `EmployeeGroupManager.jsx:117,124,218,265-278`, `SystemUpdateManager.jsx:332` | Remove the overrides; plain `Button`. | #1347 |
| A5 | P2 | Inline add forms | Required fields have no red asterisk: New Group "Name", Lead source "Value (ID)" and "Display Label", Markup preset name and factor. | Every required field shows a red asterisk. | `required` on `EmployeeGroupManager.jsx:106`, `LeadSourceManager.jsx:86,97`, `MarkupPresetsSection.jsx:166`; no `*` found in any label (script count 0). | Use the shared required-label mark. | #1347 |
| A6 | P2 | Lead sources, System announcements, Help & FAQ | Text under the 11px floor: lead source ID 10px, announcement date 10px, status pill 9px, manager buttons 10px, FAQ footer "Super Admin" 10px. | 11px label is the floor (DESIGN.md). | `LeadSourceManager.jsx:143`, `SystemUpdateBanner.jsx:86,89`, `SystemUpdateManager.jsx:275,307,380,389,456,462,533,555,579,626,636,646`, `FAQModal.jsx:78,404` | Raise to 11px (`text-label`). | #1349 |
| A7 | P3 | General tab | The build line is 10px at 40% opacity. | 11px floor. | `index.jsx:208`, measured 10px. | 11px, keep it faint. | #1349 |

## B. Bad layout

| ID | Sev | Screen | Width | Problem | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| B1 | P1 | Help & FAQ dialog | 390 | The category list keeps its desktop width, so answers get a 157px column next to a 233px list. | `shots/dlg-faq-390.png`; measured answer pane 157px. | Below `md`, put the categories in a row of chips or a select above the answers. | #1348 |
| B2 | P1 | Settings tab row (level 1) | 768, 1366 | 9 tabs do not fit. The row scrolls, but the scrollbar is hidden, so the last tabs are just gone: at 768 "Purchasing" to "System Announcements" sit past the edge (right edge 1225px); at 1366 "Employee Groups" and "System Announcements" do (right edge 1509px). A mouse user cannot see they exist. | `shots/activities-768.png`, `sales-1366.png`; `ui/TabGroup.jsx:120` hides the scrollbar. | In `TabGroup`, show a fade and arrow (or wrap) when tabs overflow. Fix in the shared component. | #1345 |
| B3 | P1 | S0 Evaluation sign-off lists, Activities "who decides" lists | 390 | The remove "x" on each person chip is 12x12px. | Measured "Remove 101 demo" 12x12 at 390 and 1366. `ui/PeoplePicker.jsx` | Give the chip's remove button a 40px hit area on a phone without changing its look. | #1349 |
| B4 | P1 | FAQ Editor | 390 (code only) | A fixed 224px (`w-56`) category sidebar with `px-8` content beside it in a `flex` row, no phone layout. On a 390 phone the editor would get about 100px. | `pages/settings/FAQEditor.jsx:581-585`. Not seen (101 was sent back to `/settings`). | Same fix as B1: stack below `md`. | #1348 |
| B5 | P2 | Purchasing tab, 13 list pills | 390, 768, 1366 | The pill row is 1674px wide in a 357px box on a phone (1570 in 840 at 1366). Labels are cut ("Freight service"), the scrollbar is hidden, and 7 of 13 lists are out of sight even on a laptop. | `shots/purchasing-390.png`; measured. `PurchasingSettings.jsx:89` | Same `TabGroup` overflow cue as B2; or wrap pills to two lines. | #1345 |
| B6 | P2 | HR & Schedule, Leave categories | 1366 | The card stops at `max-w-3xl` while Meal Break and Working week below it fill the width, so the right edges do not line up and there is empty space beside it. | `shots/dark-hr-1366.png`; `LeaveCategoriesConfig.jsx:116` | Drop `max-w-3xl` so all HR cards share one width. | #1346 |
| B7 | P3 | Every tab | 390 | A second "Have questions? View the Help & FAQ" link at the page foot is 18px tall, 12px text, 60% opacity; the header already has "Help & FAQ". | Measured 234x18 at 390. `index.jsx:378-388` | Give it a 40px hit area, or drop it (decision below). | #1349 |

## What already looks right

- No tab scrolls the whole page sideways at any width (document overflow 0 everywhere).
- On a phone the 9 tabs turn into one dropdown, which works well.
- The side gutter is 16px on a phone (known B1 is fixed here).
- Activities tab: one card per section, rows as one-line liners with a summary under the name, no tables in rows.
- Dark mode: every tab swaps cleanly; no hard-coded light colours seen.
- The header "Help & FAQ" button is the standard 32px outline button.

## Decisions for the user

1. **Leave categories on/off.** Leave categories use red "Deactivate" and green "Reactivate" buttons; Venues, Markup presets and every Purchasing list use a switch. Same job, two controls. Option A: switch them to the switch (looks like the rest; a click flips at once, as now). Option B: keep buttons (more explicit, but the only place that does it). Not ticketed until you pick.
2. **Footer Help link (B7).** Keep it with a bigger tap area, or remove it since the header has the same button.
3. **Purchasing pills (B5).** Overflow cue in one row (same fix as the main tabs) or let the 13 pills wrap to two or three lines. The ticket assumes the overflow cue.
