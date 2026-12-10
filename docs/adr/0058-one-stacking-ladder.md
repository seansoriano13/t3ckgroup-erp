# ADR 0058 — One stacking ladder for everything that floats

## Status

Accepted 2026-12-10, from the hotfix for the blurred Broadcast window.

## Context

On prod, opening Broadcast blurred the whole screen, the window included. The
window was written `z-70`. The shared Dialog read a window's layer only when it was
spelled `z-[70]`, so its backdrop stayed at 80, above the window. The Registration
form in the flow canvas had the same mistake.

The cause was wider than one spelling. Layers were raw numbers chosen file by file:
87 of them above 30, from 40 to 99,999,999. A dialog sat at 80 and a menu at 10,001
or 1,000,000. A tooltip sat under the image viewer it was shown in. Nothing said
which number a new overlay should use, and nothing stopped the next guess.

## Decision

- **One ladder**, lowest first:
  `bar` 40 (fixed page bars) → `nav` 50 (side menu) → `drawer` 60 →
  `record` 70 (record windows) → `record-drawer` 75 (a drawer over a record window) →
  `dialog` 80 → `dialog-over` 90 (a dialog opened from a dialog, the chat window) →
  `floating` 95 (a floating tool window) → `popover` 100 (menus, select lists, date
  pickers) → `cover` 110 (loading screen, image viewer, drag preview) → `tooltip` 120 →
  `banner` 130 (staging) → `toast` 140.
- **The numbers live once**, in the `@theme static` block of `src/index.css`. Each line
  makes a `z-<name>` class. `src/lib/layers.js` lists the names for code, and
  `layerZ(name)` gives `var(--z-index-<name>)` for a style object (react-select, the
  toaster, a portalled menu).
- **Windows take a layer name, not a class.** Dialog, Drawer, ModalShell,
  ConfirmDialog and SidePanel have a `layer` prop. The backdrop gets the same layer as
  its window, and the layer class goes last, so a z class in `className` cannot pull
  the window under its own backdrop.
- **Raw numbers stay inside one component.** A plain number up to 30 (`z-10`,
  `z-[1]`) only orders things within a component. Lint (`local/no-raw-z-index`)
  refuses any higher number, any arbitrary `z-[...]` value and any `zIndex` above 30
  in a style object. It is part of the `lint:primitives` gate in CI and cannot be
  switched off inline.

## Consequences

- A new overlay picks a layer from the ladder. If none fits, the ladder gets a new
  line in `src/index.css` and `src/lib/layers.js`, and this ADR is amended.
- Windows on the same layer stack in the order they open (later is on top).
- A few orders changed on purpose: tooltips now sit above the image viewer, and the
  loading screen covers open menus. Before, both were the other way round.
