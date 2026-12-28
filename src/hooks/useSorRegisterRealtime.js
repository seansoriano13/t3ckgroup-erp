import { useCallback, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTableRealtime } from "./useTableRealtime";
import { opportunityService } from "../services/opportunityService";
import { patchSorList } from "../utils/sorListPatch";

/** How long to gather signals before reading, so a stage move that touches a row twice is one read. */
export const SOR_SIGNAL_DEBOUNCE_MS = 800;
/** More SORs than this in one burst (a bulk change) and the whole register is read again instead. */
export const SOR_PATCH_LIMIT = 50;

const REGISTER_KEY = ["opportunities"];

/**
 * Keeps the SOR Register current when someone else moves or edits an SOR, without
 * downloading the whole register each time (docs/realtime-policy.md).
 *
 * The `sales_opportunities` broadcast carries only the changed row's id. This gathers the
 * ids for a moment, reads just those SORs through the register's own query (so row-level
 * security still decides what this person sees), and folds them into the list on screen.
 * It falls back to reading the whole register when there is no list yet, when a signal
 * has no id, when a burst names too many SORs, or when the small read fails.
 */
export function useSorRegisterRealtime() {
  const queryClient = useQueryClient();
  const pending = useRef(new Set());
  const needsFullRead = useRef(false);
  const timer = useRef(null);

  const flush = useCallback(async () => {
    const ids = [...pending.current];
    const full = needsFullRead.current;
    pending.current = new Set();
    needsFullRead.current = false;

    const readAll = () => queryClient.invalidateQueries({ queryKey: REGISTER_KEY });
    if (full || ids.length > SOR_PATCH_LIMIT || !queryClient.getQueryData(REGISTER_KEY)) return readAll();
    if (ids.length === 0) return undefined;

    try {
      const rows = await opportunityService.getOpportunitiesByIds(ids);
      queryClient.setQueryData(REGISTER_KEY, (list) => (list ? patchSorList(list, rows, ids) : list));
    } catch {
      return readAll();
    }
    return undefined;
  }, [queryClient]);

  const onSignal = useCallback(
    (message) => {
      const id = message?.payload?.id;
      if (id) pending.current.add(id);
      else needsFullRead.current = true;
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, SOR_SIGNAL_DEBOUNCE_MS);
    },
    [flush],
  );

  useEffect(() => () => clearTimeout(timer.current), []);

  useTableRealtime("sales_opportunities", { onSignal });
}
