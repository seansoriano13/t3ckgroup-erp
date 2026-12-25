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

/** A change to who holds what: the Access page and the staff lists read it again. */
function useAccessMutation({ mutationFn, saved, failed }) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => toast.success(saved),
    onError: (error) => toast.error(error.message || failed),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: accessKeys.all });
      queryClient.invalidateQueries({ queryKey: ["allEmployees"] });
      queryClient.invalidateQueries({ queryKey: ["employees"] });
    },
  });
}

/** Makes or changes a group: `save.mutate({ id, name, description, rights })`. */
export function useSaveGroup() {
  return useAccessMutation({
    mutationFn: (group) => accessService.saveGroup(group),
    saved: "Access Group saved.",
    failed: "Could not save the Access Group.",
  });
}

/** `remove.mutate(groupId)`. */
export function useRemoveGroup() {
  return useAccessMutation({
    mutationFn: (groupId) => accessService.removeGroup(groupId),
    saved: "Access Group removed.",
    failed: "Could not remove the Access Group.",
  });
}

/** Adds or removes at once: `change.mutate({ employeeId, groupId, on })`. */
export function useChangeMember() {
  return useAccessMutation({
    mutationFn: ({ employeeId, groupId, on }) =>
      on ? accessService.addMember(employeeId, groupId) : accessService.removeMember(employeeId, groupId),
    saved: "Access saved.",
    failed: "Could not change the access.",
  });
}
