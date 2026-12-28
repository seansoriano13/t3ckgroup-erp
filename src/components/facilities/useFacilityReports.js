import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { facilityReportsService } from "@/services/facilityReportsService";

const OPEN = ["facilities", "reports"];

export function useOpenReports() {
  return useQuery({ queryKey: OPEN, queryFn: facilityReportsService.listOpen, staleTime: 0, refetchOnWindowFocus: true });
}

/** A report action: says `done` when it works, the server's sentence when not, and reads the page again. */
export function useReportAction(mutationFn, { done, onDone } = {}) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => {
      if (done) toast.success(done);
      onDone?.();
    },
    onError: (err) => toast.error(err.message),
    // Returned, so the button stays busy until the page shows the answer.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["facilities"] }),
  });
}

/**
 * The tick button where a report may be open: ticking closes it. An area already
 * ticked has nothing left to tick, so its report is closed instead.
 */
export function useReportTick(mark, date) {
  const queryClient = useQueryClient();
  const { mutate: close } = useReportAction((report) => facilityReportsService.close(report.id, date));
  return (area, on, row, report) => {
    if (on && report) {
      queryClient.setQueryData(OPEN, (reports = []) => reports.filter((r) => r.id !== report.id));
      if (row?.status === "clean") return close(report);
    }
    mark({ area, date, act: on ? "tick" : "untick" });
  };
}
