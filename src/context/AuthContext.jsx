import { useEffect, useRef, createContext, useState, useContext } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { employeeService } from "../services/employeeService.js";
import { storageService } from "../services/storageService.js";
import toast from "react-hot-toast";
import { useRowRealtime } from "../hooks/useTableRealtime.js";
import { supabase } from "../lib/supabase.js";
import { isRecoveryActive } from "../lib/recoveryFlag.js";
import { isResetPasswordPath } from "../lib/recoveryLink.js";
import {
  CONNECTION_PROBLEM_MESSAGE,
  INACTIVE_NOTICE_KEY,
  NOT_ACTIVE_MESSAGE,
} from "../utils/inactiveAccount.js";
import { setErrorTrackingUser } from "../lib/errorTracking.js";
import { disablePushNotifications } from "../utils/pushNotifications.js";

const AuthContext = createContext(null);
const PROFILE_CACHE_KEY = "t3ck_user_profile";
const HTTP_URL_RE = /^https?:\/\//i;

/**
 * How long a read profile is trusted before a tab return or a token refresh
 * reads it again. Reading it is seven requests, and it used to happen on every
 * tab return: about a quarter of all prod traffic on 2026-12-09, part of the
 * burst that ran the database out of memory. A changed role or list still
 * shows within ten minutes, or at once on a page reload.
 */
/** How long a sign-out waits for this browser's push subscription to be removed. */
const PUSH_OFF_WAIT_MS = 3000;

export const PROFILE_REFRESH_MS = 10 * 60 * 1000;
/** After a failed read, wait this long before trying again, so a struggling database is not asked on every tab return. */
export const PROFILE_RETRY_MS = 60 * 1000;
/**
 * When a read fails and this browser has no saved profile to fall back on,
 * the app tries again by itself after these waits (the last one repeats), so
 * a person who just signed in is not stuck while the database recovers.
 */
