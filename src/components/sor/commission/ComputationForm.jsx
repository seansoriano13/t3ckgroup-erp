import { useEffect, useId, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { ChevronDown, Copy, Plus, Printer, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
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
import Dropdown from "../../ui/Dropdown";
import { FieldBox } from "../../ui/FieldBox";
import { Input } from "../../ui/input";
import { SelectField } from "../../ui/SelectField";
import WarningLine from "../../ui/WarningLine";
import ComputationHistory from "./ComputationHistory";
import { duplicateOf, fillFromSor, formatAmount, isSameDraft, parseAmount, valuesOf, whyNotSaved, withProjectType } from "./computationDraft";
import { computationState, formatPercent, projectTypeInfo } from "./commissionView";
import DialBoard from "./dial/DialBoard";
import { computationDial } from "./dial/dialModel";
import PartNames from "./PartNames";
import { ProjectTypeSwitch } from "./parts";
import StepsRail from "./StepsRail";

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
        className="w-full data-[size=default]:h-10"
      />
    </FieldBox>
  );
}

const RATE_FIELDS = [
  { key: "vatPercent", label: "VAT %", className: "lg:col-span-1" },
  { key: "withholdingPercent", label: "Withholding %" },
  { key: "poolPercent", label: "Pool %" },
];

/** Print, in one of the two styles of the Commission Computation Sheet. */
function PrintMenu({ label, disabled, onPrint }) {
  const style = (value, name, detail, close) => (
    <Button
      type="button"
      variant="ghost"
      className="h-auto w-full flex-col items-start gap-0 rounded-lg px-3 py-2"
      onClick={() => {
        close();
        onPrint(value);
      }}
    >
      <span className="text-sm font-semibold text-foreground">{name}</span>
      <span className="text-xs font-normal text-muted-foreground">{detail}</span>
    </Button>
  );
  return (
    <Dropdown
      disabled={disabled}
      placement="bottom-end"
      trigger={() => (
        <Button type="button" variant="outline" size="sm" disabled={disabled}>
          <Printer /> {label} <ChevronDown />
        </Button>
      )}
    >
      {({ close }) => (
        <>
          {style("formal", "Formal", "Text and figures, for signing", close)}
          {style("colour", "Colour", "With the dial, to show the split", close)}
        </>
      )}
    </Dropdown>
  );
}

/**
 * One Commission Computation, new or saved: what is typed along the top, then the dial with every
 * department's and person's share, and the steps to the pool under it. A saved one keeps the rates and shares it was
 * saved with, so changing the Formula tab later does not move it.
 */
