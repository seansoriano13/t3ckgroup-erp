import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { Plus, Save, Send } from "lucide-react";

import { Button } from "@/components/ui/button";
import { transmittalService } from "@/services/transmittalService";
import { ipasService } from "@/services/ipasService";
import { companyService } from "@/services/companyService";
import { TRANSMITTAL_LINE_KIND, TRANSMITTAL_OPTION_LIST, TRANSMITTAL_STATE } from "@/constants/transmittals";
import { matchCompany, quantityToFill, slipGaps, storedClaims, withOwnClaims } from "@/utils/transmittals";
import FillFromIpas from "./form/FillFromIpas";
import LineLiner from "./form/LineLiner";
import PoLineBrowser from "./form/PoLineBrowser";
import ReadinessStrip from "./form/ReadinessStrip";
import SlipProperties from "./form/SlipProperties";
import IpasPackingSuggestions from "./IpasPackingSuggestions";
import PackingListFiles from "./PackingListFiles";
import PackingListSection from "./PackingListSection";
import SectionTitle from "./SectionTitle";
import { transmittalKeys } from "./transmittalKeys";
import { ipasErrorMessage } from "../../utils/ipas";
import { useUnsavedRecordWork } from "@/hooks/useRecordTrail";

let lineCounter = 0;
const nextLineKey = () => `line-${++lineCounter}`;

/** A saved Transmittal's header as the form holds it. */
function headerFrom(existing, defaultOrigin = "") {
  return {
    origin: existing?.origin ?? defaultOrigin,
    originOther: existing?.originOther ?? "",
    checkWarehouse: existing ? existing.checkWarehouse : true,
    checkTechnical: existing ? existing.checkTechnical : true,
    checkOther: existing?.checkOther ?? "",
    priority: existing?.priority ?? "",
    entity: existing?.entity ?? "",
    productOther: existing?.productOther ?? "",
    itemLocationId: existing?.itemLocation?.id ?? null,
  };
}

function lineFrom(line) {
  return {
    key: nextLineKey(),
    id: line.id,
    kind: line.kind,
    ipasId: line.ipasId,
    ipasNumber: line.ipasNumber,
    poNumber: line.poNumber,
    odooPoLineId: line.odooPoLineId,
    description: line.description ?? "",
    unit: line.unit ?? "",
    quantity: String(line.quantity ?? ""),
    sorId: line.sor?.id ?? null,
    sorOptions: line.sor ? [{ id: line.sor.id, label: line.sor.salesReference }] : [],
    serialNumbers: line.serialNumbers ?? "",
    boxQuantity: line.boxQuantity ?? "",
    overClaimRemark: line.overClaimRemark ?? "",
    left: null,
  };
}

/** A P0 line picked from an IPAS: its name and unit are the Odoo ones, and its SORs the choices. */
function poLineFromPick(pick) {
  return {
    key: nextLineKey(),
    kind: TRANSMITTAL_LINE_KIND.PO_LINE,
    ipasId: pick.ipasId,
    ipasNumber: pick.ipasNumber,
    poNumber: pick.poNumber,
    odooPoLineId: pick.odooPoLineId,
    description: pick.productName ?? "",
    unit: pick.unit ?? "",
    quantity: quantityToFill(pick),
    sorId: pick.sors.length === 1 ? pick.sors[0].id : null,
    sorOptions: pick.sors.map((s) => ({ id: s.id, label: s.sales_reference })),
    serialNumbers: "",
    boxQuantity: "",
    overClaimRemark: "",
    left: pick.left ?? null,
  };
}

function typedLine(description = "") {
  return {
    key: nextLineKey(),
    kind: TRANSMITTAL_LINE_KIND.TYPED,
    ipasId: null,
    ipasNumber: null,
    poNumber: null,
    odooPoLineId: null,
    description,
    unit: "",
    quantity: "",
    sorId: null,
    sorOptions: [],
    serialNumbers: "",
    boxQuantity: "",
    overClaimRemark: "",
  };
}

const sameLine = (line, pick) => line.ipasId === pick.ipasId && line.odooPoLineId === pick.odooPoLineId;

/**
 * A Transmittal's header, products, references and lines (#252). Creates a
 * draft, or replaces an existing draft (`existing`). "Save draft" keeps it a
 * draft; "Submit" saves and submits it, which fixes it and opens the first
 * stage. The database refuses anything the screen lets through.
 *
 * Two panes: the live P0 lines on the left (click one to put it on the slip),
 * the slip on the right (header as property pills, lines as one-line rows).
 *
 * `actionsSlot`: when the form sits in a modal, the footer node to put Save draft
 * and Submit in (null while the footer is not mounted yet); left out, they sit
 * under the form.
 */
