import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { facilityJobsService } from "@/services/facilityJobsService";

const FRESH = { staleTime: 0, refetchOnWindowFocus: true };

export function useExtraJobs(date) {
  return useQuery({ queryKey: ["facilities", "jobs", date], queryFn: () => facilityJobsService.listDay(date), ...FRESH });
}

/** Whether the person's day still takes changes. Asked only when `enabled`, for Facilities staff. */
export function useDayIsOpen(date, employeeId, enabled) {
  const { data } = useQuery({
    queryKey: ["facilities", "day-open", date, employeeId],
    queryFn: () => facilityJobsService.dayIsOpen(date, employeeId),
    enabled,
    ...FRESH,
  });
  return enabled && data === true;
}

/** `change.mutate(() => facilityJobsService.add(...))`: a refusal shows the server's sentence. */
export function useJobChange() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (run) => run(),
    onError: (err) => toast.error(err.message),
    // Returned, so the buttons stay busy until the page shows the answer.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["facilities"] }),
  });
}
