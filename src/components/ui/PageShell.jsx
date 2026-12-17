import PageContainer from "./PageContainer";
import PageHeader from "./PageHeader";

/** PageContainer width per `frame`. */
const FRAME_WIDTH = { centred: "7xl", narrow: "4xl", full: "full" };

/**
 * The Page skeleton (ADR 0029, DESIGN.md "Pages → PageShell").
 *
 * Slots render in one fixed order — `banner` (only the Dashboard's greeting),
 * header (title, description, `action`),
 * `tabs` (level 1), `toolbar` (level 2 pills, filter bar, display toggle),
 * body — whatever order a Page passes them in. A Page cannot reorder them.
 *
 * `frame` is "centred" (default, the wrapper), "narrow" (the Config type: a
 * narrow centred column for settings rows and forms) or "full"; full-width
 * stays an explicit per-route choice. A full frame fills the app frame: the header,
 * tabs and toolbar stay put and the body is the scroll region (a Board inside
 * it sizes itself to the body and scrolls its own columns). The body is
 * `children` (or `body`).
 *
 * `hideHeader` drops the header (a Page's full-screen mode).
 *
 * Phone behaviour lives here: the header stacks, the tabs strip scrolls
 * sideways (TabGroup), the toolbar wraps.
 */
export default function PageShell({
  title,
  description,
  banner,
  action,
  tabs,
  toolbar,
  body,
  children,
  frame = "centred",
  hideHeader = false,
  className = "",
}) {
  const full = frame === "full";
  const pinned = full ? "shrink-0" : "";

  return (
    <PageContainer
      maxWidth={FRAME_WIDTH[frame] ?? "7xl"}
      fill={full}
      spaceY="4"
      className={`laptop:space-y-3 ${className}`}
    >
      {banner && <div className={pinned}>{banner}</div>}
      {!hideHeader && (
        <PageHeader title={title} description={description}>
          {action}
        </PageHeader>
      )}
      {tabs && (
        <div data-testid="page-tabs" className={`max-w-full overflow-x-auto ${pinned}`}>
          {tabs}
        </div>
      )}
      {toolbar && (
        <div
          data-testid="page-toolbar"
          // From 768px the pills and the FilterBar share one row; if they
          // cannot fit, the pills take the first row and the FilterBar the
          // second (flex-wrap), so a squeezed FilterBar never stacks its
          // controls in a narrow column beside the pills. Never three rows. A last child that must keep its
          // own size (pills, not a FilterBar) sets `data-toolbar-no-stretch`.
          className={`flex flex-wrap items-center gap-3 md:[&>*:last-child:not(:first-child):not([data-toolbar-no-stretch])]:min-w-[min(100%,28rem)] md:[&>*:last-child:not(:first-child):not([data-toolbar-no-stretch])]:flex-1 ${pinned}`}
        >
          {toolbar}
        </div>
      )}
      <div
        data-testid="page-body"
        className={full ? "custom-scrollbar min-h-0 flex-1 overflow-y-auto" : undefined}
      >
        {body ?? children}
      </div>
    </PageContainer>
  );
}
