import { useEffect, useRef, useState } from "react"
import { createStage } from "./stage"

const recordings = new Map()
function loadRecording(url) {
  if (!recordings.has(url)) {
    const loading = fetch(url).then((response) => {
      if (!response.ok) throw new Error(`Could not load the reel (${response.status})`)
      return response.json()
    })
    // A failed load is forgotten, so opening the reel again tries again.
    loading.catch(() => recordings.delete(url))
    recordings.set(url, loading)
  }
  return recordings.get(url)
}

/** Builds the picture once the reel is near, so the next one is ready before it is scrolled to. */
export function useStage(reel, near) {
  const box = useRef(null)
  const host = useRef(null)
  const stage = useRef(null)
  const [status, setStatus] = useState("loading")

  useEffect(() => {
    if (!near) return undefined
    let gone = false
    let resize
    loadRecording(reel.recording)
      .then((recording) => (gone ? null : createStage(host.current, reel, recording)))
      .then((made) => {
        if (!made) return
        if (gone) return made.destroy()
        stage.current = made
        const fit = () => made.fit(box.current.clientWidth, box.current.clientHeight)
        fit()
        if (typeof ResizeObserver !== "undefined") {
          resize = new ResizeObserver(fit)
          resize.observe(box.current)
        }
        setStatus("ready")
      })
      .catch((error) => {
        console.error(error)
        if (!gone) setStatus("failed")
      })
    return () => {
      gone = true
      resize?.disconnect()
      stage.current?.destroy()
      stage.current = null
      setStatus("loading")
    }
  }, [reel, near])

  return { box, host, stage, status }
}
