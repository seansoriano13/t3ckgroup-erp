// Sticky column headings for a long list (spec #1471). Spread the three
// parts onto the table frame, the <Table containerClassName> and the <Table
// className>. From 768px the scroller gets its own height, so the heading row
// sticks inside it whatever the width, and the first column keeps its own stick.
export const STICKY_HEAD_FRAME = "overflow-clip rounded-2xl border border-border bg-card";
export const STICKY_HEAD_CONTAINER = "md:max-h-[calc(100dvh-14rem)] md:overflow-y-auto";
export const STICKY_HEAD_CLASS =
  "md:[&_thead_th]:sticky md:[&_thead_th]:top-0 md:[&_thead_th]:z-[3] md:[&_thead_th]:bg-muted";