export default function TransmittalForm({ existing = null, defaultOrigin = "", onSaved, onCancel, actionsSlot, onDirtyChange }) {
  const queryClient = useQueryClient();
  // ?ipas=TGIPAS_… from an IPAS's "Raise a Transmittal": its number waits in "Fill from an IPAS".
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const fromIpas = existing ? "" : (searchParams.get("ipas") ?? "");
  const [header, setHeader] = useState(() => headerFrom(existing, defaultOrigin));
  const [productIds, setProductIds] = useState(() => existing?.products.map((p) => p.id) ?? []);
  const [referenceIds, setReferenceIds] = useState(() => existing?.references.map((r) => r.id) ?? []);
  const [lines, setLines] = useState(() => (existing ? existing.lines.map(lineFrom) : []));
  const [busy, setBusy] = useState(false);
  // Packing List files chosen on a new slip: it has no id yet, so they upload after the save (#1535).
  const [pendingFiles, setPendingFiles] = useState([]);

  // Whether anything was set on the slip (Raise a Transmittal asks before Esc throws it away).
  const dirty =
    lines.length > 0 ||
    pendingFiles.length > 0 ||
    productIds.length > 0 ||
    referenceIds.length > 0 ||
    JSON.stringify(header) !== JSON.stringify(headerFrom(existing, defaultOrigin));
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useUnsavedRecordWork(Boolean(dirty), "Discard your changes to this Transmittal?");

  const { data: options = [] } = useQuery({
    queryKey: transmittalKeys.options,
    queryFn: () => ipasService.listOptions(null, { includeInactive: false }),
  });
  const { data: companies = [] } = useQuery({
    queryKey: ["companies"],
    queryFn: () => companyService.getCompanies(),
  });
  const companyNames = companies.map((c) => c.name);
  const productOptions = options.filter((o) => o.list === TRANSMITTAL_OPTION_LIST.PRODUCT);
  const referenceOptions = options.filter((o) => o.list === TRANSMITTAL_OPTION_LIST.REFERENCE);
  const locationChoices = options.filter((o) => o.list === "item_location").map((o) => ({ value: o.id, label: o.label }));

  const setField = (field) => (value) => setHeader((prev) => ({ ...prev, [field]: value }));
  const patchHeader = (patch) => setHeader((prev) => ({ ...prev, ...patch }));

  const updateLine = (key, patch) =>
    setLines((prev) => prev.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  const removeLine = (key) => setLines((prev) => prev.filter((line) => line.key !== key));

  // The first P0 line sets the Company, unless one was already picked.
  // A reopened slip: "left" counts this slip's own stored lines, so give them back. The picker does it for
  // the lines it lists; "Fill from an IPAS" hands over lines as read, so they get it here, once.
  const ownClaims = useMemo(() => storedClaims(existing), [existing]);
  const addPickedLine = (pick) => {
    setLines((prev) => [...prev, poLineFromPick(pick)]);
    setHeader((prev) => (prev.entity ? prev : { ...prev, entity: matchCompany(companyNames, pick.entity) }));
  };
  const togglePick = (pick) =>
    lines.some((line) => sameLine(line, pick))
      ? setLines((prev) => prev.filter((line) => !sameLine(line, pick)))
      : addPickedLine(pick);
  const addPicks = (picks) => picks.filter((pick) => !lines.some((line) => sameLine(line, pick))).forEach(addPickedLine);
  const addTyped = (description = "") => setLines((prev) => [...prev, typedLine(description)]);

  // A submitted or closed slip is changed in place: no Submit, and its Checking ticks stay.
  const submitted = Boolean(existing?.state) && existing.state !== TRANSMITTAL_STATE.DRAFT;

  const linesPayload = lines.map((line) => ({
    id: line.id,
    kind: line.kind,
    ipasId: line.ipasId,
    odooPoLineId: line.odooPoLineId,
    description: line.description,
    unit: line.unit,
    quantity: line.quantity === "" ? null : Number(line.quantity),
    opportunityId: line.sorId,
    serialNumbers: line.serialNumbers,
    boxQuantity: line.boxQuantity,
    overClaimRemark: line.overClaimRemark,
  }));

  const save = async ({ submit }) => {
    setBusy(true);
    try {
      const payload = { header, productIds, referenceIds, lines: linesPayload };
      const saved = existing
        ? await transmittalService.updateDraft(existing.id, payload)
        : await transmittalService.create(payload);
      // A new slip's Packing List files go up now that it has an id. If one fails the slip stays a saved
      // draft (a second save here would raise another slip) and the person adds the file again on it.
      if (!existing && pendingFiles.length > 0) {
        const { failed } = await transmittalService.attachPackingFiles(saved.id, pendingFiles);
        if (failed.length > 0) {
          const names = failed.map((f) => f.file.name).join(", ");
          toast.error(
            `${saved.number} is saved as a draft, but ${names} did not upload. Open the draft and add ${failed.length === 1 ? "it" : "them"} again.`,
          );
          queryClient.invalidateQueries({ queryKey: transmittalKeys.all });
          onSaved?.(saved.id, { backToIpas: null });
          return;
        }
      }
      // The database says what each line has left. A line over it needs a remark before Submit.
      const overClaims = (saved.warnings ?? []).filter((w) => w.kind === "over_claim");
      if (overClaims.length > 0) {
        setLines((prev) =>
          prev.map((line, index) => {
            const found = overClaims.find((w) => w.position === index + 1);
            return found ? { ...line, left: Number(found.left) } : line;
          }),
        );
      }
      const unexplained = overClaims.filter((w) => !w.has_remark);
      if (submit && unexplained.length > 0) {
        toast.error(`${saved.number} is saved as a draft. Add a remark on each line that is more than what is left, then Submit.`);
        queryClient.invalidateQueries({ queryKey: transmittalKeys.all });
        // Saved, so leave the form on the draft: a second save here would raise another slip.
        onSaved?.(saved.id, { backToIpas: null });
        return;
      }
      if (submit) {
        try {
          await transmittalService.submit(saved.id);
        } catch (error) {
          if (existing) throw error;
          // The new slip is saved; a second Submit here would raise another one. Leave for the draft.
          toast.error(`${saved.number} is saved as a draft, but it could not be submitted: ${ipasErrorMessage(error, "please try again.")} Open the draft and Submit it again.`);
          queryClient.invalidateQueries({ queryKey: transmittalKeys.all });
          onSaved?.(saved.id, { backToIpas: null });
          return;
        }
      }

      (saved.warnings ?? []).forEach((w) => {
        if (w.kind === "over_claim") {
          toast(`${w.po_number}: ${w.more} more than this P0 line has left. The slip is still raised.`, { icon: "⚠️" });
        } else {
          toast(`${w.po_number} is on a different Company (${w.entity}). The slip is still raised.`, { icon: "⚠️" });
        }
      });
      // Opened from an IPAS: the line that carries it gives the id to go back to.
      const wanted = fromIpas.trim().toLowerCase();
      let backToIpas = null;
      if (submit && wanted) {
        const source = lines.find((l) => l.ipasId && String(l.ipasNumber ?? "").toLowerCase() === wanted);
        if (source) backToIpas = { id: source.ipasId, number: source.ipasNumber };
        else {
          // No slip line carries that IPAS: look it up by its number. A failed look-up only loses the link.
          try {
            backToIpas = await ipasService.findByNumber(fromIpas);
          } catch {
            backToIpas = null;
          }
        }
      }
      const message = submit
        ? `${saved.number} submitted.`
        : submitted
          ? `${saved.number} updated.`
          : `${saved.number} saved as a draft.`;
      if (backToIpas) {
        toast.success(
          (t) => (
            <span className="flex items-center gap-3">
              {message}
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto p-0 font-semibold"
                onClick={() => {
                  toast.dismiss(t.id);
                  navigate(`/purchasing/ipas/${backToIpas.id}`);
                }}
              >
                Back to {backToIpas.number}
              </Button>
            </span>
          ),
          { duration: 8000 },
        );
      } else {
        toast.success(message);
      }
      queryClient.invalidateQueries({ queryKey: transmittalKeys.all });
      onSaved?.(saved.id, { backToIpas });
    } catch (error) {
      const message = ipasErrorMessage(error, "The Transmittal could not be saved.");
      // A line whose P0 line is no longer on the stored Odoo copy: say which, and what to do.
      const stale = message.match(/^Line (\d+) isn't on (\S+) Odoo copy/i);
      toast.error(
        stale
          ? `Line ${stale[1]} is no longer on ${stale[2]} in Odoo. Remove it from the slip, or open the IPAS to refresh it from Odoo, then fill the lines again.`
          : message,
      );
    } finally {
      setBusy(false);
    }
  };

  // Why Submit is off, in plain words (null when it is on).
  const gaps = slipGaps({ header, lines });
  const submitBlocker =
    gaps.length > 0 ? (gaps[0].sentence ?? `${gaps[0].text} to ${submitted ? "save" : "submit"}.`) : null;
  const canSubmit = submitBlocker === null;

  const saveButtons = submitted ? (
    <Button type="button" onClick={() => save({ submit: false })} disabled={busy || !canSubmit} className="gap-1.5">
      <Save size={14} />
      Save changes
    </Button>
  ) : (
    <>
      <Button type="button" variant="outline" onClick={() => save({ submit: false })} disabled={busy} className="gap-1.5">
        <Save size={14} />
        Save draft
      </Button>
      <Button type="button" onClick={() => save({ submit: true })} disabled={busy || !canSubmit} className="gap-1.5">
        <Send size={14} />
        Submit
      </Button>
    </>
  );
  const blockerNote = submitBlocker && (
    <p className="-mt-3 text-right text-[12px] text-muted-foreground" data-testid="transmittal-submit-reason">
      {submitBlocker}
    </p>
  );

  return (
    <div className="grid gap-8 pb-1 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <aside className="min-w-0">
        <SectionTitle title="Live P0 lines" note="Click a line to put it on the slip. Click it again to take it off." />
        <FillFromIpas onFill={(picks) => addPicks(picks.map((pick) => withOwnClaims(pick, ownClaims)))} initialNumber={fromIpas} />
        <PoLineBrowser lines={lines} onToggle={togglePick} onAddAll={addPicks} onAddTyped={addTyped} ownClaims={ownClaims} />
      </aside>

      <section className="min-w-0 space-y-6">
        <div>
          <SectionTitle title="The slip" note="Click a pill to set it. Company follows the first P0 line." />
          <SlipProperties
            header={header}
            setField={setField}
            patchHeader={patchHeader}
            productIds={productIds}
            referenceIds={referenceIds}
            setProductIds={setProductIds}
            setReferenceIds={setReferenceIds}
            companyNames={companyNames}
            productOptions={productOptions}
            referenceOptions={referenceOptions}
            locationChoices={locationChoices}
            gaps={gaps}
            checkingLocked={submitted}
          />
        </div>

        <div>
          <SectionTitle
            title={lines.length ? `On the slip · ${lines.length}` : "On the slip"}
            aside={
              <Button type="button" size="sm" variant="outline" onClick={() => addTyped()} className="gap-1.5">
                <Plus size={14} /> Typed line
              </Button>
            }
          />
          {lines.length === 0 ? (
            <p className="text-[13px] text-muted-foreground">
              Nothing on the slip yet. Pick lines on the left, or add a typed line for anything not on a PO.
            </p>
          ) : (
            <ul className="space-y-2">
              {lines.map((line, index) => (
                <LineLiner
                  key={line.key}
                  line={line}
                  lines={lines}
                  index={index}
                  onChange={(patch) => updateLine(line.key, patch)}
                  onRemove={() => removeLine(line.key)}
                />
              ))}
            </ul>
          )}
        </div>

        <div>
          <SectionTitle
            title={existing ? `Packing List · ${(existing.packingFiles?.length ?? 0)}` : pendingFiles.length ? `Packing List · ${pendingFiles.length}` : "Packing List"}
            note="The supplier's list, as PDF, JPG or PNG. Optional."
          />
          {existing ? (
            <PackingListSection transmittal={existing} canChange={![TRANSMITTAL_STATE.CLOSED, TRANSMITTAL_STATE.CANCELLED].includes(existing.state)} onChanged={() => queryClient.invalidateQueries({ queryKey: transmittalKeys.all })} />
          ) : (
            <PackingListFiles
              files={pendingFiles.map((file, index) => ({ key: `${index}-${file.name}`, fileName: file.name, index, note: "uploads when you save" }))}
              canChange
              busy={busy}
              note={
                <IpasPackingSuggestions
                  ipas={[...new Map(lines.filter((l) => l.ipasId).map((l) => [l.ipasId, { id: l.ipasId, number: l.ipasNumber }])).values()]}
                  used={pendingFiles.map((f) => f.sourceIpasFileId).filter(Boolean)}
                  onUse={async (file) => setPendingFiles((prev) => [...prev, file])}
                />
              }
              onAdd={(picked) => setPendingFiles((prev) => [...prev, ...picked])}
              onRemove={(file) => setPendingFiles((prev) => prev.filter((_, i) => i !== file.index))}
            />
          )}
        </div>

        <ReadinessStrip gaps={gaps} header={header} />
      </section>

      {actionsSlot === undefined ? (
        <div className="space-y-3 border-t border-border pt-4 lg:col-span-2">
          <div className="flex flex-wrap justify-end gap-2">
            {onCancel && (
              <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
                Cancel
              </Button>
            )}
            {saveButtons}
          </div>
          {blockerNote}
        </div>
      ) : (
        actionsSlot &&
        createPortal(
          <>
            {submitBlocker && (
              <span className="max-w-72 text-right text-label font-medium text-muted-foreground max-md:order-first max-md:max-w-none max-md:basis-full" data-testid="transmittal-submit-reason">
                {submitBlocker}
              </span>
            )}
            {saveButtons}
          </>,
          actionsSlot,
        )
      )}
    </div>
  );
}
