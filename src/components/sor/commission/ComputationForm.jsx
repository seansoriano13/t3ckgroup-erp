import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Copy, Plus, Printer, Trash2 } from "lucide-react";
import { useAuth } from "../../../context/AuthContext";
import { formatPHP } from "../../../constants/sor";
import { useEmployees } from "../../../hooks/useEmployees";
import { openComputationPrintWindow, printComputation } from "../../../lib/pdf/commissionComputationPrinter";
import { commissionComputationService } from "../../../services/commissionComputationService";
import { commissionService } from "../../../services/commissionService";
import { computationNumber, computeCommission, sameProject } from "../../../utils/commissionComputation";
import StatusBadge from "../../StatusBadge";
import { Button } from "../../ui/button";
import ConfirmDialog from "../../ui/ConfirmDialog";
import { FieldBox } from "../../ui/FieldBox";
import { Input } from "../../ui/input";
import { SelectField } from "../../ui/SelectField";
import { Textarea } from "../../ui/textarea";
import WarningLine from "../../ui/WarningLine";
import ComputationHistory from "./ComputationHistory";
import ComputationSplit from "./ComputationSplit";
import { duplicateOf, fillFromSor, formatAmount, isSameDraft, parseAmount, valuesOf, whyNotSaved, withProjectType } from "./computationDraft";
import { DEPARTMENT_COLOR, computationState, projectTypeInfo } from "./commissionView";
import { FormulaStep, ProjectTypeSwitch } from "./parts";

/** Fills the form from an SOR that is already in the app. */
function FromSor({ onPick }) {
  const { data } = useQuery({
    queryKey: ["commissionDashboard", "REALIZED", "ALL"],
    queryFn: () => commissionService.getCommissionDashboardData({ scope: "REALIZED", dateFilter: null }),
  });
  const ledger = data?.dealLedger ?? [];
  if (ledger.length === 0) return null;
  return (
    <FieldBox label="Fill from an SOR" bare>
      <SelectField
        value=""
        onChange={(id) => onPick(ledger.find((d) => d.id === id))}
        placeholder="Choose an SOR"
        options={ledger.map((d) => ({ value: d.id, label: `${d.sorCode || d.opportunityNo || "—"} · ${d.clientName}` }))}
        className="w-full"
      />
    </FieldBox>
  );
}

const RATE_FIELDS = [
  { key: "vatPercent", label: "VAT %" },
  { key: "withholdingPercent", label: "Withholding %" },
  { key: "poolPercent", label: "Pool %" },
];

/**
 * One Commission Computation, new or saved: what is typed on the left, the steps to the pool on the
 * right, then every department's and person's share. A saved one keeps the rates and shares it was
 * saved with, so changing the Formula tab later does not move it.
 */
