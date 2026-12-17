import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { ArrowDown, ArrowUp, Pencil, Plus } from "lucide-react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { SelectField } from "../ui/SelectField";
import PageLoading from "../ui/PageLoading";
import QueryError from "../ui/QueryError";
import StatusBadge from "../StatusBadge";
import EditValueDialog from "./EditValueDialog";
import IpasFileRulesSwitches from "./IpasFileRulesSwitches";
import { ipasService } from "../../services/ipasService";
import {
  IPAS_DOCUMENT_APPLIES_TO,
  IPAS_DOCUMENT_APPLIES_TO_LABELS,
  IPAS_DOCUMENT_APPLIES_TO_VALUES,
  IPAS_DOCUMENT_USED_FOR,
  IPAS_DOCUMENT_USED_FOR_LABELS,
  IPAS_DOCUMENT_USED_FOR_VALUES,
  IPAS_OPTION_LIST,
  IPAS_OPTION_LIST_LABELS,
  IPAS_OPTION_LIST_NOUNS,
  IPAS_REQUIRED_BEFORE_LABELS,
  IPAS_REQUIRED_BEFORE_VALUES,
} from "../../constants/ipas";
import { ipasErrorMessage } from "../../utils/ipas";
import { ipasFiledOptionsKey, ipasOptionsKey } from "./ipasKeys";

const APPLIES_TO_OPTIONS = IPAS_DOCUMENT_APPLIES_TO_VALUES.map((value) => ({
  value,
  label: IPAS_DOCUMENT_APPLIES_TO_LABELS[value],
}));
const USED_FOR_OPTIONS = IPAS_DOCUMENT_USED_FOR_VALUES.map((value) => ({
  value,
  label: IPAS_DOCUMENT_USED_FOR_LABELS[value],
}));

/** "Required before" (#959): not required, or the screen whose sign-off waits for the file. */
const NOT_REQUIRED = "none";
const REQUIRED_BEFORE_OPTIONS = [
  { value: NOT_REQUIRED, label: "Not required" },
  ...IPAS_REQUIRED_BEFORE_VALUES.map((value) => ({ value: String(value), label: IPAS_REQUIRED_BEFORE_LABELS[value] })),
];

const SYSTEM_KEY_HINT = "Used by the app to recognise this entry. Renaming it is fine.";
const FILED_HINT = "Used on a filed IPAS. Deactivate it and add a new one instead.";

/**
 * One option list of the IPAS settings (#244): add, rename, reorder and
 * deactivate. A document kind (#246) is also marked: which Source it is
 * suggested for (Import, Local or both) and whether it is documentation, filing
 * or both. Options are never deleted. A deactivated option is no longer
 * offered for new rows and stays on the rows that already use it. An option a
 * filed IPAS uses can't be renamed or re-marked (the database refuses, for
 * everyone): deactivate it and add a new one. Writable by
 * Purchasing access and Super Admins (the database decides). On the Document kinds list a
 * Super Admin also sets each kind's "Required before" and the two file switches (#959).
 *
 * `readOnly` (#1258) shows the list as it stands, with no add form and no controls, for someone who may read
 * the IPAS but may not change the lists. The database refuses their writes either way.
 */