export default function ComputationForm({ record, start, unsavedCopy, saved, splits, onDirty, onSaved, onNew, onDuplicate, onDeleted }) {
  const { user } = useAuth();
  const contractId = useId();
  const queryClient = useQueryClient();
  const { data: employees = [] } = useEmployees();
  // Held from the first render: a refetch of the list must not move the form under the person typing.
  const [initial] = useState(start);
  const [draft, setDraft] = useState(start);
  const [deleting, setDeleting] = useState(false);
  const [more, setMore] = useState(false);
  const patch = (change) => setDraft((d) => ({ ...d, ...change }));

  const values = useMemo(() => valuesOf(draft), [draft]);
  const result = useMemo(() => computeCommission(values), [values]);
  const dial = useMemo(() => computationDial(result), [result]);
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
  const print = async (style) => {
    if (!ready()) return;
    const printWindow = openComputationPrintWindow();
    if (!printWindow) {
      toast.error("Popup blocked. Allow popups to print.");
      return;
    }
    try {
      const id = dirty || !record ? await save.mutateAsync() : record.id;
      await printComputation(id, { printWindow, style, printedBy: user?.name ?? null });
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
          <PrintMenu label={dirty || !record ? "Save and print" : "Print"} disabled={save.isPending} onPrint={print} />
          <Button type="button" size="sm" disabled={save.isPending || (!!record && !dirty)} onClick={saveNow}>
            {record ? "Save changes" : "Save"}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-6 gap-x-4 gap-y-3 rounded-2xl border border-border bg-card p-4 lg:grid-cols-12">
        <FieldBox label="Contract value" htmlFor={contractId} bare className="col-span-6 lg:col-span-3 lg:row-span-2">
          <div className="flex h-14 items-center rounded-xl border border-border bg-background px-4 focus-within:border-mauve-8 focus-within:ring-2 focus-within:ring-mauve-5 lg:h-auto lg:flex-1">
            <span className="text-2xl font-normal text-muted-foreground">₱</span>
            <Input
              id={contractId}
              inputMode="decimal"
              placeholder="0.00"
              value={draft.contractValue}
              onChange={(e) => patch({ contractValue: e.target.value })}
              onBlur={() => patch({ contractValue: formatAmount(parseAmount(draft.contractValue)) })}
              className="h-14 border-0 bg-transparent px-2 text-2xl font-bold tabular-nums text-foreground outline-none focus-visible:border-transparent focus-visible:ring-0 lg:text-[28px]"
            />
            <span className="shrink-0 text-xs font-medium text-muted-foreground">VAT incl.</span>
          </div>
        </FieldBox>
        <div className="col-span-6 lg:col-span-3" title={projectTypeInfo(draft.projectType)?.blurb}>
          <FieldBox label="Project Type" className="mb-1.5 pl-1" />
          <ProjectTypeSwitch value={draft.projectType} onChange={(type) => setDraft((d) => withProjectType(d, type, splits))} />
        </div>
        <FieldBox label="Client" bare required className="col-span-6 sm:col-span-3">
          <Input value={draft.clientName} onChange={(e) => patch({ clientName: e.target.value })} />
        </FieldBox>
        <FieldBox label="Project" bare className="col-span-6 sm:col-span-3">
          <Input value={draft.projectTitle} onChange={(e) => patch({ projectTitle: e.target.value })} />
        </FieldBox>
        {/* On a phone the rest waits behind one button, so the dial is near the amount. */}
        <Button type="button" variant="ghost" aria-expanded={more} onClick={() => setMore((m) => !m)} className="col-span-6 h-auto justify-between px-1 py-1 text-left sm:hidden">
          <span>
            <span className="block text-sm font-semibold text-foreground">Dates, rates and note</span>
            <span className="block text-xs font-normal text-muted-foreground">
              VAT {formatPercent(values.vatPercent)}, withholding {formatPercent(values.withholdingPercent)}, pool {formatPercent(values.poolPercent)}
            </span>
          </span>
          <ChevronDown className={cn("transition-transform", more && "rotate-180")} />
        </Button>
        <div className={cn("col-span-6 grid grid-cols-6 items-end gap-x-4 gap-y-3 lg:col-span-9 lg:grid-cols-9", !more && "max-sm:hidden")}>
          <FieldBox label="Date collected" bare className="col-span-3 lg:col-span-2">
            <Input type="date" value={draft.collectedOn} onChange={(e) => patch({ collectedOn: e.target.value })} />
          </FieldBox>
          <FieldBox label="Date released" bare className="col-span-3 lg:col-span-2">
            <Input type="date" value={draft.releasedOn} onChange={(e) => patch({ releasedOn: e.target.value })} />
          </FieldBox>
          {RATE_FIELDS.map(({ key, label, className }) => (
            <FieldBox key={key} label={label} bare className={cn("col-span-2", className)}>
              <Input type="number" step="0.001" min={0} max={100} value={draft[key]} onChange={(e) => patch({ [key]: e.target.value })} className="tabular-nums" />
            </FieldBox>
          ))}
        </div>
        <div className={cn("col-span-6 grid items-start gap-x-4 gap-y-3 sm:grid-cols-2 lg:col-span-12", !more && "max-sm:hidden")}>
          <FieldBox label="Note" bare className={record ? "sm:col-span-2" : ""}>
            <Input value={draft.note} onChange={(e) => patch({ note: e.target.value })} />
          </FieldBox>
          {!record && <FromSor onPick={(deal) => deal && setDraft((d) => fillFromSor(d, deal, splits))} />}
        </div>
        {twins.length > 0 && (
          <div className="col-span-6 lg:col-span-12">
            <WarningLine>
              {`${computationNumber(twins[0].number)} is for the same client and project (${computationState(twins[0]).label.toLowerCase()}). Check it before you release this one.`}
            </WarningLine>
          </div>
        )}
      </div>

      <DialBoard
        dial={dial}
        label="Commission Pool"
        note={`${formatPercent(values.poolPercent)} of ${formatPHP(result.commissionable)}`}
        empty="Type a contract value to see who gets what."
        partBody={(part) => {
          const at = draft.departments.findIndex((d) => d.key === part.department.key);
          const typed = draft.departments[at]?.parts[part.index];
          return typed && <PartNames part={typed} people={part.people} onChange={(names) => setNames(at, part.index, names)} />;
        }}
      >
        <StepsRail values={values} result={result} />
      </DialBoard>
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
