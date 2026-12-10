import { useQuery } from "@tanstack/react-query";
import { navBetaService } from "@/services/navBetaService";

export const NAV_BETA_KEY = ["nav-beta"];

/** The saved Beta tags. Until the first read, or when it fails, the menu keeps the tags the code gives it. */
export function useNavBeta() {
  return useQuery({
    queryKey: NAV_BETA_KEY,
    queryFn: () => navBetaService.get(),
    staleTime: 60 * 1000,
  });
}
