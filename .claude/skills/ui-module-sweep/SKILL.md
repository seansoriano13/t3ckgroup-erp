---
name: ui-module-sweep
description: Pick an app module whose screens have not had a UI pass recently, check every screen in it at phone, tablet and desktop width on staging, log where it breaks the shared look (DESIGN.md, shared components) or has a bad layout, then fix it with impeccable on a branch and open a PR to staging. Use when the user asks for a "UI sweep", "make the UI the same", "fix bad layouts in a module", "responsive pass", or "next module" for UI.
---

# UI module sweep

The sibling of `e2e-module-sweep`. That one hunts process bugs; this one makes screens **look the same** and **fixes bad layouts**. It does not test business rules. The earlier app-wide audit is the model for findings: `docs/ui-consistency-tracker-2026-11-11.md`.

One sweep = one module: measure, log, fix, PR.

## 1. Pick the module

```bash
node .claude/skills/e2e-module-sweep/pick-module.mjs --kind ui          # skips modules UI-swept in the last 45 days
node .claude/skills/e2e-module-sweep/pick-module.mjs --kind ui --list
```

Same options as the E2E picker (`--module <id>`, `--days N`, `--seed N`, `--no-fetch`). The module list is shared; add new modules there. Tell the user the pick in one line.

## 2. Load impeccable and the house style

Load the `impeccable` skill first (memory: impeccable for every frontend). Run its `context` step once with `--target` set to the module's main page folder. Then read:

- `DESIGN.md` and `PRODUCT.md`: the sizes, colours, radius and spacing every screen should use. This is the "same" we make screens match.
- `docs/ui-consistency-tracker-2026-11-11.md`: known app-wide problems. Do not re-log them; mark them "known, A3" etc. if seen.
- The shared components the module should use (ModalShell, GridCell `Cell`/`SelectCell`, `StatusBadge`, buttons, tables). Memory: prototypes and fixes reuse real components, never invented styling.

This app is **Operate mode**: scanability and consistency beat expression. Refine, do not redesign. A redesign needs the user's go-ahead (grill or prototype first).

## 3. Look at every screen

Staging, logins and tooling: memory notes `playwright-cli-setup`, `staging-e2e-playwright`; skill `playwright-cli`. Read-only: do not create or change data, except opening dialogs and cancelling them. Scripts go in `scratch/<module>-ui-<date>/`.

For each list, record, dialog, empty state and error state in the module, as a person who can see it all (usually `101@demo` / Super Admin), plus one plain employee if they see a different layout:

- Screenshot at **390, 768, 1366** wide. Dark mode once per screen if the app has it.
- Measure by script (same as the 2026-11-11 audit): control heights, font sizes, corner radius, gutters, gaps, sideways overflow (`scrollWidth > clientWidth`), tap targets under 40px on phone, text under 12px.
- Compare against DESIGN.md and against the same kind of screen elsewhere (another module's list, another modal). "Different from its siblings" is a finding even if it looks fine alone.

Things that count as **bad layout**: sideways scroll, cut-off text or buttons, filter rows that wrap into a mess, tables inside table rows (memory: no nested tables; detail panes as one-line liners), wasted empty space beside cramped content, actions far from what they act on, required fields without a red asterisk, headers that do not stick on long lists, dialogs taller than the phone screen without scrolling.

Every finding needs evidence: a screenshot path, a measured number, or the selector. "Code only" is allowed but say so.

## 4. Write the tracker

`docs/<module>-ui-tracker-<YYYY-MM-DD>.md` (name must contain `ui-` and `tracker`: the picker reads it). Shape:

- Header: what was checked, commit, widths, logins. "Not covered".
- Severity: **P1** broken at some width (overflow, unreachable button, unreadable), **P2** clearly different from the house style or a bad layout, **P3** polish.
- Summary table that adds up.
- Two sections: **A. Not the same** (ID / Sev / Screen / What differs / Should be (DESIGN.md or sibling) / Evidence / Fix) and **B. Bad layout** (ID / Sev / Screen / Width / Problem / Evidence / Fix).
- "What already looks right", and "Decisions for the user" for anything that needs a choice.

Short sentences, everyday words (CLAUDE.md).

## 5. Fix

Branch `ui/<module>-sweep-<date>` from `origin/staging`.

- Fix all P1 and P2 in this pass with the impeccable sub-commands that fit: `adapt` for widths, `layout` for spacing and hierarchy, `polish` for the final pass, `typeset` only for size drift. Read impeccable's `craft-floor.md` before the first edit.
- Fix at the **shared component** when several screens share the problem; fix the screen only when it is the odd one out. Prefer pulling a screen onto an existing shared component over adding a new variant.
- No change in behaviour, copy or data. Keep the team's words (memory: no invented meanings). If a fix needs a choice (two fair options), stop and ask with the consequence of each.
- Mark each tracker row **Fixed** or leave it Open with a reason. P3 may wait.
- Re-screenshot the fixed screens at the three widths once (impeccable: one inspect round, one confirm round, then stop). Run only the tests for touched files (memory: no local full suite).

## 6. Commit and PR

Commit tracker + fixes, commit subject starts with `ui sweep(<module>):` (the picker looks for "ui sweep"). PR into `staging` with the `pr` skill template, before/after screenshots listed by path. Never merge it yourself. No GitHub spec or tickets unless the user asks, or there are findings left Open that need a decision; then file them like `e2e-module-sweep` step 5.

## Report

The module, counts (P1/P2/P3, fixed vs open), the three worst things found, the PR link, and what was not covered. Short.
