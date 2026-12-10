import { useQuery } from "@tanstack/react-query";

import { approvalModeKey, approvalRecordKey } from "@/components/approval/approvalKeys";
import { approvalService } from "@/services/approvalService";

/**
 * A record's Approval while its type is Live, read from the same cache the card uses, so a window can lay itself
 * out around the card without asking twice. `shows`: the card draws. `askedStep`: the step key the viewer is asked
 * at now, or null.
 */
export function useRecordApproval(type, recordId, enabled = true) {
  const { data: mode } = useQuery({
    queryKey: approvalModeKey(type),
    queryFn: () => approvalService.mode(type),
    enabled,
    staleTime: 60_000,
  });
  const live = enabled && mode === "live";
  const { data: approval } = useQuery({
    queryKey: approvalRecordKey(type, recordId),
    queryFn: () => approvalService.forRecord(type, recordId),
    enabled: live && !!recordId,
  });
  const shows = live && !!approval?.steps?.length;
  const asked = shows && approval.can_answer && approval.state === "waiting";
  const askedStep = asked ? (approval.steps[(approval.current_step ?? 1) - 1]?.key ?? null) : null;
  return { approval, shows, askedStep };
}
