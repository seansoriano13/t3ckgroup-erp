import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { FieldBox } from "@/components/ui/FieldBox";
import { Input } from "@/components/ui/input";
import { memoService, MEMO_FALLBACK_PINNED_HOURS, MEMO_MAX_PINNED_HOURS, MEMO_MIN_PINNED_HOURS, isWholeHours } from "@/services/memoService";

/** HR and Super Admin change the default pinned hours a new Memo starts with. */
export default function DefaultHoursDialog({ open, onOpenChange, employeeId }) {
  const queryClient = useQueryClient();
  const { data } = useQuery({ queryKey: ["memoDefaultHours"], queryFn: () => memoService.getDefaultPinnedHours(), enabled: open });
  const [input, setInput] = useState(null);
  const [busy, setBusy] = useState(false);
  const value = input ?? String(data ?? MEMO_FALLBACK_PINNED_HOURS);
  const ok = isWholeHours(value);

  const save = async (e) => {
    e.preventDefault();
    if (!ok) return;
    setBusy(true);
    try {
      await memoService.setDefaultPinnedHours(Number(value), employeeId);
      await queryClient.invalidateQueries({ queryKey: ["memoDefaultHours"] });
      toast.success("Default saved.");
      setInput(null);
      onOpenChange(false);
    } catch (err) {
      toast.error(err.message || "The default could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="sm:max-w-sm">
        {/* On a phone the form fills the sheet, so Save sits at the bottom like other dialogs, not mid-screen. */}
        <form onSubmit={save} className="space-y-4 max-md:flex max-md:flex-1 max-md:flex-col">
          <DialogHeader>
            <DialogTitle>Default pinned hours</DialogTitle>
            <DialogDescription>A new Memo starts with this many hours. You can still change it on each Memo.</DialogDescription>
          </DialogHeader>
          <FieldBox label="Hours" required bare htmlFor="memo-default-hours">
            <Input
              id="memo-default-hours"
              type="number"
              inputMode="numeric"
              min={MEMO_MIN_PINNED_HOURS}
              max={MEMO_MAX_PINNED_HOURS}
              step={1}
              value={value}
              onChange={(e) => setInput(e.target.value)}
              aria-required="true"
              aria-invalid={!ok}
            />
            <p className={`text-xs ${ok ? "text-muted-foreground" : "text-red-11"}`}>
              Whole hours, from {MEMO_MIN_PINNED_HOURS} to {MEMO_MAX_PINNED_HOURS}.
            </p>
          </FieldBox>
          <DialogFooter>
            <Button type="submit" variant="primary" disabled={!ok || busy}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
