import { useEffect, useState } from "react";
import { Navigate, Outlet, useLocation } from "react-router";
import { routeTitle } from "../lib/routeTitle";
import { PAPER_CHECK_PATH } from "../constants/paperCheck";
import { useUsageTracker } from "../hooks/useUsageTracker";
import { useWhosInChannel } from "../hooks/useWhosInChannel";
import SideNav from "../components/SideNav";
import RouteProgress from "../components/RouteProgress";
import { useAuth } from "../context/AuthContext";
import { isResetPasswordPath } from "../lib/recoveryLink";
import IssuedPasswordBanner from "../components/IssuedPasswordBanner";
import MemoBanner from "../components/memos/MemoBanner";
import ActivityBanner from "../components/activity-banner/ActivityBanner";

import { useCalendarFullScreenOn } from "../lib/calendarFullScreen";
import PageLoading from "@/components/ui/PageLoading";
import ConnectionProblem from "../components/ConnectionProblem";
import { lazyWindow, prefetchWindowsWhenIdle } from "@/lib/lazyWindow";
import { compareVersions, newerVersion } from "@/utils/changelogAccess";

// What's New and the release list it reads (changelog.json) load only when this
// build's release is newer than the one the person last saw.
const ChangelogModal = lazyWindow(() => import("../components/ChangelogModal"), {
  name: "ChangelogModal",
  openProp: null,
  prefetch: false,
  quiet: true,
});

// The newer of what the account and this browser last saw (ChangelogModal reads the same two).
function lastSeenRelease(user) {
  let local = null;
  try {
    local = localStorage.getItem(`changelog_dismissed_${user.id}`);
  } catch {
    // Storage is not available: the account's record is enough.
  }
  return newerVersion(user.lastSeenChangelogVersion, local);
}

function isChangelogDue(user) {
  if (!user) return false;
  const seen = lastSeenRelease(user);
  return !seen || compareVersions(__APP_SEMVER__, seen) > 0;
}

export default function AppLayout() {
  const { user, isAuthLoading, connectionProblem } = useAuth();
  const location = useLocation();
  const calendarFullScreen = useCalendarFullScreenOn();
  // Once due, What's New stays mounted, so it can close itself after it marks the release seen.
  const [isChangelogShown, setIsChangelogShown] = useState(false);
  if (!isChangelogShown && isChangelogDue(user)) setIsChangelogShown(true);

  // After sign-in, the windows' code is fetched quietly while the browser is idle.
  const isSignedIn = Boolean(user);
  useEffect(() => (isSignedIn ? prefetchWindowsWhenIdle() : undefined), [isSignedIn]);

  useEffect(() => {
    document.title = routeTitle(location.pathname);
  }, [location.pathname]);

  // Counts the pages this person opens by their plain name (never the address); sent in batches.
  useUsageTracker(location.pathname, Boolean(user));

  // In now and the green dot (#1961): joined once here, for as long as someone is signed in.
  useWhosInChannel(user?.id);

  // Editor screens fill the frame instead of sitting in the centred page
  // column: a canvas that pans and zooms wants every pixel of it, and its own
  // floating toolbar already says what a page header would.
  // `/flow-versions/:id` is the same shape: a read-only Flow Snapshot, panned
  // and zoomed, opened from the version badge on an SOR.
  //
  // `/sors` joins them (issue #206, renamed by ADR 0024): the register is
  // something you pan or scan across (a board, a large list), not a form. Its
  // Commission pages are ordinary pages and stay centred.
  //
  // The legacy `/crm` and `/opportunities` paths are not listed: they render a
  // redirect, never the register, so the frame they would briefly get does not
  // matter and naming them here would only be one more place to keep in step.
  const isFullBleed =
    calendarFullScreen ||
    location.pathname.startsWith("/super-admin/flow-canvas") ||
    location.pathname.startsWith("/flow-versions/") ||
    // Only the register itself: a wrong /sors/... link shows the "Page not found" page, which
    // needs its usual margins. The Commission pages under /sors stay ordinary pages too.
    /^\/sors\/?$/.test(location.pathname);

  if (
    location.pathname === "/login" ||
    isResetPasswordPath(location.pathname) ||
    location.pathname.startsWith("/verify/") ||
    // The supplier's private accreditation page (#1548): no login.
    location.pathname === "/accreditation" ||
    // The supplier's paper check (#2007): no login.
    location.pathname === PAPER_CHECK_PATH
  ) {
    return <Outlet />;
  }

  if (isAuthLoading) {
    return (
      <div className="flex min-h-svh items-center justify-center bg-mauve-2">
        <PageLoading label="portal" className="py-0" />
      </div>
    );
  }

  // Landing on any route while logged out has to end at the login screen.
  // Individual pages wrap themselves in ProtectedRoute for role checks, but
  // several never did, and those rendered a nav-less shell that stranded the
  // visitor until they hand-edited the URL back down to the root.
  // Signed in, but the database could not be reached to read who this is:
  // keep the session and say so, instead of sending them to the sign-in page.
  if (!user && connectionProblem) return <ConnectionProblem />;

  if (!user) {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: `${location.pathname}${location.search}${location.hash}` }}
      />
    );
  }

  return (
    <div className="flex h-dvh flex-col md:flex-row bg-mauve-2 font-sans overflow-hidden">
      <RouteProgress />
      {!calendarFullScreen && <SideNav />}
      {isChangelogShown && <ChangelogModal />}

      <main className="flex-1 flex flex-col min-w-0 bg-background md:my-2 md:mr-2 md:ml-2 md:rounded-2xl border-l md:border border-border shadow-sm overflow-hidden relative z-10 transition-transform">
        {/* The Activity banner (#1594) sits above the page frame, so full-screen pages show it too. */}
        <ActivityBanner />
        {/* One tree for both shapes, so the page keeps its place when the frame flips (Calendar
            full screen does that while the page is open). Two different trees remounted the page,
            and the Calendar's own hook ends full screen when it unmounts: the button did nothing.
            `contents` gives the full-bleed shape no box of its own, so the page sits directly in
            the frame as before. */}
        <div className={isFullBleed ? "flex-1 min-h-0 overflow-hidden" : "flex-1 overflow-y-auto custom-scrollbar"}>
          <div className={isFullBleed ? "contents" : "wrapper pt-4 px-4 md:pt-6 md:px-6 laptop:pt-4"}>
            {!isFullBleed && <IssuedPasswordBanner />}
            {!isFullBleed && <MemoBanner />}
            <Outlet />
          </div>
        </div>
      </main>
    </div>
  );
}
