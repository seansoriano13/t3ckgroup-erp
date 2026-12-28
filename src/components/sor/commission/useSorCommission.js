import { useQuery } from "@tanstack/react-query";
import { commissionService } from "../../../services/commissionService";

/** Everything commission_sor_view sends this viewer of one SOR (#1904). */
export const useSorCommission = (opportunityId) =>
  useQuery({
    queryKey: ["commissionSorView", opportunityId],
    queryFn: () => commissionService.getSorCommission(opportunityId),
    enabled: !!opportunityId,
    retry: false,
  });
