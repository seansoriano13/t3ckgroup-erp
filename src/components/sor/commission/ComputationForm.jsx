import { useEffect, useId, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { ArrowUpRight, ChevronDown, Copy, Plus, Printer, Trash2 } from "lucide-react";
import { Link } from "react-router";
import { cn } from "@/lib/utils";
import { useAuth } from "../../../context/AuthContext";
import { useEmployees } from "../../../hooks/useEmployees";
import { openComputationPrintWindow, printComputation } from "../../../lib/pdf/commissionComputationPrinter";
import { commissionComputationService } from "../../../services/commissionComputationService";
import { commissionService } from "../../../services/commissionService";
import { computationNumber, computeCommission, sameProject } from "../../../utils/commissionComputation";
import { sorHref } from "../../../utils/sorLink";
import StatusBadge from "../../StatusBadge";
import { Button, buttonVariants } from "../../ui/button";
import ConfirmDialog from "../../ui/ConfirmDialog";
import Dropdown from "../../ui/Dropdown";
import { FieldBox } from "../../ui/FieldBox";
import { Input } from "../../ui/input";
import { SearchSelect } from "../../ui/SearchSelect";
import WarningLine from "../../ui/WarningLine";
import ComputationHistory from "./ComputationHistory";
import { duplicateOf, fillFromSor, formatAmount, isSameDraft, parseAmount, saveProblems, valuesOf, withProjectType } from "./computationDraft";
import { computationState, formatPercent, projectTypeInfo } from "./commissionView";
import ComputationResult from "./ComputationResult";
import { computationSplit } from "./poolSplit";
import { computationZoom } from "./zoom/splitZoom";
import PartNames from "./PartNames";
import { ProjectTypeSwitch } from "./parts";

/** Fills the form from an SOR that is already in the app. First in the form, so it keeps its place while the SORs load. */
function FromSor({ picked, onPick }) {
  const { data, isLoading } = useQuery({
    queryKey: ["commissionDashboard", "REALIZED", "ALL"],
    queryFn: () => commissionService.getCommissionDashboardData({ scope: "REALIZED", dateFilter: null }),
  });
  const ledger = data?.dealLedger ?? [];
  if (!isLoading && ledger.length === 0) return null;
  return (
    <FieldBox plain bare label="Fill from an SOR">
      <SearchSelect
        value={picked ?? ""}
        onChange={(id) => onPick(ledger.find((d) => d.id === id))}
        placeholder="Choose an SOR"
        searchPlaceholder="Search by SOR, client or project"
        empty="No SOR matches. Only SORs with a Contract Date are here."
        disabled={isLoading}
        options={ledger.map((d) => ({
          value: d.id,
          label: `${d.sorCode || d.opportunityNo || "—"} · ${d.clientName}`,
          detail: d.projectTitle,
          keywords: d.opportunityNo,
        }))}
        className="h-11"
      />
    </FieldBox>
  );
}

/** The SOR a computation was filled from: a link for someone who may open it, its reference alone for anyone else. */
function SorLine({ reference, linkId }) {
  return (
    <div className="space-y-1.5">
      <p className="text-sm font-semibold text-foreground">Filled from</p>
      {linkId ? (
        <Link to={sorHref(linkId)} title={`Open ${reference}`} className={cn(buttonVariants({ variant: "outline" }), "max-w-full max-lg:h-11")}>
          <span className="truncate">{reference}</span>
          <ArrowUpRight />
        </Link>
      ) : (
        <p className="text-sm text-muted-foreground">{reference}</p>
      )}
    </div>
  );
}

const RATE_FIELDS = [
  { key: "vatPercent", label: "VAT %" },
  { key: "withholdingPercent", label: "Withholding %" },
  { key: "poolPercent", label: "Pool %" },
];

/** What is wrong with the field above it. */
const Problem = ({ id, children }) =>
  children ? (
    <p id={id} role="alert" className="text-xs font-semibold text-destructive">
      {children}
    </p>
  ) : null;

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
      placement="bottom-start"
      usePortal
      matchTriggerWidth={false}
      trigger={() => (
        <Button type="button" variant="outline" size="lg" disabled={disabled} className="max-lg:h-11">
          <Printer /> {label} <ChevronDown />
        </Button>
      )}
    >
      {({ close }) => (
        <>
          {style("formal", "Formal", "Text and figures, for signing", close)}
          {style("colour", "Colour", "With the picture of how it splits", close)}
        </>
      )}
    </Dropdown>
  );
}

