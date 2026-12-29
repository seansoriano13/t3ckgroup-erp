# ADR 0068: One record, one form over it, one small confirmation

## Status
Accepted (2026-12-28), from spec #2017.

## Context

Windows opened on top of windows, up to three deep: an SOR, a Purchase Request over it, a form over that, and
a question over the form. People lost track of what closing one would go back to.

## Decision

- At most three things are open at once: one record window, one form or side panel over it, and one small
  confirmation.
- A record opened from a record **replaces** it. The new window has a Back button that names where it goes
  ("Back to SOR ..."). Back, in the window or in the browser, returns to the first record on the tab it was on.
- Closing the second record returns to the page, not to the first record.
- A link to a record opens it alone, with no Back button.
- Unsaved work is asked about before its window is replaced.
- A form that needs another form becomes a step inside the first.
- The shared window components keep the limit. Going past it fails a test and warns in development. In
  production the window still opens, so nobody is ever blocked by this rule.
- Menus, tooltips, toasts and the image viewer do not count.

## Considered options

- **Leave it to each screen.** Rejected: that is how windows ended up three deep.
- **Refuse to open one window too many.** Rejected: a missed spot would stop a person's work.

## Consequences

- A new screen that opens a window over a form has to choose: a step inside the form, or replacing it.
