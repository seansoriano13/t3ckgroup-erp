# Tasks UI tracker (2026-12-01)

A UI pass over the Tasks module on `staging` (commit `af827a55`): My Tasks, Group Tasks, Group Task Templates and Task Approvals, with their records and dialogs.
Nothing was fixed. This file only lists what was found.

**How it was checked**

- Staging (`t3ckgroup-erp-staging.vercel.app`) as `101@staging` (Super Admin), with playwright-cli.
- Every list at 390, 768 and 1366 wide. Records and dialogs at 390 and 1366.
- Each screen measured by script: control heights, corners, text sizes, sideways overflow. Screenshots in `scratch/tasks-ui-2026-12-01/shots/` (git-ignored, on the sweep machine).
- Dark mode once, on the Group Task record and the Template editor (both looked right).
- Compared with `DESIGN.md` and with the sibling screens inside the module.

**Not covered:** a plain employee login (only Super Admin), the Grid views, the Grade dialog on Task Approvals, Rate Employees and Role Manager dialogs (code only), the Group Tasks "To evaluate" and "On hold" tabs, error states, and records and dialogs at 768.

Spec: #1359. Severity: **P1** broken at some width, **P2** clearly different from the house style or a bad layout, **P3** polish.

## Summary

| Section | P1 | P2 | P3 | Total |
|---|---|---|---|---|
| A. Not the same | 0 | 7 | 4 | 11 |
| B. Bad layout | 2 | 5 | 4 | 11 |
| **Total** | **2** | **12** | **8** | **22** |

---

## A. Not the same

| ID | Sev | Screen | What differs | Should be | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| A1 | P2 | Group Task record | The Overview / History tabs have a red active underline and red text. | Underline tabs use the mauve-10 underline (DESIGN.md "Tabs"); red is only for actions. | `gtrec-1366.png` | Use the shared TabGroup underline variant. | #1361 |
| A2 | P2 | Task record vs Group Task record | Two record windows, two shapes. Task: header buttons 34px with words, chat always open, footer Close / Delete on the left. Group Task: header icons 26px, chat behind an icon, footer "Esc to close" on the left and Delete / Close on the right. | One RecordModal look (DESIGN.md "RecordModal"): same header button size and the same footer order. | `taskrec-1366.png`, `gtrec-1366.png`; measured 34px vs 26px header buttons | Line both up on the RecordModal parts. Change no behaviour. | #1361 |
| A3 | P2 | Create Group Task, Template editor, Role manager, Rate Employees | Hand-set indigo shadow `rgba(79,70,229,0.15)`, fixed `w-[1120px]`, `rounded-2xl`; the Create button overrides `h-8 rounded-lg shadow-lg`. | No hex colours (Scale-Step Rule); Dialog default corners and shadow; plain footer Button. | Code: `CreateGroupTaskModal.jsx:369,769`, `TemplateEditorModal.jsx:189`, `GroupRoleManagerModal.jsx:125`, `RateEmployeesModal.jsx:89` | Drop the overrides, use Dialog / ModalShell defaults. | #1360 |
| A4 | P2 | Create Group Task, Log Task, Task record, Template editor | Required fields have no red asterisk. Create Group Task says "Required" only in the placeholder (title, Target due date, Start date, Assignee). Log Task marks Category but not the title or Report to. The Task record says "(Required for approval)" in words. | A red asterisk on every required field (house rule). | `gtcreate-1366.png`, `logtask-1366.png`, `taskrec-1366.png`; `TaskEvaluationSection.jsx:58` | Add the shared required mark to each. | #1364 |
| A5 | P2 | Lists | The row action is built four ways: Tasks a round ↗ button, Group Tasks a round eye button, Templates bare icons, Task Approvals a "Grade" text button set to `h-7 text-xs`. Headers say "Action" on two and "Actions" on two. On Tasks a row click opens the record; on Group Tasks it does not. | One row-action style and one header word across sibling lists. | `tasks-company-1366.png`, `gt-1366.png`, `tpl-1366.png`; `approvals/tasks/index.jsx:439` | Pick one icon button; let the Group Tasks row open the record like Tasks. | #1362 |
| A6 | P2 | Lists on a phone | Group Tasks turns its main action into an icon-only red "+" beside the display toggle; Templates keeps the full "New Template" button; My Tasks has no main action at all (only the top-bar "+" menu). | One page main action shape (DESIGN.md "Page main action"). | `gt-390.png`, `tpl-390.png`, `tasks-390.png` | Same phone rule for every list. See decision D2. | #1362 |
| A7 | P2 | Task record | The "Attachments" heading sits right above the Performance grade card, so the grade looks like an attachment. The empty section has no "No attachments yet" line, which the Group Task record has. | Each heading over its own content; same empty line as the Group Task record. | `taskrec-1366.png`, `taskrec-390.png` | Hide the empty heading or give it the empty line; give the grade its own heading. | #1361 |
| A8 | P3 | Titles | Page title, nav and top bar disagree: nav "My Tasks", top bar "Tasks", page "All Tasks" / "My Tasks"; nav "Task Approvals", page "Approval Center"; nav "Task Templates", page "Group Task Templates". | One name per screen. | `tasks-company-390.png`, `appr-390.png`, `tpl-390.png` | Decision D1. | #1365 |
| A9 | P3 | Scope switches | "Whose records" is a pill tab in the filter row (Tasks: Company / My Tasks), a pill tab in the header (Approvals: My team / System-wide) and underline tabs (Group Tasks). | One place and one control. | `tasks-company-1366.png`, `appr-1366.png`, `gt-1366.png` | Decision D3. | #1365 |
| A10 | P3 | Whole module | 41 hand-set text sizes under the 11px floor (8, 9, 10px) in 10 files: role chips 9px, "PENDING" 9px, "+4" 8px, "Esc to close" 10px. Known app-wide as A10 of 2026-11-11; this is the module's share. | 11px label floor. | Measured on `gtrec`, `tpledit`, `gt`; code grep `text-[8-10px]` | Raise to `text-label`. | #1365 |
| A11 | P3 | Log Task, Create Group Task, Group Task record | A red "S" square in the dialog breadcrumb, and a black filled "Open SOR" pill. | ModalShell uses a neutral badge; pills are outlined (PropertyPill). | `logtask-1366.png`, `gtcreate-1366.png`, `gtrec-390.png` | Use the neutral badge and an outline button. | #1360 |

