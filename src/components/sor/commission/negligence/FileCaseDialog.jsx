import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { manilaToday } from "@/lib/manilaDate.js";
import { useAuth } from "../../../../context/AuthContext";
import { useFileAttachments } from "../../../../hooks/useFileAttachments";
import { negligenceService } from "../../../../services/negligenceService";
import { AttachmentField } from "../../../ui/Attachments";
import { Button } from "../../../ui/button";
import { FieldBox } from "../../../ui/FieldBox";
import { Input } from "../../../ui/input";
import ModalShell from "../../../ui/ModalShell";
import { RequiredMark } from "../../../ui/RequiredMark";
import { SelectField } from "../../../ui/SelectField";
import { Textarea } from "../../../ui/textarea";
import WarningLine from "../../../ui/WarningLine";
import { refreshCommission } from "../refreshCommission";
import { LEVELS } from "./negligenceView";

/** The choice that names the whole department. No employee id reads like this. */
const EVERYONE = "everyone";

const needed = (label) => (
  <span>
    {label} <RequiredMark />
  </span>
);

/** Files a Negligence Case (#1909). `departments` are those the viewer may file in, each with who has a share there. */
export default function FileCaseDialog({ opportunityId, departments, onClose }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ departmentId: departments.length === 1 ? departments[0].id : "", about: "", level: "", happenedOn: "", description: "" });
  const set = (values) => setForm((f) => ({ ...f, ...values }));
  const proof = useFileAttachments({ uploadFile: negligenceService.uploader(user?.id) });
  const people = departments.find((d) => d.id === form.departmentId)?.people ?? [];
  const today = manilaToday();
  const inFuture = form.happenedOn > today;
  const ready = form.departmentId && form.about && form.level && form.happenedOn && !inFuture && form.description.trim() && proof.files.length > 0;
  const dirty = !!(form.about || form.level || form.happenedOn || form.description || proof.files.length);

  const file = useMutation({
    mutationFn: async () =>
      negligenceService.file({
        opportunityId,
        departmentId: form.departmentId,
        employeeId: form.about === EVERYONE ? null : form.about,
        level: form.level,
        happenedOn: form.happenedOn,
        description: form.description.trim(),
        files: await proof.upload(),
      }),
    onSuccess: () => {
      toast.success("Case filed. The person was told.");
      refreshCommission(queryClient, "negligence");
      onClose();
    },
    onError: (err) => err.name !== "AbortError" && toast.error(err.message),
  });

  return (
    <ModalShell
      open
      onOpenChange={(open) => !open && !file.isPending && onClose()}
      layer="dialog"
      badge="C"
      title="File a Negligence Case"
      crumbs={["Commission", "File a Negligence Case"]}
      dirty={dirty && !file.isPending}
      discardWhat="case"
      bodyClassName="overflow-y-auto p-4 sm:p-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !file.isPending) file.mutate();
      }}
      actions={
        <Button type="submit" disabled={!ready || file.isPending}>
          {file.isPending ? "Filing…" : "File case"}
        </Button>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          The person it is about is told at once and has 5 days to give their side. Then the Commission Final Approvers decide. Co-workers do not see it.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          {departments.length > 1 && (
            <SelectField
              label={needed("Department")}
              required
              placeholder="Choose a department"
              value={form.departmentId}
              onChange={(departmentId) => set({ departmentId, about: "" })}
              options={departments.map((d) => ({ value: d.id, label: d.name }))}
            />
          )}
          <SelectField
            label={needed("Who it is about")}
            required
            placeholder={form.departmentId ? "Choose a person" : "Choose a department first"}
            disabled={!form.departmentId}
            value={form.about}
            onChange={(about) => set({ about })}
            options={[...people.map((p) => ({ value: p.id, label: p.name })), ...(people.length > 1 ? [{ value: EVERYONE, label: "The whole department" }] : [])]}
          />
          <SelectField label={needed("Level")} required placeholder="Choose a level" value={form.level} onChange={(level) => set({ level })} options={LEVELS} />
          <Input
            type="date"
            label={needed("Day it happened")}
            required
            max={today}
            value={form.happenedOn}
            onChange={(e) => set({ happenedOn: e.target.value })}
            error={inFuture ? "This day has not come yet." : undefined}
          />
        </div>
        {form.about === EVERYONE && (
          <WarningLine>Only when no one person is to blame. Everyone with a share there is told, and both Final Approvers have to agree.</WarningLine>
        )}
        <FieldBox label="What happened" required bare>
          <Textarea
            rows={4}
            value={form.description}
            onChange={(e) => set({ description: e.target.value })}
            placeholder="Say what happened, where and what it caused. The person reads this."
          />
        </FieldBox>
        <AttachmentField label={needed("Proof")} attachments={proof} disabled={file.isPending} hint="At least one file: a photo, a message or a document." />
      </div>
    </ModalShell>
  );
}
