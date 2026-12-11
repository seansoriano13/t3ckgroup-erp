import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { approvalService } from "../../services/approvalService";
import { APPROVAL_TYPE_LIST, APPROVAL_TYPES } from "../../pages/approvals/_components/approvalTypes";
import { approvalWaitingKey } from "./approvalKeys";

/** The Approval types this person may be asked at (#1513). */
export function useMyApprovalTypes(user) {
  return useMemo(() => APPROVAL_TYPE_LIST.filter((def) => def.isApprover(user)), [user]);
}

/** A row asked of this person, and not one a Super Admin may merely answer. A database that does not say counts as asked. */
export const isAskedOfMe = (row) => row.asked !== false;

/**
 * Everything waiting for the signed-in person, from one cached list. The sidebar's counts and every
 * Approval Center page read the same list, so they agree.
 */
export function useApprovalWaiting(user) {
  const mine = useMyApprovalTypes(user);
  const query = useQuery({
    queryKey: approvalWaitingKey(user?.id),
    queryFn: () => approvalService.waitingForMe(),
    enabled: !!user?.id && mine.length > 0,
    staleTime: 30_000,
    select: (rows) => rows.filter((r) => APPROVAL_TYPES[r.type_key]),
  });
  return { mine, rows: query.data ?? [], query, isLoading: mine.length > 0 && query.isLoading };
}
