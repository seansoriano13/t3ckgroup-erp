import { useQuery } from "@tanstack/react-query";

import { ipasService } from "../../services/ipasService";
import { ipasOpenAsksKey } from "./ipasKeys";

/** The asks still open on an IPAS, read when a filing question opens: Filing waits for them (#1644). */
export function useOpenAsks(ipasId, enabled = true) {
  const open = useQuery({
    queryKey: ipasOpenAsksKey(ipasId),
    queryFn: () => ipasService.openAsks(ipasId),
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const asks = open.data ?? [];
  return { asks, isLoading: enabled && open.isLoading, blocked: asks.length > 0 };
}