export default function IpasOptionListEditor({ list, isSuperAdmin = false, readOnly = false }) {
  const queryClient = useQueryClient();
  const noun = IPAS_OPTION_LIST_NOUNS[list] ?? "option";
  const [label, setLabel] = useState("");
  const [renaming, setRenaming] = useState(null);
  const isDocumentKind = list === IPAS_OPTION_LIST.DOCUMENT_KIND;
  const [appliesTo, setAppliesTo] = useState(IPAS_DOCUMENT_APPLIES_TO.BOTH);
  const [usedFor, setUsedFor] = useState(IPAS_DOCUMENT_USED_FOR.DOCUMENTATION);

  const { data: options = [], isLoading, isError, refetch } = useQuery({
    queryKey: ipasOptionsKey(list),
    queryFn: () => ipasService.listOptions(list),
  });

  // The options a filed IPAS uses keep their name and marks.
  const { data: filedIds = [] } = useQuery({
    queryKey: ipasFiledOptionsKey,
    queryFn: () => ipasService.listFiledOptionIds(),
  });
  const isLocked = (option) => filedIds.includes(option.id);

  const changed = () => {
    queryClient.invalidateQueries({ queryKey: ipasOptionsKey(list) });
    queryClient.invalidateQueries({ queryKey: ipasFiledOptionsKey });
    // Open IPAS pages read the options with the IPAS.
    queryClient.invalidateQueries({ queryKey: ["ipas", "one"] });
  };
  const failed = (error) => toast.error(ipasErrorMessage(error));

  const add = useMutation({
    mutationFn: () =>
      ipasService.saveOption({ list, label, ...(isDocumentKind ? { appliesTo, usedFor } : {}) }),
    onSuccess: (row) => {
      toast.success(`${row.label} added.`);
      setLabel("");
      changed();
    },
    onError: failed,
  });

  const rename = useMutation({
    mutationFn: ({ id, value }) => ipasService.saveOption({ id, list, label: value }),
    onSuccess: () => {
      toast.success("Renamed.");
      changed();
    },
    onError: failed,
  });

  const mark = useMutation({
    mutationFn: ({ option, ...marks }) => ipasService.saveOption({ id: option.id, list, label: option.label, ...marks }),
    onSuccess: () => {
      toast.success("Saved.");
      changed();
    },
    onError: failed,
  });

  const toggle = useMutation({
    mutationFn: ({ id, active }) => ipasService.setOptionActive(id, active),
    onSuccess: (row) => {
      toast.success(row.active ? `${row.label} is offered again.` : `${row.label} deactivated. Rows that use it keep it.`);
      changed();
    },
    onError: failed,
  });

  const move = useMutation({
    mutationFn: ({ id, by }) => {
      const ids = options.map((o) => o.id);
      const from = ids.indexOf(id);
      const to = from + by;
      if (from < 0 || to < 0 || to >= ids.length) return Promise.resolve();
      [ids[from], ids[to]] = [ids[to], ids[from]];
      return ipasService.reorderOptions(list, ids);
    },
    onSuccess: changed,
    onError: failed,
  });

  const busy = add.isPending || toggle.isPending || move.isPending || rename.isPending || mark.isPending;

  if (isLoading) return <PageLoading label="this list" />;
  if (isError) return <QueryError title="This list could not be loaded." onRetry={refetch} />;

  return (
    <div className="space-y-4">
      {isDocumentKind && !readOnly && <IpasFileRulesSwitches isSuperAdmin={isSuperAdmin} />}
      {!readOnly && (
      <form
        // On a phone the document kind's two pickers and Add move under the name box, so nothing runs off the screen. Add sits level with the name box, and the pickers match its 40px height.
        className={`flex items-center gap-2 ${isDocumentKind ? "max-md:flex-wrap" : ""}`}
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && label.trim()) add.mutate();
        }}
      >
        <div className={`flex-1 ${isDocumentKind ? "max-md:basis-full" : ""}`}>
          <Input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={`Add a ${noun}`}
            aria-label={`New ${noun}`}
          />
        </div>
        {isDocumentKind && (
          <>
            <SelectField
              options={APPLIES_TO_OPTIONS}
              value={appliesTo}
              onChange={setAppliesTo}
              className="w-auto data-[size=default]:h-10"
              aria-label="New document kind: Source"
            />
            <SelectField
              options={USED_FOR_OPTIONS}
              value={usedFor}
              onChange={setUsedFor}
              className="w-auto data-[size=default]:h-10"
              aria-label="New document kind: used for"
            />
          </>
        )}
        <Button type="submit" className="gap-1.5" disabled={busy || label.trim() === ""}>
          <Plus size={14} />
          Add
        </Button>
      </form>
      )}

      {options.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
          Nothing on the {IPAS_OPTION_LIST_LABELS[list]?.toLowerCase() ?? "list"} yet.
        </p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {options.map((option, index) => (
            <li
              key={option.id}
              data-testid="ipas-option-row"
              className={`flex items-center gap-2 px-3 py-2 sm:gap-3 sm:px-4 sm:py-2.5 ${isDocumentKind ? "max-xl:flex-wrap" : ""} ${option.active ? "" : "bg-muted/30"}`}
            >
              {!readOnly && (
              <div className="flex shrink-0 sm:flex-col">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Move ${option.label} up`}
                  disabled={busy || index === 0}
                  onClick={() => move.mutate({ id: option.id, by: -1 })}
                >
                  <ArrowUp />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Move ${option.label} down`}
                  disabled={busy || index === options.length - 1}
                  onClick={() => move.mutate({ id: option.id, by: 1 })}
                >
                  <ArrowDown />
                </Button>
              </div>
              )}

              <div className="min-w-0 flex-1">
                {/* The Deactivated badge sits after the name and drops under it when the row is narrow, so the name is never squeezed out. */}
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span
                    title={option.system_key ? SYSTEM_KEY_HINT : undefined}
                    className={`block min-w-0 max-w-full truncate text-[13px] font-medium ${
                      option.active ? "text-foreground" : "text-muted-foreground line-through"
                    }`}
                  >
                    {option.label}
                  </span>
                  {!option.active && <StatusBadge theme="mauve" label="Deactivated" />}
                </div>
                {!readOnly && isLocked(option) && <span className="block text-xs text-muted-foreground">{FILED_HINT}</span>}
              </div>

              {isDocumentKind && !readOnly && (
                // Below 1280px the three pickers take their own line under the name, which keeps the name readable.
                <div className="flex items-center gap-2 sm:gap-3 max-xl:order-last max-xl:basis-full max-xl:flex-wrap">
                  <SelectField
                    size="sm"
                    options={APPLIES_TO_OPTIONS}
                    value={option.applies_to ?? IPAS_DOCUMENT_APPLIES_TO.BOTH}
                    disabled={busy || isLocked(option)}
                    onChange={(value) => mark.mutate({ option, appliesTo: value })}
                    className="w-auto"
                    aria-label={`${option.label}: Source`}
                  />
                  <SelectField
                    size="sm"
                    options={USED_FOR_OPTIONS}
                    value={option.used_for ?? IPAS_DOCUMENT_USED_FOR.DOCUMENTATION}
                    disabled={busy || isLocked(option)}
                    onChange={(value) => mark.mutate({ option, usedFor: value })}
                    className="w-auto"
                    aria-label={`${option.label}: used for`}
                  />
                  <SelectField
                    size="sm"
                    options={REQUIRED_BEFORE_OPTIONS}
                    value={option.required_before == null ? NOT_REQUIRED : String(option.required_before)}
                    disabled={busy || !isSuperAdmin}
                    onChange={(value) =>
                      mark.mutate({ option, requiredBefore: value === NOT_REQUIRED ? null : Number(value) })
                    }
                    className="w-auto"
                    aria-label={`${option.label}: required before`}
                  />
                </div>
              )}

              {!readOnly && (
              <>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Rename ${option.label}`}
                disabled={isLocked(option)}
                title={isLocked(option) ? FILED_HINT : undefined}
                onClick={() => setRenaming(option)}
              >
                <Pencil />
              </Button>
              <Switch
                size="sm"
                checked={option.active}
                disabled={busy}
                aria-label={`${option.label} is offered`}
                onCheckedChange={(active) => toggle.mutate({ id: option.id, active })}
              />
              </>
              )}
            </li>
          ))}
        </ul>
      )}

      {readOnly && (
        <p className="text-xs text-muted-foreground" data-testid="ipas-option-readonly-note">
          You can look at this list, not change it. People with Purchasing access and Super Admins change it.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        A deactivated {noun} is no longer offered for new rows, and stays on the rows that already use it. Options are
        never deleted.
      </p>

      <EditValueDialog
        open={!readOnly && renaming !== null}
        onOpenChange={(open) => !open && setRenaming(null)}
        title={`Rename ${noun}`}
        description="Rows that use it show the new name."
        label="Name"
        initialValue={renaming?.label ?? ""}
        submitLabel="Rename"
        onSubmit={(value) => rename.mutateAsync({ id: renaming.id, value })}
      />
    </div>
  );
}
