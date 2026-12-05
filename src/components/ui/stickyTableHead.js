// Sticky column headings for a long list (spec #1471). Spread the parts onto
// the table frame, the <Table containerClassName> and the <Table className>.
// The frame must sit in a PageShell `frame="full"` body, directly or inside
// STICKY_HEAD_STACK (for a list with its own search box above it). From 768px
// it takes at most the height left in that body: the table scrolls inside it,
// the headings stick to its top and a pager stays at its bottom. A short list
// keeps its own height. The two child selectors are Table's own wrappers.
export const STICKY_HEAD_STACK = "md:flex md:max-h-full md:flex-col";
export const STICKY_HEAD_FRAME =
  "overflow-clip rounded-2xl border border-border bg-card md:flex md:max-h-full md:min-h-0 md:flex-col " +
  "md:[&>div:first-child]:flex md:[&>div:first-child]:min-h-0 md:[&>div:first-child]:flex-col " +
  "md:[&>div:first-child>div:first-child]:flex md:[&>div:first-child>div:first-child]:min-h-0 md:[&>div:first-child>div:first-child]:flex-col " +
  "md:[&>div:not(:first-child)]:shrink-0";
export const STICKY_HEAD_CONTAINER = "md:min-h-0 md:overflow-y-auto";
export const STICKY_HEAD_CLASS =
  "md:[&_thead_th]:sticky md:[&_thead_th]:top-0 md:[&_thead_th]:z-[3] md:[&_thead_th]:bg-muted " +
  // The corner heading stays above the sticky first column (Table gives that column z-[1], a stronger selector).
  "md:[&_thead_tr>:first-child]:z-[4]!";
