import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { refreshCommission } from "./refreshCommission";

/** Sends one step on a KPI Score, then reads the scores again: also after a refusal, which means they moved. */
export function useKpiStep(send, message, onDone) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: send,
    onSuccess: () => {
      toast.success(message);
      onDone?.();
    },
    onError: (err) => toast.error(err.message),
    onSettled: () => refreshCommission(queryClient, "kpiScore"),
  });
}
