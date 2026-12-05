import { useQuery } from "@tanstack/react-query";

import { purchaseRequestService } from "@/services/purchaseRequestService";
import { purchaseRequestKeys } from "./queryKeys";

/** The request's approval, read by `purchase_request_approval` (#1494). */
export function useRequestApproval(requestId) {
  return useQuery({
    queryKey: purchaseRequestKeys.approval(requestId),
    queryFn: () => purchaseRequestService.getApproval(requestId),
    enabled: Boolean(requestId),
  });
}
