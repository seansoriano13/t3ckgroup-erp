import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";

import { ipasService } from "@/services/ipasService";
import { costingMatrixService } from "@/services/costingMatrixService";
import { costingKeys } from "@/components/costing/costingKeys";
import { ipasPendingPrefix, ipasSignerListLogKey, ipasSignerListsKey } from "@/components/ipas/ipasKeys";
import { COSTING_APPROVER_LISTS } from "@/constants/approvers";
import { ipasErrorMessage } from "@/utils/ipas";

/**
 * Every approver list in one map, `{ [listKey]: [{ employeeId }] }`, read from the two tables the lists live in
 * (`ipas_signer_lists`, `costing_signer_lists`), and the one setter that writes to the right one. Changes apply
 * at once and are logged by the database.
 */
export function useApproverLists() {
  const queryClient = useQueryClient();
  const ipas = useQuery({ queryKey: ipasSignerListsKey, queryFn: () => ipasService.getSignerLists() });
  const costing = useQuery({ queryKey: costingKeys.signerLists, queryFn: () => costingMatrixService.getSignerLists() });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ipasSignerListsKey });
    queryClient.invalidateQueries({ queryKey: ["costing"] });
    queryClient.invalidateQueries({ queryKey: ipasSignerListLogKey });
    queryClient.invalidateQueries({ queryKey: ipasPendingPrefix });
  };

  const save = useMutation({
    mutationFn: ({ listKey, employeeIds }) =>
      COSTING_APPROVER_LISTS.includes(listKey)
        ? costingMatrixService.setSignerList(listKey, employeeIds)
        : ipasService.setSignerList(listKey, employeeIds),
    onSuccess: () => {
      toast.success("List saved.");
      refresh();
    },
    onError: (error) => {
      toast.error(ipasErrorMessage(error));
      refresh();
    },
  });

  return {
    lists: { ...(ipas.data ?? {}), ...(costing.data ?? {}) },
    isLoading: ipas.isLoading || costing.isLoading,
    isError: ipas.isError || costing.isError,
    refetch: () => Promise.all([ipas.refetch(), costing.refetch()]),
    save,
  };
}