export const PROFILE_FIRST_RETRY_MS = 5_000;
const PROFILE_AUTO_RETRY_MS = [PROFILE_FIRST_RETRY_MS, 15_000, 30_000, 60_000];

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [isAuthLoading, setIsAuthLoading] = useState(true); // Always start loading to verify session integrity
  const settledRef = useRef(false); // ensures setIsAuthLoading(false) only fires once
  // The last profile read: whose, when, and whether it worked. A ref, not state:
  // the auth listeners are set up once and would only ever see the first value.
  const lastReadRef = useRef({ email: null, at: 0, ok: false });
  // A read in flight, so two events arriving together share one read.
  const inflightRef = useRef(null);
  // True while there is a session but its profile could not be read (the
  // database is slow or unreachable) and no saved copy covers the gap. The app
  // then shows a "can't reach the server" screen instead of the sign-in page.
  const [connectionProblem, setConnectionProblem] = useState(false);
  const retryTimerRef = useRef(null);
  const failedReadsRef = useRef(0);
  const mountedRef = useRef(true);
  const sessionUserRef = useRef(null);
  const userRef = useRef(null);
  userRef.current = user;

  const clearRetry = () => {
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    retryTimerRef.current = null;
  };

  const resolveProfileMediaUrl = async (path) => {
    if (!path) return null;
    if (HTTP_URL_RE.test(path)) return path;
    try {
      return await storageService.getSignedUrl(path);
    } catch (error) {
      console.warn("Failed to resolve profile media URL:", error);
      return null;
    }
  };

  // Error reports carry who it happened to (id, role, department), nothing else.
  useEffect(() => {
    setErrorTrackingUser(user);
  }, [user?.id, user?.role, user?.department, user?.subDepartment]); // eslint-disable-line react-hooks/exhaustive-deps

  const resolveEmployee = (sessionUser, isMounted, { force = false } = {}) => {
    if (!isMounted) return undefined;
    sessionUserRef.current = sessionUser;
    const email = sessionUser.email;
    if (inflightRef.current?.email === email) return inflightRef.current.promise;
    const last = lastReadRef.current;
    const freshFor = last.ok ? PROFILE_REFRESH_MS : PROFILE_RETRY_MS;
    if (!force && last.email === email && Date.now() - last.at < freshFor) return undefined;

    const promise = readEmployee(sessionUser, isMounted).finally(() => {
      if (inflightRef.current?.promise === promise) inflightRef.current = null;
    });
    inflightRef.current = { email, promise };
    return promise;
  };

  const scheduleRetry = (sessionUser) => {
    clearRetry();
    const waits = PROFILE_AUTO_RETRY_MS;
    const wait = waits[Math.min(failedReadsRef.current, waits.length - 1)];
    failedReadsRef.current += 1;
    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null;
      if (!mountedRef.current || sessionUserRef.current?.email !== sessionUser.email) return;
      resolveEmployee(sessionUser, true, { force: true });
    }, wait);
  };

  /** "Try again" on the connection screen: read the profile now. */
  const retryProfile = () => {
    const sessionUser = sessionUserRef.current;
    if (!sessionUser) return undefined;
    clearRetry();
    return resolveEmployee(sessionUser, true, { force: true });
  };

  const readEmployee = async (sessionUser, isMounted) => {
    try {
      const employee = await employeeService.getEmployeeByEmail(sessionUser.email);
      lastReadRef.current = { email: sessionUser.email, at: Date.now(), ok: true };
      failedReadsRef.current = 0;
      clearRetry();
      if (!isMounted || !mountedRef.current) return;
      setConnectionProblem(false);

      if (employee) {
        const metadata = sessionUser.user_metadata || null;
        const [pictureFromStorage, bannerFromStorage] = await Promise.all([
          resolveProfileMediaUrl(employee.avatarPath),
          resolveProfileMediaUrl(employee.dashboardBannerPath),
        ]);

        const googleFallback = employee.avatarPath
          ? ""
          : metadata?.avatar_url || metadata?.picture || "";

        const mergedUser = {
          ...employee,
          picture: pictureFromStorage || googleFallback,
          dashboardBannerUrl: bannerFromStorage || null,
        };
        
        setUser(mergedUser);
        localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(mergedUser));
      } else {
        // The database answered: there is no live employee with this email.
        // This is the only case that signs a person out as "not active".
        console.warn("Auth: No employee record found for", sessionUser.email);
        await logout({ silent: true });
      }
    } catch (err) {
      // The read failed (slow or unreachable database). That says nothing
      // about whether the person is active, so they are never signed out here.
      console.error("Auth: resolveEmployee failed:", err);
      lastReadRef.current = { email: sessionUser.email, at: Date.now(), ok: false };
      if (!mountedRef.current) return;
      let cachedProfile = null;
      try {
        const parsed = JSON.parse(localStorage.getItem(PROFILE_CACHE_KEY) || "null");
        // A copy saved by a version before #1853 says nothing about access: no menu would show.
        if (parsed?.email === sessionUser.email && parsed.accessRights) cachedProfile = parsed;
      } catch {
        /* storage blocked or a bad saved copy; treat as none */
      }
      // Already showing this person (a later refresh failed): carry on as is.
      if (userRef.current?.email === sessionUser.email) return;
      if (cachedProfile) {
        setUser(cachedProfile);
      } else {
        // No profile to show yet: say so, and try again by itself.
        setConnectionProblem(true);
        scheduleRetry(sessionUser);
      }
    } finally {
      if (isMounted) {
        setIsAuthLoading(false);
        settledRef.current = true;
      }
    }
  };

  useEffect(() => {
    let isMounted = true;
    mountedRef.current = true;

    const timeout = setTimeout(() => {
      if (!settledRef.current && isMounted) {
        settledRef.current = true;
        console.warn("Auth: Safety gate triggered - session resolution took too long. This usually indicates a Supabase connection issue or heavy network load.");
        // A profile read still running means there is a session and the
        // database is slow: show the connection screen, not the sign-in page.
        if (inflightRef.current) setConnectionProblem(true);
        setIsAuthLoading(false);
      }
    }, 15_000);

    // A password reset owns its short-lived recovery session until the new
    // password is set. Resolving the employee off it — or hitting the
    // no-employee branch and calling logout(), which signs the session out and
    // redirects to /login — tears that flow down mid-reset and spends the
    // one-time token. `isRecoveryActive()` is the cross-tab guard: a lingering
    // /login tab sees the recovery session appear via storage sync and must
    // leave it alone too, not just the /reset-password tab itself. The reset
    // page redirects out with a full load once done, booting a clean resolve.
    const skipForRecovery = () =>
      isResetPasswordPath(window.location.pathname) || isRecoveryActive();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      // Only the session-bearing branch is the hazard: it resolves the employee
      // and, finding none, logs out. A SIGNED_OUT with no session has nothing
      // left to protect, so it must still clear this tab — guarding it too
      // would leave every tab unable to react to a genuine sign-out.
      if (session?.user) {
        if (skipForRecovery()) {
          if (isMounted) {
            setIsAuthLoading(false);
            settledRef.current = true;
          }
          return;
        }
        resolveEmployee(session.user, isMounted);
      } else {
        // The next sign-in, even by the same person, reads the profile afresh.
        lastReadRef.current = { email: null, at: 0, ok: false };
        sessionUserRef.current = null;
        failedReadsRef.current = 0;
        clearRetry();
        if (isMounted) {
          setConnectionProblem(false);
          setUser(null);
          localStorage.removeItem(PROFILE_CACHE_KEY);
          setIsAuthLoading(false);
          settledRef.current = true;
        }
      }
    });

    // Re-verify session when user returns to the tab
    const handleVisibilityChange = () => {
      if (skipForRecovery()) return;
      if (document.visibilityState === "visible") {
        supabase.auth.getSession().then(({ data: { session } }) => {
          if (session?.user && isMounted) {
            resolveEmployee(session.user, isMounted);
          }
        });
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      isMounted = false;
      mountedRef.current = false;
      clearRetry();
      subscription.unsubscribe();
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Only run once on mount




  // Access given or taken while signed in (#1836): read the profile again. A read already
  // running may have started before the change, so wait for it first. Signing out drops
  // the subscription with the user.
  const queryClient = useContext(QueryClientContext);
  useRowRealtime("access_stamps", user?.id && `employee_id=eq.${user.id}`, async () => {
    await inflightRef.current?.promise;
    const sessionUser = sessionUserRef.current;
    if (!sessionUser) return;
    await resolveEmployee(sessionUser, mountedRef.current, { force: true });
    // What was loaded under the old access: drop what no screen shows, read again what one does.
    queryClient?.removeQueries({ type: "inactive" });
    queryClient?.invalidateQueries();
  });

  const handleLogin = async (googleEmail) => {
    // handleLogin no longer manually updates state. 
    // It just validates that the employee exists before allowing the flow.
    // The onAuthStateChange listener will handle the actual state update once 
    // supabase.auth.signInWithIdToken completes in the component.
    try {
      const dbEmployee = await employeeService.getEmployeeByEmail(googleEmail);
      if (!dbEmployee) {
        toast.error(NOT_ACTIVE_MESSAGE);
        return false;
      }
      return true;
    } catch (error) {
      // The check itself failed (slow or unreachable database): not a "not active" answer.
      console.error("Manual look-up failed:", error);
      toast.error(CONNECTION_PROBLEM_MESSAGE);
      return false;
    }
  };

  // `silent` is for an inactive account: no toast, the login page shows the one "not active" message.
  const logout = async ({ silent = false } = {}) => {
    clearRetry();
    sessionUserRef.current = null;
    setConnectionProblem(false);
    try {
      localStorage.removeItem(PROFILE_CACHE_KEY);
      if (silent) sessionStorage.setItem(INACTIVE_NOTICE_KEY, "1");
    } catch {
      /* storage blocked */
    }
    // A shared computer must not keep showing this person's notices after they leave: this
    // browser's push subscription goes while the session can still delete its row. Best effort,
    // and never holds the sign-out up for long.
    if (user?.id) {
      await Promise.race([
        disablePushNotifications(user.id).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, PUSH_OFF_WAIT_MS)),
      ]);
    }
    try {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
      if (!silent) toast.success("Logged out successfully.");
    } catch (error) {
      console.error("Error logging out", error);
      if (!silent) toast.error("Failed to logout. Please try again.");
    }
    setUser(null);
    window.location.replace("/login");
  };

  const updateUserPreferences = (nextValues) => {
    setUser((prevUser) => {
      if (!prevUser) return prevUser;
      const merged = { ...prevUser, ...nextValues };
      localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(merged));
      return merged;
    });
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthLoading,
        connectionProblem,
        retryProfile,
        handleLogin,
        logout,
        updateUserPreferences,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

const noop = async () => {};

/**
 * Signs a Release Notes sample in as a made-up employee (ADR 0030), so a
 * real form inside it reads the sample's department and balances instead
 * of the viewer's own. Only Sample Data uses it; it cannot sign anyone in.
 */
export function SampleAuthProvider({ user, children }) {
  const [value] = useState(() => ({
    user,
    isAuthLoading: false,
    connectionProblem: false,
    retryProfile: noop,
    handleLogin: noop,
    logout: noop,
    updateUserPreferences: noop,
  }));
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
};
