# Accounts UI tracker (2026-12-02)

A UI sweep of the Accounts module on staging (`https://t3ckgroup-erp-staging.vercel.app`, `origin/staging` at `179e804c`). It checks whether the screens look the same as the rest of the app (DESIGN.md) and whether any layout breaks. It does not test business rules. Nothing was fixed.

**What was checked**

- Login (`/login`), with the empty-form error state.
- Reset password (`/reset-password`), opened without a reset link, so only the "Can't reset your password" state.
- Verify (`/verify/:token`) with a real overtime token (found) and a made-up token (Record Not Found).
- My Profile (`/profile`), top to bottom, and the Signature dialog (opened and closed with Esc).
- Widths 390 (phone), 768 (tablet) and 1366 (laptop band). Dark mode on Profile at 1366.
- Logins: `101@staging` (Super Admin) and `dani@staging` (a plain sales employee, who also sees the two task stat cards).
- Measured by script: control heights, text sizes, corner radius, sideways overflow, items off the right edge, tap targets under 40px on a phone. Scripts and screenshots: `scratch/accounts-ui-2026-12-02/` (not committed; screenshots in `shots/`).

**Not covered**

- Reset password with a real link (the "Set a new password" form). It needs a reset email, so it was only read in code.
- Forgot password and Change Password: both send an email, so they were not pressed.
- Google sign-in, the profile photo crop dialog (needs a file), the Upload / Random / Reset buttons.
- Verify's "Too many checks" state and other form types (only an overtime record was opened).
- Dark mode on the logged-out pages: they follow the in-app Theme setting, which a logged-out visitor does not have; Verify has no dark styles at all (see A3).

Spec: #1421 (tickets #1422, #1424, #1426, #1428, #1429).

Severity: **P1** broken at some width (cut off, unreachable, unreadable), **P2** clearly different from the house style or a bad layout, **P3** polish.

## Summary

| Sev | A. Not the same | B. Bad layout | Total |
|---|---|---|---|
| P1 | 0 | 0 | 0 |
| P2 | 7 | 4 | 11 |
| P3 | 2 | 2 | 4 |
| **Total** | **9** | **6** | **15** |

No screen scrolls sideways at any width.

Also seen but already logged in `docs/ui-consistency-tracker-2026-11-11.md` (not counted): small tap targets on a phone, "Copy ID" 48x18, "Change Password" 107x24, "Forgot password?" 107x26, Signature "Clear" 51x18, Verify footer link 196x18 (known **B3**); the "Default" chip on the banner preview is 10px (known **A10**); Profile cards pad 24-32px (known **A15**, folded into T3/T4 here).

## A. Not the same

| ID | Sev | Screen | What differs | Should be | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| A1 | P2 | Login, Reset password | Hand-sized fields and button: inputs 46px (`h-auto px-4 py-3 bg-mauve-3`), "Sign in" 46px with `px-12`. At 1366 "Sign in" (43px) sits next to the Google button (40px), so the pair is uneven. | Input 40px (`ui/input.jsx`), Button at its own size, no overrides. | Measured 46px at 390/768, 43 vs 40 at 1366. `login/index.jsx:182,206,241`, `reset-password/index.jsx:321,344,360` | Use the shared Input and Button with no size classes; match the Google button height. | #1422 |
| A2 | P2 | Reset password (both states) | Card has a 21.6px corner and 32px padding; "Back to login" is a hand-built link, 50px tall, 16px bold, 16.8px corner. | Card `xl` corner and 16px padding; buttons from `Button` (outline). | `shots/reset-768.png`; measured 50px. `reset-password/index.jsx:277,292,305` | Card + `Button variant="outline" asChild`. | #1422 |
| A3 | P2 | Verify (found and not found) | Its own colours in hex (`#F7F7F5`, `#37352F`, `#E9E9E7`, `bg-white`, emerald) and 9.6px corners. It ignores the Radix scale, so it has no dark mode. | Scale-Step Rule: Radix steps or tokens only (DESIGN.md). | `shots/verify-ok-1366.png`, `shots/darkverify-1366.png` (same as light). `components/verify/VerifiedRecordPreview.jsx:131-200` | Swap hex for mauve/green steps and tokens; Button for "Sign In to Portal". | #1424 |
| A4 | P2 | Verify (found) | The status shows the raw code "APPROVED_PAID". | StatusBadge with the words the app already uses for that status. | `shots/verify-ok-390.png` | Use StatusBadge and its existing label; no new words. | #1424 |
| A5 | P2 | My Profile: Add Signature, Upload, Random, Reset | Round pill buttons, uppercase 11px tracked text, 31px tall. | Buttons are 32px, 12px corner, sentence case (DESIGN.md "Buttons"); uppercase tracked text is for labels only. | Measured 31px, radius full. `profile/index.jsx:414` and the personalization buttons | Plain `Button size="sm" variant="outline"`, keep the words. | #1426 |
| A6 | P2 | Signature dialog | Hand-built header (14px uppercase title, 26px close), "Save Signature" 44px (`h-11 rounded-xl shadow-md`), full width. | Dialog/ModalShell title and footer: 32px buttons, title case title like other dialogs. | `shots/sig-1366.png`; measured 44px. `components/profile/SignatureCaptureModal.jsx:146-249` | Use the shared dialog header and footer. | #1429 |
| A7 | P3 | Login, Reset password titles | Titles are weight 700. | Titles are weight 900 (DESIGN.md "Weight-Not-Size"). | `login/index.jsx:165`, `reset-password/index.jsx:278,308` | `font-black`. | #1422 |
| A8 | P2 | Login, Reset password (set-new form) | Email, Password, New Password, Confirm Password are required but show no red asterisk. | Every required field shows the red asterisk (FieldBox `required`). | `login/index.jsx:176,200`, `reset-password/index.jsx:315,338` (reset form code only) | Pass `required` to FieldBox. | #1422 |
| A9 | P3 | My Profile, System ID | The row has the label "SYSTEM ID" but shows only a "Copy ID" link, no value. | A label names the value beside it (DESIGN.md "Label-Is-A-Key"). | `shots/profile-101-390.png` | Show the ID (mono, cut short) with the copy button beside it. | #1426 |

