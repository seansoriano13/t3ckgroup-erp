import { useQuery } from "@tanstack/react-query";
import { commissionService } from "../../../services/commissionService";

/**
 * Who on the Draft is not Regular today (#1902): `{ id, kind, year, people: [{ employee, status, removed }] }`,
 * or null when there is no Draft or the viewer may not see it. Always read again on opening: HR changes a
 * status outside the Commission pages, and it counts until the release is approved.
 */
export const useNotRegular = ({ enabled = true } = {}) =>
  useQuery({
    queryKey: ["commissionNotRegular"],
    queryFn: () => commissionService.getDraftNotRegular(),
    refetchOnMount: "always",
    enabled,
  });
