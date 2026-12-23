import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor } from "@testing-library/react"
import { setupUser } from "@/test/support"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import toast from "react-hot-toast"
import { AuthProvider, PROFILE_FIRST_RETRY_MS, PROFILE_REFRESH_MS, PROFILE_RETRY_MS, useAuth } from "./AuthContext"
import { supabase } from "@/lib/supabase"
import { markRecoveryActive } from "@/lib/recoveryFlag"
import { makeEmployee, makeHrEmployee } from "@/test/factories"
import { disablePushNotifications } from "@/utils/pushNotifications"
import { http, HttpResponse } from "msw"
import { giveAccess } from "@/test/db/access"
import { db } from "@/test/db/store"
import { server } from "@/test/msw/server"

vi.mock("@/utils/pushNotifications", () => ({ disablePushNotifications: vi.fn(async () => {}) }))

/**
 * Identity for the whole app. Every permission check downstream reads the user
 * this provider resolves, so the rules that matter are: a Supabase session only
 * becomes a user if there is a matching employee record, an unmatched session
 * is signed out rather than left half-authenticated, and a network blip falls
 * back to the cached profile instead of logging everyone out.
 */
function Probe() {
  const { user, isAuthLoading, logout, updateUserPreferences, handleLogin, connectionProblem, retryProfile } =
    useAuth()
  return (
    <div>
      <span data-testid="loading">{String(isAuthLoading)}</span>
      <span data-testid="connection-problem">{String(connectionProblem)}</span>
      <button onClick={() => retryProfile()}>Try again</button>
      <span data-testid="name">{user?.name ?? "anonymous"}</span>
      <span data-testid="is-hr">{String(user?.accessRights?.hr === "full")}</span>
      <span data-testid="picture">{user?.picture ?? ""}</span>
      <button onClick={() => logout()}>Log out</button>
      <button onClick={() => updateUserPreferences({ dashboardQuote: "New quote" })}>
        Save preference
      </button>
      <button onClick={() => handleLogin("someone@t3ckgroup.test")}>Check login</button>
      <span data-testid="quote">{user?.dashboardQuote ?? ""}</span>
    </div>
  )
}

/** Drives supabase.auth.onAuthStateChange without a real session. */
function stubAuthState(session) {
  let listener
  vi.spyOn(supabase.auth, "onAuthStateChange").mockImplementation((callback) => {
    listener = callback
    queueMicrotask(() => callback("INITIAL_SESSION", session))
    return { data: { subscription: { unsubscribe: vi.fn() } } }
  })
  return { emit: (event, next) => listener?.(event, next) }
}

const sessionFor = (email, metadata = {}) => ({
  user: { id: "auth-1", email, user_metadata: metadata },
})

const renderAuth = (client) => {
  const tree = <AuthProvider><Probe /></AuthProvider>
  return render(client ? <QueryClientProvider client={client}>{tree}</QueryClientProvider> : tree)
}

/**
 * jsdom's Location methods cannot be spied on, so the whole object is swapped
 * for a plain stand-in. logout() navigates to /login, which jsdom would
 * otherwise refuse with "Not implemented: navigation".
 */
function stubLocation() {
  const replace = vi.fn()
  Object.defineProperty(window, "location", {
    configurable: true,
    writable: true,
    value: { ...window.location, href: window.location.href, replace, assign: vi.fn() },
  })
  return replace
}