## B. Bad layout

| ID | Sev | Screen | Width | Problem | Evidence | Suggested fix | Ticket |
|---|---|---|---|---|---|---|---|
| B1 | P2 | My Profile, Dashboard personalization | all | Cards inside a card inside the page: the section card holds a Live preview card, Profile photo card, Dashboard banner card and Quote card. At 390 the inner content is 281px of a 390 screen. | Measured cards at 390: outer 357px, inner 323px, innermost 281px. `shots/profile-101-390-p2.png` | One card for the section; the four parts become plain blocks with a divider. | #1428 |
| B2 | P2 | My Profile, Dashboard banner and Quote | 1366 | Upload / Random / Reset wrap, so Reset sits alone on a second line, and the two side-by-side cards differ in height. The "0/100" counter sits by the buttons, far from the quote box it counts. | `shots/profile-101-1366-p1.png` | Keep the three buttons on one row (or under the title); put the counter under the quote box. | #1428 |
| B3 | P2 | My Profile, ID card | 1366 | The ID card is 468px tall to match the right column, so the avatar floats in the middle with about 150px empty above and below. | `shots/profile-dani-1366.png`; measured 265x468. | Top-align the card's content, or let the card take its own height. | #1426 |
| B4 | P2 | Signature dialog | 390 | The dialog fills the phone (844px) but its content ends at about 355px. The box to sign in with a finger is only about 130px tall. | `shots/sig-390.png` | On a phone let the drawing box grow into the free height; keep Save at the bottom. | #1429 |
| B5 | P3 | Verify (found) | all | Empty rows are shown: "Treated as" with no value, and "By:" with no name. | `shots/verify-ok-390.png` | Hide a row when it has no value. | #1424 |
| B6 | P3 | Login | 390 | The form has 32px side padding (`px-8`), not the 16px page gutter, so the fields are 326px wide on a 390 phone. | Measured left 32px. `login/index.jsx:161` | `px-4` below `sm`. | #1422 |

## What already looks right

- Nothing scrolls sideways on any screen at 390, 768 or 1366.
- Profile's page title, gutter (16px on a phone) and dark mode match the rest of the app; the 32px phone gutter from the 2026-11-11 audit is gone.
- Field labels on Login and Reset are the shared 11px FieldBox labels; error messages sit under each field with `role="alert"`.
- The Signature dialog's Draw / Upload a Photo switch is the shared TabGroup pill.
- The plain employee sees the same layout as the Super Admin, plus two stat cards that line up with the column.

## Decisions for the user

- **Login and Reset sizes.** Keep a slightly larger "front door" (one agreed size, for example 40px fields and a 40px Sign in to match Google), or use the in-app 40px field and 32px button exactly. T1 assumes the in-app sizes unless told otherwise.
- **Verify look.** It is a public page for outsiders. It can join the app's mauve look (A3), or keep a separate "paper" look on purpose; if so, DESIGN.md should say so and only A4/B5 remain.
