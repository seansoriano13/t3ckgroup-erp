import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";

import { accessService } from "@/services/accessService";
import { accessKeys } from "./accessKeys";

export function useAccessOverview() {
  return useQuery({ queryKey: accessKeys.overview, queryFn: () => accessService.getOverview() });
}

/** Why the viewer may not change each group for this person (`null`: a new employee). */
export function useGroupRefusals(employeeId = null) {
  return useQuery({ queryKey: accessKeys.refusals(employeeId), queryFn: () => accessService.getRefusals(employeeId) });
}

/** Adds or removes at once: `change.mutate({ employeeId, groupId, on })`. */
export function useChangeMember() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ employeeId, groupId, on }) =>
      on ? accessService.addMember(employeeId, groupId) : accessService.removeMember(employeeId, groupId),
    onSuccess: () => toast.success("Access saved."),
    onError: (error) => toast.error(error.message || "Could not change the access."),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: accessKeys.all });
      queryClient.invalidateQueries({ queryKey: ["allEmployees"] });
      queryClient.invalidateQueries({ queryKey: ["employees"] });
    },
  });
}
