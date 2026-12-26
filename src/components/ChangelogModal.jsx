import React, { lazy, Suspense, useState, useEffect, useMemo, useRef } from "react";
import { useNavigate } from "react-router";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Sparkles } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { supabase } from "@/lib/supabase";
import allChangelog from "@/data/changelog.json";
import { visibleEntries } from "../../scripts/lib/changelog.mjs";
import { isStaging } from "@/lib/appEnv";
import {
  compareVersions,
  latestEntries,
  newerVersion,
  setUnreadVersion,
  unseenEntries,
} from "@/utils/changelogAccess";
import { formatManilaDate, formatManilaDateTime, parseManilaDate } from "@/lib/manilaDate";
import { REELS } from "@/components/release-notes/reels";
import { releaseReelService } from "@/services/releaseReelService";

const ReelInvite = lazy(() => import("@/components/release-notes/reels/ReelInvite"));

const changelog = visibleEntries(allChangelog, isStaging);

// When the entry went out, in Manila: "Dec 1, 2026 · 11:08 PM" when it carries a
// `time` (add-changelog stamps one), or just "Dec 1, 2026" for older entries.
function releasedWhen({ date, time }) {
  if (!date) return null;
  const day = parseManilaDate(date);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time ?? "")) {
    return { label: formatManilaDate(day), iso: date };
  }
  const [hours, minutes] = time.split(":").map(Number);
  const at = new Date(day.getTime() + (hours * 60 + minutes) * 60_000);
  return { label: formatManilaDateTime(at), iso: `${date}T${time}+08:00` };
}

function ChangeList({ changes, className }) {
  return (
    <ul className={className}>
      {changes.map((change, index) => (
        <li key={index} className="flex gap-3 text-sm text-foreground/80 leading-relaxed">
          <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-foreground/30" />
          <span>{change}</span>
        </li>
      ))}
    </ul>
  );
}

// One entry among several: its own title, when it went out, its version, and its changes.
function ListedEntry({ entry }) {
  const when = releasedWhen(entry);
  return (
    <section className="py-5 first:pt-0 last:pb-0">
      <h3 className="text-base font-medium text-foreground">{entry.title}</h3>
      <p className="mt-1 text-xs font-medium text-muted-foreground tabular-nums">
        {when && (
          <>
            <time dateTime={when.iso}>{when.label}</time>
            {" · "}
          </>
        )}
        Version {entry.version}
      </p>
      <ChangeList changes={entry.changes} className="mt-3 space-y-3" />
    </section>
  );
}

