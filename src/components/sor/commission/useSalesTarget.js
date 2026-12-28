import { useQuery } from "@tanstack/react-query";
import { salesTargetService } from "../../../services/salesTargetService";

/** The query behind the line on the Commission page and the targets on the Formula tab. A sale moves it, so it is read again each time. */
export const useSalesTarget = () => useQuery({ queryKey: ["commissionSalesTarget"], queryFn: () => salesTargetService.getResult(), refetchOnMount: "always" });
