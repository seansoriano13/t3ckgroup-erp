import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import ModalShell from "@/components/ui/ModalShell";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldBox } from "@/components/ui/FieldBox";
import { RequiredMark } from "@/components/ui/RequiredMark";
import { departmentKey, memoService } from "@/services/memoService";

function AudienceForm({ memo, onOpenChange }) {
  const queryClient = useQueryClient();
  const departmentsQuery = useQuery({ queryKey: ["memoDepartments"], queryFn: () => memoService.departments() });
  const [everyone, setEveryone] = useState(!!memo.audience_all);
  const [picked, setPicked] = useState(memo.audience_departments ?? []);
  const [busy, setBusy] = useState(false);

  // Departments already on the Memo stay listed even if no active employee has them today.
  const names = [...(departmentsQuery.data ?? [])];
  for (const d of memo.audience_departments ?? []) if (!names.some((n) => departmentKey(n) === departmentKey(d))) names.push(d);
  const isPicked = (name) => picked.some((d) => departmentKey(d) === departmentKey(name));
  const ok = everyone || picked.length > 0;

  const submit = async (e) => {
    e.preventDefault();
    if (!ok) return;
    setBusy(true);
    try {
      await memoService.setAudience(memo.id, { audienceAll: everyone, departments: picked });
      // The signing list changes with the audience (added people asked, unsigned removed), on the same Version.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["memos"] }),
        queryClient.invalidateQueries({ queryKey: ["memoSigning", memo.id] }),
      ]);
      toast.success("Audience saved.");
      onOpenChange(false);
    } catch (err) {
      toast.error(err.message || "The audience could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell
      open
      onOpenChange={(next) => !busy && onOpenChange(next)}
      size="compact"
      badge="M"
      crumbs={["Memos", memo.number, "Who it is for"]}
      onSubmit={submit}
      actions={
        <Button type="submit" variant="primary" disabled={busy || !ok}>
          {busy ? "Saving…" : "Save"}
        </Button>
      }
    >
      <fieldset className="space-y-2" aria-required="true">
        <legend className="mb-1.5 flex items-center gap-1 pl-1 text-label font-bold uppercase tracking-widest text-muted-foreground">
          Who is it for
          <RequiredMark />
        </legend>
        <FieldBox inline className="text-sm font-semibold normal-case tracking-normal">
          <Checkbox checked={everyone} onCheckedChange={setEveryone} disabled={busy} />
          <span>Everyone</span>
        </FieldBox>
        {!everyone && (
          <div className="grid gap-2 sm:grid-cols-2">
            {names.map((name) => (
              <FieldBox key={name} inline className="text-sm normal-case tracking-normal">
                <Checkbox
                  checked={isPicked(name)}
                  onCheckedChange={(on) =>
                    setPicked((cur) => (on ? [...cur, name] : cur.filter((d) => departmentKey(d) !== departmentKey(name))))
                  }
                  disabled={busy}
                />
                <span>{name}</span>
              </FieldBox>
            ))}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          People added are asked to sign the current Version and get a notification. People removed lose only what they have not signed yet.
        </p>
      </fieldset>
    </ModalShell>
  );
}

/** HR changes the departments a Memo is for (#1586). */
export default function AudienceDialog({ memo, open, onOpenChange }) {
  if (!open || !memo) return null;
  return <AudienceForm key={memo.id} memo={memo} onOpenChange={onOpenChange} />;
}
