import { lazy, Suspense, useCallback } from "react";
import { useLocation, useSearchParams } from "react-router";
import ProtectedRoute from "../../components/ProtectedRoute.jsx";
import PageShell from "../../components/ui/PageShell";
import DesktopNotice from "@/components/ui/DesktopNotice";
import TabGroup from "../../components/ui/TabGroup";
import ReleaseNotesSection, { ReleaseNotesOverview } from "../../components/release-notes/ReleaseNotesView";
import { RELEASE, SECTIONS } from "../../components/release-notes/content";
import { REELS } from "../../components/release-notes/reels";
import ReelShelf from "../../components/release-notes/reels/ReelShelf";
import { useReleaseReels } from "../../components/release-notes/reels/useReleaseReels";

const ReelViewer = lazy(() => import("../../components/release-notes/reels/ReelViewer"));

const OVERVIEW = "overview";

/**
 * Release Notes — what changed in the ERP, for every employee (ADR 0030).
 * Tool page type. It opens on the Overview (every change as one line), then
 * one level-1 tab per area. `?tab=` links to a tab and `?open=` to one row in
 * it, so the What's new popup and announcements can link straight there.
 * Above the Overview are the release reels, and `?reel=` opens one, so What's
 * New can start a reel straight away.
 * Every screen on it is the real component fed Sample Data, or a recording of
 * one; the page's own records are only what people do with the reels.
 */
export default function ReleaseNotesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { state } = useLocation();
  const section = SECTIONS.find((s) => s.key === searchParams.get("tab"));
  const open = searchParams.get("open") ?? undefined;

  const go = (tab, row, { replace }) =>
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("tab", tab);
        if (row) next.set("open", row);
        else next.delete("open");
        return next;
      },
      { replace },
    );

  const askedFor = searchParams.get("reel");
  const reel = REELS.find((r) => r.id === askedFor);
  // The feed steps through reels on one history entry, so the phone's Back closes it. `reelFrom` says
  // how it was opened; it travels beside the address, so a copied link never carries it.
  const showReel = useCallback(
    (id, { replace = true, reelFrom } = {}) =>
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (id) next.set("reel", id);
          else next.delete("reel");
          next.delete("comment");
          return next;
        },
        { replace, state: reelFrom ? { reelFrom } : id ? state : null },
      ),
    [setSearchParams, state],
  );
  const mine = useReleaseReels();

  return (
    <ProtectedRoute>
      <PageShell
        title="Release Notes"
        description={`${RELEASE.title}. ${RELEASE.window}`}
        tabs={
          <TabGroup
            variant="underline"
            tabs={[{ value: OVERVIEW, label: "Overview" }, ...SECTIONS.map(({ key, label }) => ({ value: key, label }))]}
            activeTab={section?.key ?? OVERVIEW}
            onChange={(value) => go(value, null, { replace: true })}
          />
        }
      >
        <DesktopNotice className="mb-4">Demo screens are best on desktop.</DesktopNotice>
        {section ? (
          <ReleaseNotesSection key={`${section.key}:${open ?? ""}`} section={section} defaultOpen={open} />
        ) : (
          // From the Overview a line is a step forward, so Back returns to it.
          <>
            {askedFor && !reel && (
              <p className="mb-4 text-sm text-muted-foreground">That reel is from an older release and is no longer here. These are the latest.</p>
            )}
            <ReelShelf
              reels={REELS}
              watched={mine.watched}
              saved={mine.saved}
              comments={mine.comments}
              onOpen={(id) => showReel(id, { replace: false, reelFrom: { source: "release_notes" } })}
            />
            <ReleaseNotesOverview sections={SECTIONS} onOpen={(tab, row) => go(tab, row, { replace: false })} />
          </>
        )}
        {reel && (
          <Suspense fallback={null}>
            <ReelViewer
              // A notice pressed while a reel is open starts the viewer again on its own reel.
              key={state?.reelFrom?.key}
              reels={REELS}
              reelId={reel.id}
              from={state?.reelFrom}
              commentId={searchParams.get("comment")}
              onReel={showReel}
              onClose={() => showReel(null)}
            />
          </Suspense>
        )}
      </PageShell>
    </ProtectedRoute>
  );
}
