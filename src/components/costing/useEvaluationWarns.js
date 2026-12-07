import { useQuery } from "@tanstack/react-query";
import { approvalService } from "../../services/approvalService";

/**
 * Whether the S0 Evaluation approval is Live and a Super Admin set it to warn (#1514). When it is, a Go without
 * the approval asks first (the confirm says so) instead of being refused; the database records that it went
 * ahead. Off, Silent, and a failed read all read as "no": a Go still waits for the approval, as it always has.
 */
export function useEvaluationWarns() {
  const { data } = useQuery({
    queryKey: ["approval-warns-only", "eval_approval"],
    queryFn: () => approvalService.warnsOnly("eval_approval"),
    staleTime: 60_000,
    retry: false,
  });
  return Boolean(data);
}