export default function ChangelogModal({ manualOpen = false, onManualClose = null }) {
  const { user, updateUserPreferences } = useAuth();
  const navigate = useNavigate();
  const [autoOpen, setAutoOpen] = useState(false);
  const [unseen, setUnseen] = useState({ entries: [], older: 0 });
  const [isUpdating, setIsUpdating] = useState(false);
  const [reading, setReading] = useState(false);
  const invite = useRef(null);

  const latestRelease = changelog[0];

  // Record the newest version as seen: on the person's row, and in this browser.
  const recordSeen = async () => {
    try {
      const { error } = await supabase
        .from("employees")
        .update({ last_seen_changelog_version: latestRelease.version })
        .eq("id", user.id);

      if (error) {
        console.error("Failed to update last_seen_changelog_version:", error);
      }
    } catch (err) {
      console.error("Error updating changelog version:", err);
    } finally {
      localStorage.setItem(`changelog_dismissed_${user.id}`, latestRelease.version);
      updateUserPreferences?.({ lastSeenChangelogVersion: latestRelease.version });
    }
  };

  useEffect(() => {
    if (!user || !latestRelease || manualOpen) return;

    // The newer of what the account and this browser last saw.
    const seen = newerVersion(
      user.lastSeenChangelogVersion,
      localStorage.getItem(`changelog_dismissed_${user.id}`),
    );
    if (seen && compareVersions(latestRelease.version, seen) <= 0) return;

    const found = unseenEntries(changelog, seen, user);
    if (found.entries.length) {
      setUnseen(found);
      setAutoOpen(true);
    } else {
      // Nothing new this person can open: no popup. Mark it seen and leave a
      // dot on Release Notes until they open it (spec #1000, E2).
      setUnreadVersion(user.id, latestRelease.version);
      recordSeen();
    }
  }, [user, latestRelease, manualOpen]);

  // Settings' What's New button lists the latest entries this person can open.
  const manualEntries = useMemo(
    () => (manualOpen && user ? latestEntries(changelog, user) : []),
    [manualOpen, user],
  );

  const handleDismiss = async () => {
    if (manualOpen && onManualClose) {
      onManualClose();
      return;
    }

    if (!user || !latestRelease) return;

    setIsUpdating(true);
    await recordSeen();
    setIsUpdating(false);
    setAutoOpen(false);
  };

  if (!latestRelease) return null;

  const isOpen = manualOpen || autoOpen;
  const listed = manualOpen ? manualEntries : unseen.entries;
  const entries = listed.length ? listed : [latestRelease];
  const older = manualOpen ? 0 : unseen.older;
  const single = entries.length === 1 ? entries[0] : null;
  const when = single && releasedWhen(single);

  // An entry with a `link` (the release's Release Notes page, ADR 0030)
  // offers it as the main button; dismissing still records the version seen.
  const link = entries.find((entry) => entry.link)?.link;
  const reelId = link && new URLSearchParams(link.split("?")[1]).get("reel");
  const linkedReel = REELS.find((r) => r.id === reelId);
  const answerOffer = (answer) =>
    linkedReel && !manualOpen && releaseReelService.recordOffer(linkedReel.id, "whats_new", answer).catch(() => {});
  // `at`: how far into the reel the popup had already played.
  const handleOpenLink = async (at) => {
    answerOffer("watch");
    await handleDismiss();
    navigate(link, linkedReel && { state: { reelFrom: { source: "whats_new", at } } });
  };
  const handleLater = () => {
    answerOffer("later");
    handleDismiss();
  };

  // A release with a reel shows it already playing (ADR 0030, amendment 2026-12-27); the list of
  // changes is one press away.
  const reel = !manualOpen && !reading && linkedReel;
  if (reel) {
    return (
      <Dialog open={isOpen} onOpenChange={(open) => !open && handleLater()}>
        <DialogContent
          showCloseButton={false}
          initialFocus={invite}
          className="gap-0 overflow-hidden border-border/60 bg-background p-0 shadow-xl max-md:![&>*]:shrink sm:max-w-3xl"
        >
          <DialogTitle className="sr-only">What&apos;s New</DialogTitle>
          <Suspense fallback={<div className="h-[38rem]" />}>
            <ReelInvite ref={invite} reel={reel} reels={REELS} onWatch={handleOpenLink} onLater={handleLater} onRead={() => setReading(true)} busy={isUpdating} />
          </Suspense>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && handleLater()}>
      <DialogContent showCloseButton={false} className="sm:max-w-md gap-0 p-0 border-border/60 shadow-xl overflow-hidden bg-background max-h-[calc(100dvh-2rem)] flex flex-col">
        <div className="flex flex-col flex-1 min-h-0 p-6 sm:p-8">

          {/* Header */}
          <div className="flex items-center gap-4 mb-6 shrink-0">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-muted border border-border/50 text-foreground shadow-sm shrink-0">
              <Sparkles className="h-6 w-6" />
            </div>
            <div className="min-w-0">
              <h2 className="text-xl font-semibold tracking-tight text-foreground">
                What's New
              </h2>
              {single ? (
                <>
                  {when && (
                    <p className="text-sm font-medium text-foreground/80 mt-0.5 tabular-nums">
                      <time dateTime={when.iso}>{when.label}</time>
                    </p>
                  )}
                  <p className="text-xs font-medium text-muted-foreground mt-0.5 tabular-nums">
                    Version {single.version}
                  </p>
                </>
              ) : (
                <p className="text-sm font-medium text-foreground/80 mt-0.5 tabular-nums">
                  {manualOpen
                    ? `The latest ${entries.length} updates`
                    : `${entries.length} updates since your last visit`}
                </p>
              )}
            </div>
          </div>

          {/* Body */}
          <div className="mb-6 min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1">
            {single ? (
              <>
                <h3 className="text-base font-medium text-foreground mb-4">
                  {single.title}
                </h3>
                <ChangeList changes={single.changes} className="space-y-4" />
              </>
            ) : (
              <div className="divide-y divide-border">
                {entries.map((entry) => (
                  <ListedEntry key={entry.version} entry={entry} />
                ))}
              </div>
            )}
            {older > 0 && (
              <p className="mt-5 border-t border-border pt-4 text-xs font-medium text-muted-foreground">
                {older} older {older === 1 ? "update is" : "updates are"} not shown.
              </p>
            )}
          </div>

          {/* Footer */}
          {link ? (
            <div className="flex shrink-0 flex-col gap-2">
              <Button
                className="w-full font-medium h-11 shadow-sm rounded-lg"
                onClick={() => handleOpenLink(0)}
                disabled={isUpdating}
              >
                {linkedReel ? "Watch what's new" : "See everything in Release Notes"}
              </Button>
              <Button variant="ghost" className="w-full h-10 font-medium text-muted-foreground" onClick={handleLater} disabled={isUpdating}>
                {isUpdating ? "Saving..." : "Continue to App"}
              </Button>
            </div>
          ) : (
            <Button
              className="w-full shrink-0 font-medium h-11 shadow-sm rounded-lg"
              onClick={handleDismiss}
              disabled={isUpdating}
            >
              {isUpdating ? "Saving..." : "Continue to App"}
            </Button>
          )}

        </div>
      </DialogContent>
    </Dialog>
  );
}
