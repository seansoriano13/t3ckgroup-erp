import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";

import { Switch } from "@/components/ui/switch";
import { transmittalService } from "@/services/transmittalService";
import { ipasErrorMessage } from "@/utils/ipas";
import { transmittalKeys } from "./transmittalKeys";

/** Blind count on or off (#2010). Super Admins only; the database logs each change. */
export default function TransmittalBlindCount() {
  const queryClient = useQueryClient();
  const key = [...transmittalKeys.all, "blind-count"];
  const { data: on } = useQuery({ queryKey: key, queryFn: () => transmittalService.blindCountOn() });
  const save = useMutation({
    mutationFn: (next) => transmittalService.setBlindCount(next),
    onSuccess: (done) => toast.success(done.blind_count ? "Blind count is on." : "Blind count is off."),
    onError: (error) => toast.error(ipasErrorMessage(error)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: transmittalKeys.all }),
  });

  return (
    <section className="rounded-xl border border-border bg-card p-4" data-testid="transmittal-blind-count">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-foreground">Blind count</h3>
        <Switch
          checked={on ?? false}
          disabled={on === undefined || save.isPending}
          onCheckedChange={(next) => save.mutate(next)}
          aria-label="Blind count"
        />
      </div>
      <p className="mt-0.5 text-xs text-muted-foreground">
        The people checking a Transmittal type their count before they see the expected number.
      </p>
    </section>
  );
}
