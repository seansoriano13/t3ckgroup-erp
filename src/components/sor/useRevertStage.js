import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { opportunityService } from "../../services/opportunityService";

/** The Revert call behind both the button and its Keep/Remove dialog (#386, #392). */
export function useRevertStage(opportunity, { onSettled } = {}) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (progressChoice) => opportunityService.revertStage(opportunity.id, progressChoice),
    onSuccess: () => {
      toast.success("Reverted to the last stage.");
      queryClient.invalidateQueries();
    },
    onError: (err) => toast.error(err.message),
    onSettled,
  });
}
