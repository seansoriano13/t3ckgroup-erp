import { useEffect, useRef } from "react"
import { supabase } from "../lib/supabase"

const CHECK_INTERVAL_MS = 2 * 60 * 1000 // same cadence as the new-version check

/** True while the person is typing in a text field, so a reload would eat what they have half-typed. */
function isTyping(doc = document) {
  const el = doc.activeElement
  if (!el) return false
  const tag = el.tagName
  return (tag === "TEXTAREA" || tag === "INPUT" || el.isContentEditable === true) && (el.value ?? el.textContent ?? "") !== ""
}

/**
 * Reloads an open copy of the app when the Approval switch is flipped (#1511), so the new screens appear
 * without anyone touching it. Before reloading it fires "app:before-reload" so a screen that keeps a draft can
 * write it down, and it waits while a text field with something in it has focus (the next check tries again).
 */
export function ApprovalModeWatcher() {
  const seen = useRef(null)

  useEffect(() => {
    let stopped = false
    const check = async () => {
      try {
        const { data, error } = await supabase.rpc("approval_modes")
        if (error || stopped || !data) return
        const stamp = JSON.stringify(data)
        if (seen.current === null) {
          seen.current = stamp
          return
        }
        if (stamp === seen.current || isTyping()) return
        window.dispatchEvent(new Event("app:before-reload"))
        window.location.reload()
      } catch {
        // A failed check changes nothing; the next one tries again.
      }
    }
    check()
    const interval = setInterval(check, CHECK_INTERVAL_MS)
    const onVisible = () => document.visibilityState === "visible" && check()
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      stopped = true
      clearInterval(interval)
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [])

  return null
}
