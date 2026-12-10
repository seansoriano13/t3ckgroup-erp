import { useQuery } from "@tanstack/react-query";

import { ipasService } from "../../services/ipasService";
import { ipasOpenAsksKey, ipasWaitingPesosKey } from "./ipasKeys";

/**
 * What stops Filing, read when a filing question opens: the foreign payments whose pesos are still blank (#1124) and
 * the asks still open (#1644, ADR 0059). Each is named by `FilingBlockersNotice`, and the filing button is off while
 * `blocked` or `isLoading`. Both are read fresh every time. Pass `enabled` false to read nothing.
 */
export function useFilingBlockers(ipasId, enabled = true) {
  const read = (queryKey, queryFn) => ({ queryKey, queryFn, enabled, staleTime: 0, gcTime: 0, retry: false });
  const waiting = useQuery(read(ipasWaitingPesosKey(ipasId), () => ipasService.paymentsWaitingForPesos(ipasId)));
  const open = useQuery(read(ipasOpenAsksKey(ipasId), () => ipasService.openAsks(ipasId)));
  const payments = waiting.data ?? [];
  const asks = open.data ?? [];
  return {
    payments,
    asks,
    isLoading: enabled && (waiting.isLoading || open.isLoading),
    blocked: payments.length > 0 || asks.length > 0,
  };
}
