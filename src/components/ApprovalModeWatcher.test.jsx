import { render, act } from "@testing-library/react"
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

const rpc = vi.fn()
vi.mock("../lib/supabase", () => ({ supabase: { rpc: (...a) => rpc(...a) } }))

import { ApprovalModeWatcher } from "./ApprovalModeWatcher"

describe("ApprovalModeWatcher", () => {
  let reload
  beforeEach(() => {
    vi.useFakeTimers()
    reload = vi.fn()
    Object.defineProperty(window, "location", { value: { ...window.location, reload }, configurable: true })
    rpc.mockReset()
  })
  afterEach(() => vi.useRealTimers())

  const tick = async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    })
  }

  it("reloads once the modes change, after telling drafts to save", async () => {
    rpc.mockResolvedValueOnce({ data: { a: "silent" }, error: null }).mockResolvedValue({ data: { a: "live" }, error: null })
    const saved = vi.fn()
    window.addEventListener("app:before-reload", saved)
    render(<ApprovalModeWatcher />)
    await act(async () => {})
    expect(reload).not.toHaveBeenCalled()
    await tick()
    expect(saved).toHaveBeenCalled()
    expect(reload).toHaveBeenCalledTimes(1)
    window.removeEventListener("app:before-reload", saved)
  })

  it("does not reload when nothing changed, or while a field has text", async () => {
    rpc.mockResolvedValue({ data: { a: "silent" }, error: null })
    render(<ApprovalModeWatcher />)
    await act(async () => {})
    await tick()
    expect(reload).not.toHaveBeenCalled()

    rpc.mockResolvedValue({ data: { a: "live" }, error: null })
    const box = document.createElement("textarea")
    box.value = "half typed"
    document.body.appendChild(box)
    box.focus()
    await tick()
    expect(reload).not.toHaveBeenCalled()
    box.blur()
    await tick()
    expect(reload).toHaveBeenCalledTimes(1)
    box.remove()
  })
})