export default function ComputationForm({ record, start, unsavedCopy, saved, splits, onDirty, onSaved, onNew, onDuplicate, onDeleted }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const { data: employees = [] } = useEmployees();
  // Held from the first render: a refetch of the list must not move the form under the person typing.
  const [initial] = useState(start);
  const [draft, setDraft] = useState(start);
  const [deleting, setDeleting] = useState(false);
  const patch = (change) => setDraft((d) => ({ ...d, ...change }));

  const values = useMemo(() => valuesOf(draft), [draft]);
  const result = useMemo(() => computeCommission(values), [values]);
  const dirty = unsavedCopy || !isSameDraft(draft, initial);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["commissionComputations"] });
  const save = useMutation({
    mutationFn: () => commissionComputationService.save(record?.id ?? null, values),
    onSuccess: async (id) => {
      await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: ["commissionComputationHistory", id] })]);
      onSaved(id);
    },
  });
  const remove = useMutation({
    mutationFn: () => commissionComputationService.remove(record.id),
    onSuccess: async () => {
      toast.success(`${computationNumber(record.number)} deleted.`);
      onDeleted();
      await refresh();
    },
    onError: (err) => toast.error(err.message),
  });

  const ready = () => {
    const why = whyNotSaved(values);
    if (why) toast.error(why);
    return !why;
  };
  const saveNow = async () => {
    if (!ready()) return;
    try {
      await save.mutateAsync();
      toast.success("Commission Computation saved.");
    } catch (err) {
      toast.error(err.message);
    }
  };
  // The sheet always prints what is saved, so what is typed is saved first.
  const print = async () => {
    if (!ready()) return;
    const printWindow = openComputationPrintWindow();
    if (!printWindow) {
      toast.error("Popup blocked. Allow popups to print.");
      return;
    }
    try {
      const id = dirty || !record ? await save.mutateAsync() : record.id;
      await printComputation(id, { printWindow, printedBy: user?.name ?? null });
    } catch (err) {
      printWindow.close();
      toast.error(err.message);
    }
  };

  const twins = sameProject(saved, { id: record?.id, ...draft });
  const setNames = (department, part, names) =>
    setDraft((d) => ({
      ...d,
      departments: d.departments.map((x, i) => (i === department ? { ...x, parts: x.parts.map((p, j) => (j === part ? { ...p, names } : p)) } : x)),
    }));

  return (
    <section aria-label="Commission Computation" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          {record ? computationNumber(record.number) : "New computation"}
          {record && <StatusBadge {...computationState(record)} />}
          {dirty && <span className="text-xs font-normal text-muted-foreground">Not saved yet</span>}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          {record && (
            <>
              <Button type="button" variant="ghost" size="sm" onClick={onNew}>
                <Plus /> New
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => onDuplicate(duplicateOf(draft))}>
                <Copy /> Duplicate
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setDeleting(true)}>
                <Trash2 /> Delete
              </Button>
            </>
          )}
          <Button type="button" variant="outline" size="sm" disabled={save.isPending} onClick={print}>
            <Printer /> {dirty || !record ? "Save and print" : "Print"}
          </Button>
          <Button type="button" size="sm" disabled={save.isPending || (!!record && !dirty)} onClick={saveNow}>
            {record ? "Save changes" : "Save"}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 overflow-hidden rounded-xl border border-border bg-card lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <div className="min-w-0 space-y-5 border-b border-border p-4 sm:p-6 lg:border-b-0 lg:border-r">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <p id="computation-contract" className="text-sm font-medium text-muted-foreground">Contract value</p>
              <div className="mt-1.5 flex items-center rounded-xl border border-border bg-background px-4 focus-within:border-mauve-8 focus-within:ring-2 focus-within:ring-mauve-5">
                <span className="text-2xl font-semibold text-muted-foreground">₱</span>
                <Input
                  aria-labelledby="computation-contract"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={draft.contractValue}
                  onChange={(e) => patch({ contractValue: e.target.value })}
                  onBlur={() => patch({ contractValue: formatAmount(parseAmount(draft.contractValue)) })}
                  className="h-14 border-0 bg-transparent px-2 text-2xl font-semibold tabular-nums text-foreground outline-none focus-visible:border-transparent focus-visible:ring-0"
                />
                <span className="shrink-0 text-xs font-medium text-muted-foreground">VAT incl.</span>
              </div>
            </div>
            <div>
              <p className="mb-1.5 text-sm font-medium text-muted-foreground">Project Type</p>
              <ProjectTypeSwitch value={draft.projectType} onChange={(type) => setDraft((d) => withProjectType(d, type, splits))} />
              <p className="mt-1.5 text-xs text-muted-foreground">{projectTypeInfo(draft.projectType)?.blurb}</p>
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <FieldBox label="Client" bare required>
              <Input value={draft.clientName} onChange={(e) => patch({ clientName: e.target.value })} />
            </FieldBox>
            <FieldBox label="Project" bare>
              <Input value={draft.projectTitle} onChange={(e) => patch({ projectTitle: e.target.value })} />
            </FieldBox>
            <FieldBox label="Date collected" bare>
              <Input type="date" value={draft.collectedOn} onChange={(e) => patch({ collectedOn: e.target.value })} />
            </FieldBox>
            <FieldBox label="Date released" bare>
              <Input type="date" value={draft.releasedOn} onChange={(e) => patch({ releasedOn: e.target.value })} />
            </FieldBox>
          </div>
          {twins.length > 0 && (
            <WarningLine>
              {`${computationNumber(twins[0].number)} is for the same client and project (${computationState(twins[0]).label.toLowerCase()}). Check it before you release this one.`}
            </WarningLine>
          )}
          <div className="grid grid-cols-3 items-end gap-4">
            {RATE_FIELDS.map(({ key, label }) => (
              <FieldBox key={key} label={label} bare>
                <Input type="number" step="0.001" min={0} max={100} value={draft[key]} onChange={(e) => patch({ [key]: e.target.value })} className="tabular-nums" />
              </FieldBox>
            ))}
          </div>
          <div className={`grid gap-4 ${record ? "" : "sm:grid-cols-2"}`}>
            <FieldBox label="Note" bare>
              <Textarea rows={2} value={draft.note} onChange={(e) => patch({ note: e.target.value })} />
            </FieldBox>
            {!record && <FromSor onPick={(deal) => deal && setDraft((d) => fillFromSor(d, deal, splits))} />}
          </div>
        </div>

        <div className="min-w-0 p-4 sm:p-6">
          <ol className="relative">
            <span aria-hidden className="absolute bottom-3 left-[11px] top-3 w-px bg-border" />
            <FormulaStep op="−" amount={formatPHP(result.vat)} label={`VAT ${values.vatPercent}%`} tone="tax" />
            <FormulaStep op="−" amount={formatPHP(result.withholding)} label={`Withholding ${values.withholdingPercent}%`} tone="tax" />
            <FormulaStep op="=" amount={formatPHP(result.commissionable)} label="Commissionable Revenue" strong />
            <FormulaStep op="×" amount={`${values.poolPercent}%`} label="Pool rate" tone="pool" />
          </ol>
          <div className="mt-4 rounded-xl bg-muted/60 p-4">
            <p className="text-sm font-medium text-muted-foreground">Commission Pool</p>
            <p aria-label="Commission Pool" className="mt-1 text-3xl font-semibold tabular-nums tracking-tight text-foreground">{formatPHP(result.pool)}</p>
          </div>
        </div>
      </div>

      <ComputationSplit departments={draft.departments} result={result} colors={DEPARTMENT_COLOR} onNames={setNames} />
      <datalist id="commission-people">
        {employees.map((e) => (
          <option key={e.id} value={e.name} />
        ))}
      </datalist>

      {record && <ComputationHistory record={record} />}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={record ? `Delete ${computationNumber(record.number)}?` : "Delete?"}
        description="It leaves the list for everyone. Its history is kept."
        confirmLabel="Delete"
        tone="destructive"
        onConfirm={() => {
          setDeleting(false);
          remove.mutate();
        }}
      />
    </section>
  );
}
