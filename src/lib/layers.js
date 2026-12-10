/**
 * The stacking ladder (ADR 0058): every layer that floats over the page, lowest first.
 * The numbers live in one place, the `@theme static` block in src/index.css, which
 * makes a `z-<name>` class for each. Lint (local/no-raw-z-index) refuses a raw
 * z-index above 30 anywhere else, so a new overlay has to pick a layer here.
 */
export const LAYERS = [
  "bar",
  "nav",
  "drawer",
  "record",
  "record-drawer",
  "dialog",
  "dialog-over",
  "floating",
  "popover",
  "cover",
  "tooltip",
  "banner",
  "toast",
];

/** The class for each layer, written out in full so Tailwind sees every one. */
export const LAYER_CLASS = {
  bar: "z-bar",
  nav: "z-nav",
  drawer: "z-drawer",
  record: "z-record",
  "record-drawer": "z-record-drawer",
  dialog: "z-dialog",
  "dialog-over": "z-dialog-over",
  floating: "z-floating",
  popover: "z-popover",
  cover: "z-cover",
  tooltip: "z-tooltip",
  banner: "z-banner",
  toast: "z-toast",
};

function assertLayer(name) {
  if (!LAYER_CLASS[name]) throw new Error(`Unknown layer "${name}". Pick one of: ${LAYERS.join(", ")}.`);
}

/** The class for a layer name, e.g. `layerClass("record")` is `z-record`. */
export function layerClass(name) {
  assertLayer(name);
  return LAYER_CLASS[name];
}

/** For a style object (inline styles, react-select, the toaster): `zIndex: layerZ("popover")`. */
export function layerZ(name) {
  assertLayer(name);
  return `var(--z-index-${name})`;
}
