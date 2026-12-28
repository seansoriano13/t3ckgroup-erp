import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";

import { repairKeys } from "./repairKeys";

/** Runs one write, says why it was refused, and reads the list again. */
export function useRepairAction() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);

  const run = async (write, done) => {
    setBusy(true);
    try {
      const result = await write();
      await queryClient.invalidateQueries({ queryKey: repairKeys.all });
      if (done) toast.success(done);
      return { ok: true, result };
    } catch (error) {
      // The database prefixes its words with the function's name.
      toast.error(String(error?.message ?? "That could not be saved.").replace(/^repair_\w+: /, ""));
      return { ok: false };
    } finally {
      setBusy(false);
    }
  };

  return { busy, run };
}