/**
 * One Commission Computation, new or saved: one column of fields, with what it comes to beside it
 * (ComputationResult). Its own width decides: with no room for both, the fields go first and Save stays at
 * the bottom of the screen. A saved one keeps the rates and shares it was saved with, so changing the
 * Formula tab later does not move it.
 */
export default function ComputationForm({ record, start, unsavedCopy, saved, splits, onDirty, onSaved, onNew, onDuplicate, onDeleted }) {
  const { user } = useAuth();
  const id = useId();
  const queryClient = useQueryClient();
  const { data: employees = [] } = useEmployees();
  // Held from the first render: a refetch of the list must not move the form under the person typing.
  const [initial] = useState(start);
  const [draft, setDraft] = useState(start);
  const [deleting, setDeleting] = useState(false);
  const [changingRates, setChangingRates] = useState(false);
  // Problems show once someone tried to save, and go as each field is filled in.
  const [tried, setTried] = useState(false);
  const patch = (change) => setDraft((d) => ({ ...d, ...change }));

  const values = useMemo(() => valuesOf(draft), [draft]);
  const result = useMemo(() => computeCommission(values), [values]);
  const split = useMemo(() => computationSplit(result), [result]);
  const zoom = useMemo(() => computationZoom(split, result, { ...values, released: !!values.releasedOn }), [split, result, values]);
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

  const problems = saveProblems(values);
  const shown = tried ? problems : {};
  const ready = () => {
    const [first] = Object.keys(problems);
    if (!first) return true;
    setTried(true);
    if (problems.rates) setChangingRates(true);
    document.getElementById(`${id}-${first}`)?.focus();
    return false;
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
      const printed = dirty || !record ? await save.mutateAsync() : record.id;
      await printComputation(printed, { printWindow, style, printedBy: user?.name ?? null });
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

  const namesOf = (part, department, roomy) => {
    const at = draft.departments.findIndex((d) => d.key === department.key);
    const typed = draft.departments[at]?.parts[part.index];
    return typed && <PartNames part={typed} people={part.people} roomy={roomy} onChange={(names) => setNames(at, part.index, names)} />;
  };
  const field = (key, name) => ({
    id: `${id}-${key}`,
    value: draft[name ?? key],
    onChange: (e) => patch({ [name ?? key]: e.target.value }),
    className: "h-11 sm:text-[15px] max-sm:text-base",
  });
  const wrong = (key) => (shown[key] ? { error: true, "aria-invalid": true, "aria-describedby": `${id}-${key}-problem` } : {});

  return (
    <section aria-label="Commission Computation" className="@container/form space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h2 className="flex min-h-8 items-center gap-2 text-lg font-bold tracking-tight text-foreground">
          {record ? computationNumber(record.number) : "New computation"}
          {record && <StatusBadge {...computationState(record)} />}
          {dirty && <span className="text-xs font-normal tracking-normal text-muted-foreground">Not saved yet</span>}
        </h2>
        {record && (
          <div className="-mx-2.5 flex flex-wrap items-center">
            <Button type="button" variant="ghost" onClick={onNew}>
              <Plus /> New
            </Button>
            <Button type="button" variant="ghost" onClick={() => onDuplicate(duplicateOf(draft, record.id))}>
              <Copy /> Duplicate
            </Button>
            <Button type="button" variant="ghost" onClick={() => setDeleting(true)}>
              <Trash2 /> Delete
            </Button>
          </div>
        )}
      </div>

      {/* A column of flex and not of grid until both fit: a sticky child of a grid stays inside its own row. */}
      <div className="flex flex-col gap-6 @[960px]/form:grid @[960px]/form:grid-cols-[300px_minmax(0,1fr)] @[1040px]/form:grid-cols-[340px_minmax(0,1fr)] @[960px]/form:grid-rows-[auto_1fr] @[960px]/form:gap-x-5 @[1040px]/form:gap-x-8">
        <div className="grid grid-cols-1 items-start gap-x-8 gap-y-[18px] @[640px]/form:grid-cols-2 @[960px]/form:grid-cols-1">
          <div className="grid grid-cols-1 gap-[18px]">
            {draft.sorReference && <SorLine reference={draft.sorReference} linkId={draft.sorLinkId} />}
            {!record && <FromSor picked={draft.opportunityId} onPick={(deal) => deal && setDraft((d) => fillFromSor(d, deal, splits))} />}
            <div className="space-y-1.5">
              <FieldBox plain required label="Contract value" hint="VAT included" htmlFor={`${id}-contractValue`} />
              <div className={cn("flex h-14 items-center rounded-xl border border-border bg-background px-3.5 focus-within:border-mauve-8 focus-within:ring-2 focus-within:ring-mauve-5", shown.contractValue && "border-destructive")}>
                <span className="text-2xl font-normal text-muted-foreground">₱</span>
                <Input
                  {...wrong("contractValue")}
                  {...field("contractValue")}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0.00"
                  onBlur={() => patch({ contractValue: formatAmount(parseAmount(draft.contractValue)) })}
                  className="h-13 border-0 bg-transparent px-2 text-[26px] font-bold tracking-tight tabular-nums outline-none focus-visible:border-transparent focus-visible:ring-0"
                />
              </div>
              <Problem id={`${id}-contractValue-problem`}>{shown.contractValue}</Problem>
            </div>
            <div className="space-y-1.5">
              <FieldBox plain required label="Client" htmlFor={`${id}-clientName`} />
              <Input {...wrong("clientName")} {...field("clientName")} />
              <Problem id={`${id}-clientName-problem`}>{shown.clientName}</Problem>
            </div>
            <div className="space-y-1.5">
              <FieldBox plain label="Project" hint="optional" htmlFor={`${id}-projectTitle`} />
              <Input {...field("projectTitle")} />
              {twins.length > 0 && (
                <WarningLine>
                  {`${computationNumber(twins[0].number)} is for the same client and project (${computationState(twins[0]).label.toLowerCase()}). Check it before you release this one.`}
                </WarningLine>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-[18px]">
            <div className="space-y-1.5">
              <p className="text-sm font-semibold text-foreground">Project type</p>
              <ProjectTypeSwitch large value={draft.projectType} onChange={(type) => setDraft((d) => withProjectType(d, type, splits))} />
              <p className="text-xs text-muted-foreground">{projectTypeInfo(draft.projectType)?.blurb}</p>
            </div>
            <div className="border-y border-border py-2.5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-foreground">Rates</p>
                  <p className="text-xs text-muted-foreground">
                    VAT {formatPercent(values.vatPercent)}, withholding {formatPercent(values.withholdingPercent)}, pool {formatPercent(values.poolPercent)}
                  </p>
                </div>
                <Button type="button" variant="outline" aria-expanded={changingRates} aria-label={changingRates ? "Done with the rates" : "Change the rates"} onClick={() => setChangingRates((on) => !on)} className="max-sm:h-11 max-sm:px-4">
                  {changingRates ? "Done" : "Change"}
                </Button>
              </div>
              {changingRates && (
                <div id={`${id}-rates`} tabIndex={-1} className="mt-3 grid grid-cols-3 gap-3 pb-1 outline-none">
                  {RATE_FIELDS.map(({ key, label }) => (
                    <FieldBox key={key} plain bare label={label} className="[&_label]:text-[13px]">
                      <Input type="number" step="0.001" min={0} max={100} {...field(key)} className="h-11 text-[15px] tabular-nums" />
                    </FieldBox>
                  ))}
                  <div className="col-span-3 empty:hidden">
                    <Problem>{shown.rates}</Problem>
                  </div>
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <FieldBox plain bare label="Date collected">
                <Input type="date" {...field("collectedOn")} />
              </FieldBox>
              <FieldBox plain bare label="Date released">
                <Input type="date" {...field("releasedOn")} />
              </FieldBox>
            </div>
            <FieldBox plain bare label="Note" hint="optional">
              <Input {...field("note")} />
            </FieldBox>
          </div>
        </div>

        <div className="z-20 flex gap-2 max-md:-mx-4 max-md:px-4 @max-[960px]/form:sticky @max-[960px]/form:bottom-0 @max-[960px]/form:order-last @max-[960px]/form:border-t @max-[960px]/form:border-border @max-[960px]/form:bg-background @max-[960px]/form:py-3">
          <Button type="button" size="lg" disabled={save.isPending || (!!record && !dirty)} onClick={saveNow} className="flex-1 max-lg:h-11 @[640px]/form:flex-none @[640px]/form:px-10 @[960px]/form:flex-1 @[960px]/form:px-2.5">
            {record ? "Save changes" : "Save"}
          </Button>
          <PrintMenu label={dirty || !record ? "Save and print" : "Print"} disabled={save.isPending} onPrint={print} />
        </div>

        <div className="@[960px]/form:col-start-2 @[960px]/form:row-span-2 @[960px]/form:row-start-1">
          <ComputationResult values={values} result={result} split={split} model={zoom} namesOf={namesOf} />
        </div>
      </div>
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
