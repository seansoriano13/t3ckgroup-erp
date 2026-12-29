/**
 * #1961 — the one Presence channel. The fake database has no WebSocket, so the channel is a fake
 * whose handlers are called directly: what a real server does on a dropped socket is not covered.
 */
import { act, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { STALE_AFTER_MS, useWhosInChannel } from "./useWhosInChannel"
import { LINGER_MS, whosInStore, writeHidden } from "../lib/whosIn"

const fake = vi.hoisted(() => ({ channel: null }))

vi.mock("../lib/supabase", () => ({
  supabase: {
    realtime: { setAuth: vi.fn(() => Promise.resolve()) },
    channel: vi.fn((topic, options) => {
      const channel = {
        topic,
        options,
        presence: {},
        on: vi.fn((type, filter, handler) => {
          channel.sync = handler
          return channel
        }),
        subscribe: vi.fn((callback) => {
          channel.status = callback
          return channel
        }),
        presenceState: () => channel.presence,
        track: vi.fn(),
        untrack: vi.fn(),
      }
      fake.channel = channel
      return channel
    }),
    removeChannel: vi.fn(),
  },
}))

const join = async (userId = "ana") => {
  const view = renderHook(() => useWhosInChannel(userId))
  await act(async () => {})
  act(() => fake.channel.status("SUBSCRIBED"))
  return view
}

const sync = (...ids) =>
  act(() => {
    fake.channel.presence = Object.fromEntries(ids.map((id) => [id, [{ employee_id: id }]]))
    fake.channel.sync()
  })

const wait = (ms) => act(() => vi.advanceTimersByTime(ms))
const listed = () => [...whosInStore.getIds()].sort()

describe("useWhosInChannel", () => {
  beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers()
  })
  afterEach(() => {
    whosInStore.reset()
    vi.useRealTimers()
  })

  it("joins one private channel and announces only the employee id", async () => {
    await join()

    expect(fake.channel.topic).toBe("whos-in")
    expect(fake.channel.options.config).toEqual({ private: true, presence: { key: "ana" } })
    expect(fake.channel.track).toHaveBeenCalledWith({ employee_id: "ana" })
  })

  it("lists a person once however many tabs they have, as soon as they appear", async () => {
    await join()
    act(() => {
      fake.channel.presence = { ben: [{ employee_id: "ben" }, { employee_id: "ben" }] }
      fake.channel.sync()
    })

    expect(listed()).toEqual(["ben"])
  })

  it("keeps someone through a reconnect, and drops them once they stay away", async () => {
    await join()
    sync("ana", "ben")

    sync("ana")
    wait(LINGER_MS - 1)
    sync("ana", "ben")
    wait(LINGER_MS)
    expect(listed()).toEqual(["ana", "ben"])

    sync("ana")
    wait(LINGER_MS)
    expect(listed()).toEqual(["ana"])
    // Well inside the two minutes, even after the server's own minute to notice a silent tab.
    expect(LINGER_MS).toBeLessThanOrEqual(30_000)
  })

  it("stops announcing at once on Don't show me, also when another tab chose it", async () => {
    await join()
    sync("ana", "ben")

    // What another tab does: write the choice, and the browser tells this one.
    act(() => {
      localStorage.setItem("erp_whos_in_hidden_ana", "1")
      window.dispatchEvent(new StorageEvent("storage"))
    })

    expect(fake.channel.untrack).toHaveBeenCalled()
    expect(listed()).toEqual(["ben"])

    act(() => writeHidden("ana", false))
    expect(fake.channel.track).toHaveBeenCalledTimes(2)
  })

  it("never announces a person who chose Don't show me earlier, but still lists others", async () => {
    writeHidden("ana", true)
    await join()
    sync("ben")

    expect(fake.channel.track).not.toHaveBeenCalled()
    expect(listed()).toEqual(["ben"])
  })

  it("keeps the list through a short drop and empties it after a long one", async () => {
    await join()
    sync("ana", "ben")

    act(() => fake.channel.status("CHANNEL_ERROR"))
    wait(STALE_AFTER_MS - 1)
    expect(listed()).toEqual(["ana", "ben"])

    wait(1)
    expect(listed()).toEqual([])
    expect(whosInStore.getStatus()).toBe("lost")
  })

  it("leaves the channel on sign-out", async () => {
    const { supabase } = await import("../lib/supabase")
    const view = await join()
    sync("ben")

    view.unmount()

    expect(supabase.removeChannel).toHaveBeenCalledWith(fake.channel)
    expect(listed()).toEqual([])
  })
})