## B. Bad layout

| ID | Sev | Screen | Width | Problem | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| B1 | P1 | Template editor | 390 | The editor column is squeezed to about 80px, the members strip lies on top of the "Assignee" label, and the dialog scrolls sideways by 1001px. Unusable. | `tpledit-390.png`; dialog `scrollWidth - clientWidth = 1001` | Stack members above the editor on phones, as Create Group Task does. | #1360 |
| B2 | P1 | Group Task record | 390 | "Add to Calendar" pushes Chat, Copy link and **Close** off the right edge. Close cannot be reached by tap. | `gtrec-390.png` | Fold header actions into a More menu on phones; keep Close always visible. | #1361 |
| B3 | P2 | Create Group Task | 390 | "Add member" is cut at the right edge of the members strip with no scroll cue; date placeholders are cut ("Required due date & t"); "Add a whole team or group" wraps to three lines. | `gtcreate-390.png` | Wrap the strip or add a fade; put the label above the picker. | #1360 |
| B4 | P2 | Group Tasks, Task Approvals | 390 | Tabs run off the right edge: "On hold 49" and "Overdue 261" are half hidden with no hint that they scroll. | `gt-390.png`, `appr-390.png` | Add the fade cue or let tabs wrap. Approvals part is in the shared Approval Center toolbar (known A3). | #1362 |
| B5 | P2 | My Tasks | 768 | The filter row wraps into three lines, and the Company / My Tasks switch floats in the middle of a blank column to their left. | `tasks-company-768.png` | Put the switch on the filter row's first line; fold extra filters into Filters below 1024. | #1362 |
| B6 | P2 | Group Tasks, Task Approvals | 768 | Due date, Progress and the row action (Group Tasks) and Stage and Status (Approvals) sit behind a sideways scroll inside the table; titles are cut to about 190px. | `gt-768.png`, `appr-768.png` | Hide low-value columns at tablet width or switch to the card list below 1024. | #1362 |
| B7 | P2 | Templates list | all | Every template says "Never used" until usage loads, then changes. A wrong fact on screen for a moment. | `tpl-768.png` vs `tpl-1366.png`; `templates/index.jsx:54` defaults usage to `{}` | Show a dash or skeleton while loading. | #1362 |
| B8 | P3 | Group Tasks | 1366 | The title column cuts titles at about 230px while Members and Due date have spare room; the avatar stack plus count reads as "4 7". | `gt-1366.png` | Give the title column more width; show one count. | #1362 |
| B9 | P3 | Task record, Group Task record | 390 | The Task footer takes two rows (about 105px); the Group Task footer turns Edit, Save as Template and Rate into unlabelled icons. | `taskrec-390.png`, `gtrec-390.png` | One footer row with a More menu, keep words on the main action. | #1361 |
| B10 | P3 | My Tasks | 1366 | The SOR chip drops under long titles, so rows have uneven heights; Progress shows a bar on some rows and "1 item" text on others. | `tasks-company-1366.png` | Keep the chip on the sub line; one progress style. | #1362 |
| B11 | P3 | Lists | 390 | Tap targets under 40px: template Edit / Archive 28px, Group Tasks pager 28px, Clear date 17px (known B3 of 2026-11-11). | Measured | Raise to 40px on phones. | #1362 |

---

## What already looks right

- No list page scrolls sideways at any width.
- Page titles, the FilterBar search (36px) and level-1 tabs (38px) match the rest of the app.
- Dark mode holds on the Group Task record and the Template editor.
- The Log Task dialog fits a phone and stacks cleanly.
- StatusBadge is used for every status pill in the lists.

## Decisions for the user

- **D1 Names.** Should the page title match the nav word ("Task Approvals", "Task Templates")? If yes, the page title changes; if no, the nav word changes. Either way people see one name.
- **D2 My Tasks main action.** Add a "Log Task" page button like "Create Group Task", or keep logging only in the top-bar "+" menu. Adding it makes the lists match; keeping it saves header space.
- **D3 Scope switch.** Pill in the filter row (Tasks), pill in the header (Approvals) or underline tabs (Group Tasks). Pick one; the other two move.
