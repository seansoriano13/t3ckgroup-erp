import { useQuery } from "@tanstack/react-query";

import { opportunityService } from "@/services/opportunityService";

/**
 * The Stage Actions waiting on `actorId`'s Create or Skip for one SOR. The This
 * stage card and the Summary both read it here, so they refresh together.
 *
 * Never kept as fresh: a move made on the Board or by another person starts a
 * decision this window has not heard of, and an old "nothing waiting" hides the
 * Create button (SOR-648). Opening the window or the view asks again.
 */
export function usePendingActionDecisions(opportunityId, actorId) {
  return useQuery({
    queryKey: ["pendingActionDecisions", opportunityId, actorId],
    queryFn: () => opportunityService.getPendingActionsForActor(opportunityId, actorId),
    enabled: !!opportunityId && !!actorId,
    staleTime: 0,
  });
}
