import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { manilaToday } from "@/lib/manilaDate";
import { facilitiesService } from "@/services/facilitiesService";

// Not live: read again each time the page is opened or returned to.
const FRESH = { staleTime: 0, refetchOnWindowFocus: true };

/** Today in Manila, read again on returning to the page, so one left open overnight moves on. */
export function useToday() {
  const [today, setToday] = useState(manilaToday);
  useEffect(() => {
    const read = () => setToday(manilaToday());
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    return () => {
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, []);
  return today;
}

export function useAreas() {
  return useQuery({ queryKey: ["facilities", "areas"], queryFn: facilitiesService.listAreas, ...FRESH });
}

export function useAreaDay(date) {
  return useQuery({ queryKey: ["facilities", "day", date], queryFn: () => facilitiesService.listDay(date), ...FRESH });
}

export function useMaps() {
  return useQuery({ queryKey: ["facilities", "maps"], queryFn: facilitiesService.listMaps, ...FRESH });
}

export function useAreaHistory(areaId) {
  return useQuery({ queryKey: ["facilities", "history", areaId], queryFn: () => facilitiesService.listHistory(areaId), ...FRESH });
}

const TICKS = ["facilities", "tick"];

const SEND = {
  tick: ({ area, date }) => facilitiesService.tick(area.id, date),
  untick: ({ area, date }) => facilitiesService.untick(area.id, date),
  skip: ({ area, date, reason }) => facilitiesService.skip(area.id, date, reason),
  unskip: ({ area, date }) => facilitiesService.unskip(area.id, date),
};
const BECOMES = { tick: "clean", skip: "skipped" };

/**
 * `mark({ area, date, act, reason })`, `act` being tick, untick, skip or unskip: shows at once, then
 * reads the real answer. A refusal puts the area back.
 */
export function useMark(user) {
  const queryClient = useQueryClient();
  const keyOf = (date) => ["facilities", "day", date];
  const put = (date, areaId, row) =>
    queryClient.setQueryData(keyOf(date), (rows = []) => [...rows.filter((r) => r.area_id !== areaId), ...(row ? [row] : [])]);

  const { mutate } = useMutation({
    mutationKey: TICKS,
    // Sent in the order pressed, so a quick tick and undo cannot cross.
    scope: { id: "facilities-tick" },
    mutationFn: (vars) => SEND[vars.act](vars),
    onMutate: async ({ area, date, act, reason }) => {
      await queryClient.cancelQueries({ queryKey: keyOf(date) });
      const previous = queryClient.getQueryData(keyOf(date))?.find((r) => r.area_id === area.id) ?? null;
      put(date, area.id, BECOMES[act] && {
        area_id: area.id,
        work_date: date,
        status: BECOMES[act],
        skip_reason: act === "skip" ? reason : null,
        done_by: user?.id,
        done_at: new Date().toISOString(),
        person: { id: user?.id, name: user?.name },
      });
      return { previous };
    },
    onError: (err, { area, date }, context) => {
      put(date, area.id, context?.previous);
      toast.error(err.message);
    },
    // Only the last one out reads again, or it would undo a tick still on its way.
    onSettled: () => {
      if (queryClient.isMutating({ mutationKey: TICKS }) === 1) queryClient.invalidateQueries({ queryKey: ["facilities"] });
    },
  });
  return mutate;
}
