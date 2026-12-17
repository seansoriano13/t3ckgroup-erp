import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { approvalService } from "../../services/approvalService";
import { APPROVAL_TYPE_LIST, APPROVAL_TYPES } from "../../pages/approvals/_components/approvalTypes";
import { approvalWaitingKey } from "./approvalKeys";

/** The Approval types this person may be asked at (#1513). */
export function useMyApprovalTypes(user) {
  return useMemo(() => APPROVAL_TYPE_LIST.filter((def) => def.isApprover(user)), [user]);
}

/**
 * Everything waiting for the signed-in person, from one cached list. The sidebar's count is this list's length
 * and every Approval Center page reads the same list, so they agree.
 */
export function useApprovalWaiting(user) {
  const mine = useMyApprovalTypes(user);
  const query = useQuery({
    queryKey: approvalWaitingKey(user?.id),
    queryFn: () => approvalService.waitingForMe(),
    enabled: !!user?.id && mine.length > 0,
    staleTime: 30_000,
    select: (rows) => rows.filter((r) => APPROVAL_TYPES[r.type_key] && mine.some((d) => d.key === r.type_key)),
  });
  return { mine, rows: query.data ?? [], query, isLoading: mine.length > 0 && query.isLoading };
}
