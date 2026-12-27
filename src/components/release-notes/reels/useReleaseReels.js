import { useCallback, useEffect, useMemo } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import toast from "react-hot-toast"
import { releaseReelService } from "@/services/releaseReelService"
import { refusal } from "@/utils/refusal"
import { isTutorial } from "./reelPath"

const KEY = ["releaseReels"]
export const reelCommentsKey = (reelId) => ["releaseReelComments", reelId]
const NONE = []

/** This person's side of the reels: comment counts, and what they saved, watched and put off. */
export function useReleaseReels() {
  const queryClient = useQueryClient()
  const { data, isSuccess } = useQuery({ queryKey: KEY, queryFn: releaseReelService.mine, staleTime: 60_000 })
  const patch = useCallback((update) => queryClient.setQueryData(KEY, (old) => old && { ...old, ...update(old) }), [queryClient])

  const { mutate: setSaved } = useMutation({
    mutationFn: ({ id, saved }) => releaseReelService.setSaved(id, saved),
    onMutate: ({ id, saved }) => patch((old) => ({ saved: saved ? [id, ...old.saved] : old.saved.filter((x) => x !== id) })),
    onSuccess: (_, { id, saved }) => toast.success(saved ? `Saved. Find it ${isTutorial(id) ? "in Help" : "on Release Notes"}, under Saved.` : "Removed from Saved."),
    onError: (error) => toast.error(refusal(error)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: KEY }),
  })
  const markWatched = useCallback(
    (id) => patch((old) => (old.watched.includes(id) ? {} : { watched: [...old.watched, id] })),
    [patch],
  )
  const putOff = useCallback(
    (ids) => {
      patch((old) => ({ put_off: [...old.put_off, ...ids] }))
      ids.forEach((id) => releaseReelService.recordOffer(id, "dashboard", "later").catch(() => {}))
    },
    [patch],
  )

  return useMemo(
    () => ({
      ready: isSuccess,
      comments: data?.comments ?? {},
      saved: new Set(data?.saved ?? NONE),
      watched: new Set(data?.watched ?? NONE),
      hidden: new Set(data?.put_off ?? NONE),
      setSaved: (id, saved) => setSaved({ id, saved }),
      markWatched,
      putOff,
    }),
    [data, isSuccess, setSaved, markWatched, putOff],
  )
}

const shown = new Set()
/** Counts once per visit that the ERP offered a reel at this place. */
export function useOffered(reelId, place) {
  useEffect(() => {
    const key = `${place}:${reelId}`
    if (!reelId || shown.has(key)) return
    shown.add(key)
    releaseReelService.recordOffer(reelId, place, "shown").catch(() => {})
  }, [reelId, place])
}
