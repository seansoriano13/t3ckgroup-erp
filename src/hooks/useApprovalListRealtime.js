import { useCallback, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { approvalWaitingKey } from "../components/approval/approvalKeys";
import { useTableRealtime } from "./useTableRealtime";

/** How long to gather signals, so answering many at once is one read. */
export const APPROVAL_SIGNAL_DEBOUNCE_MS = 800;

/**
 * Keeps an open approvals list current: a request that was withdrawn, or answered by someone else,
 * leaves it without the page being opened again (docs/realtime-policy.md).
 *
 * The `approvals` broadcast carries only the approval's id. Everyone with a list open hears every one,
 * so the list is read again only when the id is on it.
 */
export function useApprovalListRealtime(userId) {
  const queryClient = useQueryClient();
  const timer = useRef(null);

  const onSignal = useCallback(
    (message) => {
      const queryKey = approvalWaitingKey(userId);
      const id = message?.payload?.id;
      const isListed = (queryClient.getQueryData(queryKey) ?? []).some((row) => row.approval_id === id);
      if (!isListed) return;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => queryClient.invalidateQueries({ queryKey }), APPROVAL_SIGNAL_DEBOUNCE_MS);
    },
    [queryClient, userId],
  );

  useEffect(() => () => clearTimeout(timer.current), []);

  useTableRealtime("approvals", { onSignal });
}