describe("AuthContext", () => {
  let navigate

  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    vi.spyOn(toast, "error").mockImplementation(() => "id")
    vi.spyOn(toast, "success").mockImplementation(() => "id")
    navigate = stubLocation()
  })

  describe("resolving a session", () => {
    it("leaves the app anonymous when there is no session", async () => {
      stubAuthState(null)

      renderAuth()

      await waitFor(() => expect(screen.getByTestId("loading")).toHaveTextContent("false"))
      expect(screen.getByTestId("name")).toHaveTextContent("anonymous")
    })

    it("resolves the employee record behind the session", async () => {
      makeHrEmployee({ name: "HR Officer", email: "hr@t3ckgroup.test" })
      stubAuthState(sessionFor("hr@t3ckgroup.test"))

      renderAuth()

      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("HR Officer"))
      expect(screen.getByTestId("is-hr")).toHaveTextContent("true")
    })

    it("stops loading once the session has settled", async () => {
      makeEmployee({ name: "Ana Reyes", email: "ana@t3ckgroup.test" })
      stubAuthState(sessionFor("ana@t3ckgroup.test"))

      renderAuth()

      await waitFor(() => expect(screen.getByTestId("loading")).toHaveTextContent("false"))
    })

    it("signs out a session with no matching employee", async () => {
      const signOut = vi.spyOn(supabase.auth, "signOut")
      stubAuthState(sessionFor("stranger@t3ckgroup.test"))

      renderAuth()

      await waitFor(() => expect(signOut).toHaveBeenCalled())
      expect(screen.getByTestId("name")).toHaveTextContent("anonymous")
    })

    it("leaves a recovery session alone while a reset is in flight", async () => {
      // A password reset in another tab flags itself in localStorage; this tab
      // must not treat the recovery session it sees via storage sync as a login
      // to resolve — or, worse, sign it out for having no employee record.
      markRecoveryActive()
      const signOut = vi.spyOn(supabase.auth, "signOut")
      stubAuthState(sessionFor("stranger@t3ckgroup.test"))

      renderAuth()

      await waitFor(() => expect(screen.getByTestId("loading")).toHaveTextContent("false"))
      expect(signOut).not.toHaveBeenCalled()
      expect(screen.getByTestId("name")).toHaveTextContent("anonymous")
    })

    it("still clears the tab on a genuine sign-out while a reset is in flight", async () => {
      // The recovery guard covers the session-bearing branch only: that is the
      // one that resolves an employee and, finding none, signs out. Swallowing
      // SIGNED_OUT as well would leave every tab showing a signed-in user for
      // the flag's whole TTL, long after the session was actually gone.
      makeEmployee({ name: "Ana Reyes", email: "ana@t3ckgroup.test" })
      const auth = stubAuthState(sessionFor("ana@t3ckgroup.test"))
      renderAuth()
      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("Ana Reyes"))

      markRecoveryActive()
      await waitFor(() => auth.emit("SIGNED_OUT", null))

      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("anonymous"))
    })

    it("refuses a deactivated employee", async () => {
      makeEmployee({ name: "Former Staff", email: "gone@t3ckgroup.test", is_deleted: true })
      const signOut = vi.spyOn(supabase.auth, "signOut")
      stubAuthState(sessionFor("gone@t3ckgroup.test"))

      renderAuth()

      await waitFor(() => expect(signOut).toHaveBeenCalled())
    })

    it("clears the user when the session ends", async () => {
      makeEmployee({ name: "Ana Reyes", email: "ana@t3ckgroup.test" })
      const auth = stubAuthState(sessionFor("ana@t3ckgroup.test"))
      renderAuth()
      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("Ana Reyes"))

      await waitFor(() => auth.emit("SIGNED_OUT", null))

      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("anonymous"))
    })
  })

  describe("the profile picture", () => {
    it("uses the employee's own avatar when they have one", async () => {
      makeEmployee({
        name: "Ana Reyes",
        email: "ana@t3ckgroup.test",
        avatar_path: "https://cdn.test/ana.png",
      })
      stubAuthState(sessionFor("ana@t3ckgroup.test", { picture: "https://google.test/ana.png" }))

      renderAuth()

      await waitFor(() =>
        expect(screen.getByTestId("picture")).toHaveTextContent("https://cdn.test/ana.png"),
      )
    })

    it("falls back to the Google picture when the employee has none", async () => {
      makeEmployee({ name: "Ana Reyes", email: "ana@t3ckgroup.test", avatar_path: null })
      stubAuthState(sessionFor("ana@t3ckgroup.test", { picture: "https://google.test/ana.png" }))

      renderAuth()

      await waitFor(() =>
        expect(screen.getByTestId("picture")).toHaveTextContent("https://google.test/ana.png"),
      )
    })
  })

  describe("surviving a network failure", () => {
    it("keeps the cached profile rather than logging the user out", async () => {
      localStorage.setItem(
        "t3ck_user_profile",
        JSON.stringify({ email: "ana@t3ckgroup.test", name: "Ana Reyes (cached)", accessRights: {} }),
      )
      vi.spyOn(supabase.auth, "signOut")
      const lookup = vi
        .spyOn(await import("@/services/employeeService").then((m) => m.employeeService), "getEmployeeByEmail")
        .mockRejectedValue(new Error("Network down"))
      stubAuthState(sessionFor("ana@t3ckgroup.test"))

      renderAuth()

      await waitFor(() =>
        expect(screen.getByTestId("name")).toHaveTextContent("Ana Reyes (cached)"),
      )
      expect(lookup).toHaveBeenCalled()
    })

    it("ignores a cached profile that says nothing about access, saved by a version before #1853", async () => {
      localStorage.setItem(
        "t3ck_user_profile",
        JSON.stringify({ email: "ana@t3ckgroup.test", name: "Ana Reyes (cached)", isHr: true }),
      )
      vi.spyOn(
        await import("@/services/employeeService").then((m) => m.employeeService),
        "getEmployeeByEmail",
      ).mockRejectedValue(new Error("Network down"))
      stubAuthState(sessionFor("ana@t3ckgroup.test"))

      renderAuth()

      await waitFor(() => expect(screen.getByTestId("connection-problem")).toHaveTextContent("true"))
      expect(screen.getByTestId("name")).toHaveTextContent("anonymous")
    })

    it("ignores a cached profile belonging to a different account", async () => {
      localStorage.setItem(
        "t3ck_user_profile",
        JSON.stringify({ email: "someone-else@t3ckgroup.test", name: "Someone Else" }),
      )
      vi.spyOn(
        await import("@/services/employeeService").then((m) => m.employeeService),
        "getEmployeeByEmail",
      ).mockRejectedValue(new Error("Network down"))
      stubAuthState(sessionFor("ana@t3ckgroup.test"))

      renderAuth()

      await waitFor(() => expect(screen.getByTestId("loading")).toHaveTextContent("false"))
      expect(screen.getByTestId("name")).toHaveTextContent("anonymous")
    })
  })

  /**
   * A slow or unreachable database (statement timeouts on 2026-12-09) is not
   * an answer about the person. Only "no such live employee" signs them out;
   * a failed check keeps them signed in, from the saved profile when there is
   * one, and otherwise behind a "can't reach the server" screen that retries.
   */
  describe("a slow or failing database", () => {
    const BASE_URL = import.meta.env.VITE_SUPABASE_URL
    let failing
    beforeEach(() => {
      failing = true
      server.use(
        http.get(`${BASE_URL}/rest/v1/employees`, () =>
          failing
            ? HttpResponse.json(
                { code: "57014", message: "canceling statement due to statement timeout", details: null, hint: null },
                { status: 500 },
              )
            : undefined,
        ),
      )
    })
    afterEach(() => vi.useRealTimers())

    it("keeps an active employee signed in from the saved profile when the read times out", async () => {
      makeEmployee({ name: "Ana Reyes", email: "ana@t3ckgroup.test" })
      localStorage.setItem(
        "t3ck_user_profile",
        JSON.stringify({ email: "ana@t3ckgroup.test", name: "Ana Reyes (cached)", accessRights: { sales: "full" } }),
      )
      const signOut = vi.spyOn(supabase.auth, "signOut")
      stubAuthState(sessionFor("ana@t3ckgroup.test"))

      renderAuth()

      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("Ana Reyes (cached)"))
      expect(signOut).not.toHaveBeenCalled()
      expect(navigate).not.toHaveBeenCalled()
      expect(sessionStorage.getItem("t3ck_inactive_notice")).toBeNull()
      expect(screen.getByTestId("connection-problem")).toHaveTextContent("false")
    })

    it("does not use a profile saved before Access Groups, which says nothing about access", async () => {
      makeEmployee({ name: "Ana Reyes", email: "ana@t3ckgroup.test" })
      localStorage.setItem(
        "t3ck_user_profile",
        JSON.stringify({ email: "ana@t3ckgroup.test", name: "Ana Reyes (cached)" }),
      )
      stubAuthState(sessionFor("ana@t3ckgroup.test"))

      renderAuth()

      await waitFor(() => expect(screen.getByTestId("connection-problem")).toHaveTextContent("true"))
      expect(screen.getByTestId("name")).toHaveTextContent("anonymous")
    })

    it("with no saved profile, keeps the session and shows the connection problem instead", async () => {
      makeEmployee({ name: "Ana Reyes", email: "ana@t3ckgroup.test" })
      const signOut = vi.spyOn(supabase.auth, "signOut")
      stubAuthState(sessionFor("ana@t3ckgroup.test"))

      renderAuth()

      await waitFor(() => expect(screen.getByTestId("connection-problem")).toHaveTextContent("true"))
      expect(screen.getByTestId("name")).toHaveTextContent("anonymous")
      expect(signOut).not.toHaveBeenCalled()
      expect(navigate).not.toHaveBeenCalled()
    })

    it("signs the person in once Try again reaches the database", async () => {
      makeEmployee({ name: "Ana Reyes", email: "ana@t3ckgroup.test" })
      stubAuthState(sessionFor("ana@t3ckgroup.test"))
      renderAuth()
      await waitFor(() => expect(screen.getByTestId("connection-problem")).toHaveTextContent("true"))

      failing = false
      await setupUser().click(screen.getByRole("button", { name: "Try again" }))

      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("Ana Reyes"))
      expect(screen.getByTestId("connection-problem")).toHaveTextContent("false")
    })

    it("tries again by itself and signs the person in when the database recovers", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      makeEmployee({ name: "Ana Reyes", email: "ana@t3ckgroup.test" })
      stubAuthState(sessionFor("ana@t3ckgroup.test"))
      renderAuth()
      await waitFor(() => expect(screen.getByTestId("connection-problem")).toHaveTextContent("true"))

      failing = false
      await vi.advanceTimersByTimeAsync(PROFILE_FIRST_RETRY_MS + 100)

      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("Ana Reyes"))
      expect(screen.getByTestId("connection-problem")).toHaveTextContent("false")
    })

    it("keeps an already signed-in person as they are when a later refresh fails", async () => {
      makeEmployee({ name: "Ana Reyes", email: "ana@t3ckgroup.test" })
      failing = false
      const session = sessionFor("ana@t3ckgroup.test")
      const auth = stubAuthState(session)
      renderAuth()
      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("Ana Reyes"))
      const signOut = vi.spyOn(supabase.auth, "signOut")
      localStorage.clear()

      failing = true
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + PROFILE_REFRESH_MS + 1000)
      auth.emit("TOKEN_REFRESHED", session)
      await new Promise((r) => setTimeout(r, 50))

      expect(screen.getByTestId("name")).toHaveTextContent("Ana Reyes")
      expect(screen.getByTestId("connection-problem")).toHaveTextContent("false")
      expect(signOut).not.toHaveBeenCalled()
    })

    it("still signs out a deactivated employee", async () => {
      failing = false
      makeEmployee({ name: "Former Staff", email: "gone@t3ckgroup.test", is_deleted: true })
      const signOut = vi.spyOn(supabase.auth, "signOut")
      stubAuthState(sessionFor("gone@t3ckgroup.test"))

      renderAuth()

      await waitFor(() => expect(signOut).toHaveBeenCalled())
      expect(sessionStorage.getItem("t3ck_inactive_notice")).toBe("1")
      expect(screen.getByTestId("connection-problem")).toHaveTextContent("false")
    })

    it("tells someone signing in about the connection, not that they are not active", async () => {
      makeEmployee({ name: "Someone", email: "someone@t3ckgroup.test" })
      stubAuthState(null)
      renderAuth()
      await waitFor(() => expect(screen.getByTestId("loading")).toHaveTextContent("false"))

      await setupUser().click(screen.getByRole("button", { name: "Check login" }))

      await waitFor(() => expect(toast.error).toHaveBeenCalled())
      expect(toast.error).toHaveBeenCalledWith(
        "We couldn't reach the server to check your account. Check your connection and try again.",
      )
      expect(toast.error).not.toHaveBeenCalledWith(
        "This account is not active in the portal. Ask HR if this is wrong.",
      )
    })
  })

  /**
   * Reading the profile is seven requests. On 2026-12-09 it ran on every tab
   * return, about a quarter of all prod traffic, and helped run the database
   * out of memory. A read profile is trusted for ten minutes.
   */
  describe("reading the profile again", () => {
    const lookupSpy = async () =>
      vi.spyOn(
        await import("@/services/employeeService").then((m) => m.employeeService),
        "getEmployeeByEmail",
      )

    function returnToTab(session) {
      vi.spyOn(supabase.auth, "getSession").mockResolvedValue({ data: { session } })
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" })
      document.dispatchEvent(new Event("visibilitychange"))
    }

    async function signedIn(email = "ana@t3ckgroup.test", client) {
      makeEmployee({ name: "Ana Reyes", email })
      const lookup = await lookupSpy()
      const session = sessionFor(email)
      const auth = stubAuthState(session)
      renderAuth(client)
      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("Ana Reyes"))
      return { lookup, session, auth }
    }

    afterEach(() => {
      delete document.visibilityState
      vi.useRealTimers()
    })

    it("reads it again at once when the person's access changes, and stops listening on sign-out (#1836)", async () => {
      let announce
      const channel = { on: vi.fn((type, filter, callback) => { announce = callback; return channel }), subscribe: vi.fn(() => channel) }
      vi.spyOn(supabase, "channel").mockReturnValue(channel)
      const remove = vi.spyOn(supabase, "removeChannel").mockResolvedValue("ok")
      stubLocation()

      const { lookup } = await signedIn()
      const [person] = db.rows("employees").filter((e) => e.email === "ana@t3ckgroup.test")
      expect(channel.on).toHaveBeenCalledWith(
        "postgres_changes",
        expect.objectContaining({ table: "access_stamps", filter: `employee_id=eq.${person.id}` }),
        expect.any(Function),
      )
      expect(screen.getByTestId("is-hr")).toHaveTextContent("false")

      giveAccess(person.id, { hr: "full" })
      await announce()

      await waitFor(() => expect(screen.getByTestId("is-hr")).toHaveTextContent("true"))
      expect(lookup).toHaveBeenCalledTimes(2)

      await setupUser().click(screen.getByRole("button", { name: "Log out" }))
      await waitFor(() => expect(remove).toHaveBeenCalledWith(channel))
    })

    it("drops what was loaded under the old access when it changes (#1849)", async () => {
      let announce
      const channel = { on: vi.fn((type, filter, callback) => { announce = callback; return channel }), subscribe: vi.fn(() => channel) }
      vi.spyOn(supabase, "channel").mockReturnValue(channel)
      vi.spyOn(supabase, "removeChannel").mockResolvedValue("ok")
      const client = new QueryClient()
      client.setQueryData(["ipas", "bank-details"], { account_number: "1849" })
      await signedIn("ana@t3ckgroup.test", client)
      expect(client.getQueryData(["ipas", "bank-details"])).toBeDefined()

      await announce()

      await waitFor(() => expect(client.getQueryData(["ipas", "bank-details"])).toBeUndefined())
    })

    it("does not read it again when the tab comes back within ten minutes", async () => {
      const { lookup, session } = await signedIn()
      expect(lookup).toHaveBeenCalledTimes(1)

      returnToTab(session)
      returnToTab(session)

      await new Promise((r) => setTimeout(r, 20))
      expect(lookup).toHaveBeenCalledTimes(1)
    })

    it("does not read it again on a token refresh within ten minutes", async () => {
      const { lookup, session, auth } = await signedIn()

      auth.emit("TOKEN_REFRESHED", session)
      auth.emit("SIGNED_IN", session)

      await new Promise((r) => setTimeout(r, 20))
      expect(lookup).toHaveBeenCalledTimes(1)
    })

    it("reads it again when the tab comes back after ten minutes", async () => {
      const { lookup, session } = await signedIn()
      const later = Date.now() + PROFILE_REFRESH_MS + 1000
      vi.spyOn(Date, "now").mockReturnValue(later)

      returnToTab(session)

      await waitFor(() => expect(lookup).toHaveBeenCalledTimes(2))
    })

    it("shares one read between two events that arrive together", async () => {
      makeEmployee({ name: "Ana Reyes", email: "ana@t3ckgroup.test" })
      const lookup = await lookupSpy()
      const session = sessionFor("ana@t3ckgroup.test")
      const auth = stubAuthState(session)
      renderAuth()
      auth.emit("SIGNED_IN", session)

      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("Ana Reyes"))
      expect(lookup).toHaveBeenCalledTimes(1)
    })

    it("reads it at once when a different account signs in", async () => {
      const { lookup, auth } = await signedIn()
      makeEmployee({ name: "Ben Cruz", email: "ben@t3ckgroup.test" })

      auth.emit("SIGNED_IN", sessionFor("ben@t3ckgroup.test"))

      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("Ben Cruz"))
      expect(lookup).toHaveBeenCalledTimes(2)
    })

    it("reads it afresh after a sign-out, even for the same person", async () => {
      const { lookup, session, auth } = await signedIn()

      await waitFor(() => auth.emit("SIGNED_OUT", null))
      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("anonymous"))
      auth.emit("SIGNED_IN", session)

      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("Ana Reyes"))
      expect(lookup).toHaveBeenCalledTimes(2)
    })

    it("waits a minute after a failed read before asking again", async () => {
      const lookup = (await lookupSpy()).mockRejectedValue(new Error("Network down"))
      const session = sessionFor("ana@t3ckgroup.test")
      stubAuthState(session)
      renderAuth()
      await waitFor(() => expect(lookup).toHaveBeenCalledTimes(1))
      await waitFor(() => expect(screen.getByTestId("loading")).toHaveTextContent("false"))

      returnToTab(session)
      await new Promise((r) => setTimeout(r, 20))
      expect(lookup).toHaveBeenCalledTimes(1)

      vi.spyOn(Date, "now").mockReturnValue(Date.now() + PROFILE_RETRY_MS + 1000)
      returnToTab(session)
      await waitFor(() => expect(lookup).toHaveBeenCalledTimes(2))
    })
  })

  describe("logging out", () => {
    it("clears the user and the cached profile", async () => {
      makeEmployee({ name: "Ana Reyes", email: "ana@t3ckgroup.test" })
      stubAuthState(sessionFor("ana@t3ckgroup.test"))
      renderAuth()
      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("Ana Reyes"))

      await setupUser().click(screen.getByRole("button", { name: "Log out" }))

      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("anonymous"))
      expect(localStorage.getItem("t3ck_user_profile")).toBeNull()
    })

    it("turns push off for this browser before the session ends, so a shared computer shows no more of their notices", async () => {
      const ana = makeEmployee({ name: "Ana Reyes", email: "ana@t3ckgroup.test" })
      stubAuthState(sessionFor("ana@t3ckgroup.test"))
      renderAuth()
      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("Ana Reyes"))
      const signOut = vi.spyOn(supabase.auth, "signOut")
      disablePushNotifications.mockClear()

      await setupUser().click(screen.getByRole("button", { name: "Log out" }))

      await waitFor(() => expect(signOut).toHaveBeenCalled())
      expect(disablePushNotifications).toHaveBeenCalledWith(ana.id)
      expect(disablePushNotifications.mock.invocationCallOrder[0]).toBeLessThan(signOut.mock.invocationCallOrder[0])
    })

    it("still signs out when turning push off fails", async () => {
      makeEmployee({ name: "Ana Reyes", email: "ana@t3ckgroup.test" })
      stubAuthState(sessionFor("ana@t3ckgroup.test"))
      renderAuth()
      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("Ana Reyes"))
      disablePushNotifications.mockRejectedValueOnce(new Error("offline"))

      await setupUser().click(screen.getByRole("button", { name: "Log out" }))

      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("anonymous"))
    })

    it("still clears the session locally when the sign-out call fails", async () => {
      makeEmployee({ name: "Ana Reyes", email: "ana@t3ckgroup.test" })
      stubAuthState(sessionFor("ana@t3ckgroup.test"))
      renderAuth()
      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("Ana Reyes"))
      vi.spyOn(supabase.auth, "signOut").mockResolvedValue({ error: new Error("offline") })

      await setupUser().click(screen.getByRole("button", { name: "Log out" }))

      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("anonymous"))
      expect(navigate).toHaveBeenCalledWith("/login")
    })
  })

  describe("preferences", () => {
    it("applies a preference change without another round trip", async () => {
      makeEmployee({ name: "Ana Reyes", email: "ana@t3ckgroup.test" })
      stubAuthState(sessionFor("ana@t3ckgroup.test"))
      renderAuth()
      await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("Ana Reyes"))

      await setupUser().click(screen.getByRole("button", { name: "Save preference" }))

      expect(screen.getByTestId("quote")).toHaveTextContent("New quote")
      expect(JSON.parse(localStorage.getItem("t3ck_user_profile")).dashboardQuote).toBe(
        "New quote",
      )
    })
  })

  describe("pre-flight login check", () => {
    it("rejects an address with no employee record", async () => {
      stubAuthState(null)
      renderAuth()
      await waitFor(() => expect(screen.getByTestId("loading")).toHaveTextContent("false"))

      await setupUser().click(screen.getByRole("button", { name: "Check login" }))

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith("This account is not active in the portal. Ask HR if this is wrong."),
      )
    })

    it("accepts a registered address", async () => {
      makeEmployee({ name: "Someone", email: "someone@t3ckgroup.test" })
      stubAuthState(null)
      renderAuth()
      await waitFor(() => expect(screen.getByTestId("loading")).toHaveTextContent("false"))

      await setupUser().click(screen.getByRole("button", { name: "Check login" }))

      await waitFor(() => expect(toast.error).not.toHaveBeenCalled())
    })
  })

  it("refuses to be used outside the provider", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})

    expect(() => render(<Probe />)).toThrow("useAuth must be used within an AuthProvider")

    consoleError.mockRestore()
  })
})
