# Commission, Opportunities and Bid Decisions: UI sweep tracker (2026-12-02)

**What was checked:** the Commission Pool page (`/sors/commission`): the Pool tab with its SORs and People lists, a SOR's commission window (opened from a Pool row), the Formula tab with its rate, department and split-rule rows opened, the Add rate and Edit allocations editors (opened, then cancelled), and the Try it calculator. The Bid Decisions queue in the Approval Center (`/approvals/bid-decisions`). `/opportunities`, `/opportunities/commission` and `/opportunities/commission-formula` only send you on to `/sors` and `/sors/commission`, so they have no screen of their own.
**Where:** staging, at `origin/staging` 179e804c.
**Widths:** 390 (phone), 768 (tablet), 1366 (laptop band). Dark mode once at 1366 for the Pool, the commission window, the Formula tab and Bid Decisions.
**Logins:** `101@staging` (Super Admin, sees every figure); `dani@staging` (Sales Executive, sees masked figures; Bid Decisions sends her home). Read-only: nothing was created or changed.
**Screenshots:** `scratch/commission-opportunities-ui-2026-12-02/shots/` (`<screen>-<width>.png`, `dark-<screen>.png`, `dani-<screen>-<width>.png`). Measuring scripts and raw numbers (`r1.json`, `r2.json`) are in the same folder (git-ignored).

**Spec:** #1418. **Not covered:** the commission footer inside a SOR window (the SORS sweep covers SOR windows); `/super-admin/commission` (Super Admin sweep); the Edit dialog for a split rule's roles; empty and error states (staging has rows on every list, and Bid Decisions had one row); business rules and figures (the E2E sweep #1104 covers those).

**Severity:** **P1** broken at some width (cut off, unreachable, unreadable). **P2** clearly different from the house style, or a bad layout. **P3** polish.

## Summary

| | P1 | P2 | P3 | Total |
|---|---|---|---|---|
| A. Not the same | 0 | 1 | 5 | 6 |
| B. Bad layout | 0 | 4 | 2 | 6 |
| **Total** | **0** | **5** | **7** | **12** |

Known app-wide problems seen here, not logged again: A3 (the Approval Center's own toolbar on Bid Decisions), A8 (the 46px "Choose a SOR…" select in Try it), A10 (10px avatar initials and count badge), B3 (15px sort headers on Bid Decisions; 28px buttons and pager on a phone).

## A. Not the same

| ID | Sev | Screen | What differs | Should be (DESIGN.md or sibling) | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| UA1 | P2 | Formula tab, Add rate editor | Percent and Effective from are needed to save, but neither has the red asterisk. | DESIGN.md FieldBox `required` / RequiredMark: every required field gets the red asterisk. | `addrate-1366.png`; `src/components/sor/commission/RatesSection.jsx:73-78` | Pass `required` to those FieldBoxes. | #1423 |
| UA2 | P3 | Formula tab, Add rate and Edit allocations | Three field heights on one tab: the Type select is 36px, Percent and Effective from 32px, the allocation boxes 28px. The allocation boxes are a hand-made input, not the shared `Input`. | One field height, the shared `Input` (DESIGN.md). | `r2.json` addrate/alloc heights; `DepartmentsSection.jsx:12` (`INPUT_CLASS h-7`), `RatesSection.jsx:74,77` (`h-8`) | Use the shared `Input` and `SelectField` at their normal height in both editors. | #1423 |
| UA3 | P3 | SOR commission window | The window opens with a dark focus ring on "Open SOR", so it looks pressed before anyone touches it. | DESIGN.md Buttons, "Focus": the ring is for keyboard focus. | `deal-1366.png`, `deal-390.png`, `dark-deal.png` | Put first focus on the window or its title. | #1419 |
| UA4 | P3 | Formula tab | The "Sales share" row has no arrow, so its dot and text start about 26px left of the three rows above it. | Its sibling rows (VAT, Withholding, Pool rate). | `formula-1366.png`, `formula-390.png` | Keep an empty arrow-sized space on rows that do not open. | #1423 |
| UA5 | P3 | Commission Pool page | One page, three names: "Commission Dashboard" in the sidebar, "Commission Pool" as the title, "Commission" in the phone top bar. | One name everywhere. | `pool-1366.png`, `pool-390.png` | Needs a choice (see Decisions). | Decision |
| UA6 | P3 | Pool tab, list search | The placeholder is cut: "Search SORs, companies, owne". | The placeholder fits. | `pool-1366.png`, `dani-pool-1366.png` | Shorter placeholder, or a wider box. | #1420 |

## B. Bad layout

| ID | Sev | Screen | Width | Problem | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| UB1 | P2 | SOR commission window | 390 | The window fills the phone, but its body stops at 62% of the screen. The people list is cut after two names while about 150px of empty space sits under the footer. | `deal-390.png`; `DealCommissionModal.jsx:68` (`max-h-[62vh]`) | Let the body take the free height on a phone (flex, not a fixed vh cap). | #1419 |
| UB2 | P2 | Pool tab, SORs list | 768 | The SOR column is squeezed to about 90px, so names wrap to 5 to 7 lines, and the Contract Date column is pushed off the right edge. | `pool-list-768.png` | At tablet width, use the stacked phone rows, or hide Deal Owner / Contract Date so SOR gets the room. | #1420 |
| UB3 | P2 | Bid Decisions | 768 | The table is wider than the card: Status is cut to "OVER" and Actions is out of sight, with no sign it scrolls. | `bid-768.png` | Fit the Approval table at 768 (narrower Request column, or stack like the phone view). | #1425 |
| UB4 | P2 | Pool tab, for someone who cannot see amounts | 1366, 390 | The chart draws no bars when amounts are hidden, so an empty band of about 130px sits under the totals with only month names. | `dani-pool-1366.png` | Hide the chart (or show a short note) when the person cannot see amounts. | #1420 |
| UB5 | P3 | Pool tab, chart | 390 | The chart is about 200px tall for two bars, pushing "Where the pool goes" and the lists below the fold. | `pool-390.png` | A shorter chart on a phone. | #1420 |
| UB6 | P3 | Pool tab, SORs list (phone cards) | 390 | The second line under a SOR name is cut mid-word at the edge ("· Coll") with no "…". | `pool-list-390.png` (Tagbilaran City Government row) | Truncate with an ellipsis. | #1420 |

## What already looks right

- No page scrolls sideways at any width (`scrollWidth` = `clientWidth` on every screen).
- Dark mode holds on all four screens; the stage badges and the blue Commission Pool row read well.
- The Pool and Formula tabs use the shared PageShell, underline tabs and pill tabs at the house sizes.
- On a phone the SORs list stacks into readable cards, and the commission window becomes a full sheet.
- Masked amounts show the same "••••••" everywhere for a Sales Executive.

## Decisions for the user

- **Page name (UA5):** pick one of "Commission Pool", "Commission Dashboard" or "Commission" for the sidebar, the title and the phone top bar. Keeping the team's word matters more than which one; nothing is changed until you choose.
