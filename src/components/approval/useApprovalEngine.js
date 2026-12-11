import { useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { approvalService } from "../../services/approvalService";
import { APPROVAL_TYPE_LIST, APPROVAL_TYPES } from "../../pages/approvals/_components/approvalTypes";
import { approvalModeKey, approvalWaitingKey } from "./approvalKeys";

/**
 * The engine types that are Live and that this person may be asked at (#1513). A type that is Off or
 * Silent is not here, so its old page and count stay exactly as they were.
 */
export function useLiveApprovalTypes(user) {
  const mine = useMemo(() => APPROVAL_TYPE_LIST.filter((def) => def.isApprover(user)), [user]);
  const modes = useQueries({
    queries: mine.map((def) => ({
      queryKey: approvalModeKey(def.key),
      queryFn: () => approvalService.mode(def.key),
      enabled: !!user?.id,
      staleTime: 60_000,
    })),
  });
  const loading = modes.some((m) => m.isLoading);
  const live = mine.filter((_, i) => modes[i].data === "live");
  return { live, isLoading: loading };
}

/** A row asked of this person, and not one a Super Admin may merely answer. A database that does not say counts as asked. */
export const isAskedOfMe = (row) => row.asked !== false;

/**
 * Everything waiting for the signed-in person across Live types, from one cached list. The sidebar's
 * counts and every Approval Center page reads the same list, so they agree.
 */
export function useApprovalWaiting(user) {
  const { live, isLoading: modeLoading } = useLiveApprovalTypes(user);
  const query = useQuery({
    queryKey: approvalWaitingKey(user?.id),
    queryFn: () => approvalService.waitingForMe(),
    enabled: !!user?.id && live.length > 0,
    staleTime: 30_000,
    select: (rows) => rows.filter((r) => APPROVAL_TYPES[r.type_key] && live.some((d) => d.key === r.type_key)),
  });
  return { live, rows: query.data ?? [], query, isLoading: modeLoading || (live.length > 0 && query.isLoading) };
}
