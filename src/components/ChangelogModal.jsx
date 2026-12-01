import React, { useState, useEffect } from "react";
import { useNavigate } from "react-router";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Sparkles } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { supabase } from "@/lib/supabase";
import allChangelog from "@/data/changelog.json";
import { visibleEntries } from "../../scripts/lib/changelog.mjs";
import { isStaging } from "@/lib/appEnv";
import { entryTouchesUser, setUnreadVersion } from "@/utils/changelogAccess";
import { formatManilaDate, formatManilaDateTime, parseManilaDate } from "@/lib/manilaDate";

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

export default function ChangelogModal({ manualOpen = false, onManualClose = null }) {
  const { user, updateUserPreferences } = useAuth();
  const navigate = useNavigate();
  const [autoOpen, setAutoOpen] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);

  const latestRelease = changelog[0];

  // Record the version as seen: on the person's row, and in this browser.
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

    const localDismissedVersion = localStorage.getItem(`changelog_dismissed_${user.id}`);

    if (
      user.lastSeenChangelogVersion !== latestRelease.version &&
      localDismissedVersion !== latestRelease.version
    ) {
      if (entryTouchesUser(latestRelease, user)) {
        setAutoOpen(true);
      } else {
        // Not about anything this person can open: no popup. Mark it seen and
        // leave a dot on Release Notes until they open it (spec #1000, E2).
        setUnreadVersion(user.id, latestRelease.version);
        recordSeen();
      }
    }
  }, [user, latestRelease, manualOpen]);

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

  // An entry with a `link` (the release's Release Notes page, ADR 0030)
  // offers it as the main button; dismissing still records the version seen.
  const handleOpenLink = async () => {
    await handleDismiss();
    navigate(latestRelease.link);
  };

  if (!latestRelease) return null;

  const isOpen = manualOpen || autoOpen;
  const when = releasedWhen(latestRelease);

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && handleDismiss()}>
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
              {when && (
                <p className="text-sm font-medium text-foreground/80 mt-0.5 tabular-nums">
                  <time dateTime={when.iso}>{when.label}</time>
                </p>
              )}
              <p className="text-xs font-medium text-muted-foreground mt-0.5 tabular-nums">
                Version {latestRelease.version}
              </p>
            </div>
          </div>

          {/* Body */}
          <div className="mb-6 min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1">
            <h3 className="text-base font-medium text-foreground mb-4">
              {latestRelease.title}
            </h3>
            <ul className="space-y-4">
              {latestRelease.changes.map((change, index) => (
                <li key={index} className="flex gap-3 text-sm text-foreground/80 leading-relaxed">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-foreground/30" />
                  <span>{change}</span>
                </li>
              ))}
            </ul>
          </div>

          {/* Footer */}
          {latestRelease.link ? (
            <div className="flex shrink-0 flex-col gap-2">
              <Button
                className="w-full bg-foreground text-background hover:bg-foreground/90 font-medium h-11 shadow-sm transition-all rounded-lg"
                onClick={handleOpenLink}
                disabled={isUpdating}
              >
                See everything in Release Notes
              </Button>
              <Button variant="ghost" className="w-full h-10 font-medium text-muted-foreground" onClick={handleDismiss} disabled={isUpdating}>
                {isUpdating ? "Saving..." : "Continue to App"}
              </Button>
            </div>
          ) : (
            <Button 
              className="w-full shrink-0 bg-foreground text-background hover:bg-foreground/90 font-medium h-11 shadow-sm transition-all rounded-lg" 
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
