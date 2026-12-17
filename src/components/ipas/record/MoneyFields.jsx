// The IPAS edit form's money, typed in place (#581): freight and payments in
// section 1, charges, documents and bank details in section 3, and the status
// and spread of section 4. They replace the payment, charge, document and bank
// dialogs; the same service calls store them when the form saves.
//
// Rows (payments, charges, documents) are drafts held by the form. A new row
// has no `id`: "Add" puts one in, scrolls it into view and eases it in; removing
// it just drops it. Removing a saved row goes through `onRemoveSaved`, which
// asks first, as before.

import { useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { ListPlus, Paperclip, Plus, Trash2, TriangleAlert, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ExternalLink } from "@/components/ui/external-link";
import { FieldBox } from "@/components/ui/FieldBox";
import { FileInput } from "@/components/ui/FileInput";
import Spinner from "@/components/ui/Spinner";
import StatusBadge from "@/components/StatusBadge";
import { IpasCostingSection } from "@/components/ipas/IpasMoneySections";
import { uploadDocumentFile } from "@/components/ipas/uploadDocumentFile";
import { DocumentFiles } from "@/components/ipas/DocumentFiles";
import { useReferenceRate } from "@/hooks/useReferenceRate";
import { storageService } from "@/services/storageService";
import { cn } from "@/lib/utils";
import { getCurrentLocalDate } from "@/utils/formatDate.js";
import {
  IPAS_COMPUTATION_STATUSES,
  IPAS_DOCUMENT_APPLIES_TO_LABELS,
  IPAS_OPTION_LIST,
  IPAS_PAYMENT_KINDS_OFFERED,
  IPAS_PAYMENT_KIND_LABELS,
  IPAS_TICK_SIDE_LABELS,
  IPAS_TICK_SIDE,
  IPAS_WITHHOLDINGS,
  IPAS_WITHHOLDING_LABELS,
  ipasSectionLabel,
} from "@/constants/ipas";
import { ALLOWED_EXTENSIONS_STRING, isAllowedAttachment, isOverLimit, sizeLimitMessage } from "@/utils/attachments";
import { formatAmount } from "@/utils/ipas";
import { ipasFigures, odooPoTotal } from "@/utils/ipasFigures";
import { afterPercentEdit, formatPercent, parsePercentInput, paymentWarnings, percentApplies, percentBase, refillAmountsFromPercent } from "@/utils/ipasPaymentPercent";
import { fileRulesOf, kindsToAdd, requiredKindsByPart } from "@/utils/ipasDocuments";
import { IPAS_DATE_MIN, ipasDateIssue, ipasDateMax } from "@/utils/ipasDateLimits";
import { formatDay, isIsoDate, isOthersMethod, optionsForPicker, parseAmountInput, pesosReplaceRate } from "@/utils/ipasPayments";
import { isPhpCurrency, pesosFromRate } from "@/utils/landedCost";
import { formatRateNumber, rateTypo } from "@/utils/referenceRate";
import { askLine, askPurposeLocks, chargeAsks, firstOpenPurpose, paidKindForAsk, payableAsks } from "@/utils/ipasPaymentAsk";
import { Field, GroupTitle, PickField, ReadValue, RequiredMark, Tick } from "./FormFields";
import { AskDraftFields, AskLiners, ChargeAskFields, PaidOrAskChoice } from "./AskRows";
import { scrollToSection } from "./useSectionsOpen";
import { GRID, reducedMotion, scrollIntoViewGently } from "./formHelpers";
import { BY_HAND, PAYMENT_MODE, chargeIsForeign, newChargeDraft, newDocumentDraft, newPaymentDraft } from "./editFormModel";

export const SHOW_HAS_TICKS = false;

/** The currencies a charge is usually in; a saved charge in another one still shows its own. */
const CHARGE_CURRENCIES = ["PHP", "USD", "EUR", "JPY", "CNY", "HKD", "SGD", "GBP", "AUD", "KRW", "TWD", "THB"];

const KIND_OPTIONS = IPAS_PAYMENT_KINDS_OFFERED.map((value) => ({ value, label: IPAS_PAYMENT_KIND_LABELS[value] }));

const asOption = (option) => ({ value: option.id, label: option.active ? option.label : `${option.label} (deactivated)` });

/** A row's card. A row just added scrolls into view, takes the cursor at `focusId` and eases in. */
function DraftRow({ label, fresh, focusId, header, testId, children }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!fresh) return;
    scrollIntoViewGently(ref.current);
    document.getElementById(focusId)?.focus({ preventScroll: true });
    // Only when the row first appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div
      ref={ref}
      role="group"
      aria-label={label}
      data-testid={testId}
      className={cn(
        "scroll-mt-40 space-y-3 rounded-xl border border-border bg-muted/20 p-4",
        fresh && !reducedMotion() && "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-top-2 motion-safe:duration-300",
      )}
    >
      {header}
      {children}
    </div>
  );
}

function RowHeader({ title, badge, removeLabel, onRemove, canRemove }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm font-semibold text-foreground">{title}</span>
      {badge}
      {canRemove && (
        <Button type="button" variant="ghost" size="icon" className="ml-auto text-muted-foreground hover:text-red-11" aria-label={removeLabel} onClick={onRemove}>
          <Trash2 />
        </Button>
      )}
    </div>
  );
}

function EmptyNote({ children }) {
  return <p className="text-[13px] text-muted-foreground">{children}</p>;
}

/** An amber heads-up under a figure: never blocks the save. */
function AmberNote({ testId, children }) {
  return (
    <p className="flex items-start gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400" role="status" data-testid={testId}>
      <TriangleAlert size={14} className="mt-px shrink-0" aria-hidden="true" />
      {children}
    </p>
  );
}

function Titled({ title, action, children }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <GroupTitle>{title}</GroupTitle>
        {action}
      </div>
      {children}
    </div>
  );
}

function AddButton({ onClick, children, icon: Icon = Plus }) {
  return (
    <Button type="button" size="sm" variant="outline" className="gap-1.5" onClick={onClick}>
      <Icon size={14} />
      {children}
    </Button>
  );
}

// ── Section 1: freight and payments ─────────────────────────────────────────

/** A file attached to a freight or charge row: shows the link, or an Attach button (#709). */
function AttachFile({ label, url, disabled, onChange, missingIn }) {
  const [uploading, setUploading] = useState(false);
  const attach = async ([file]) => {
    setUploading(true);
    try {
      const link = await uploadDocumentFile(file);
      if (link) onChange(link);
    } finally {
      setUploading(false);
    }
  };
  return (
    // data-missing-file: where the edit bar's Next empty scrolls to (#924).
    <div className="min-w-0" data-missing-file={!url && !disabled ? missingIn : undefined}>
      <FieldBox label={label} />
      <div className="mt-1.5 flex flex-wrap items-center gap-2">
        {url ? (
          <>
            <ExternalLink href={url} className="inline-flex items-center gap-1.5 text-[13px] font-medium text-foreground underline underline-offset-2">
              <Paperclip size={13} aria-hidden="true" />
              View file
            </ExternalLink>
            {!disabled && (
              <Button type="button" variant="ghost" size="xs" className="gap-1 text-muted-foreground" onClick={() => onChange("")}>
                <X size={12} />
                Remove
              </Button>
            )}
          </>
        ) : disabled ? (
          <span className="text-sm text-muted-foreground">—</span>
        ) : (
          <FileInput accept={ALLOWED_EXTENSIONS_STRING} disabled={uploading} onFiles={attach} size="sm" className="gap-1.5">
            {uploading ? <Spinner size="sm" /> : <Paperclip size={13} aria-hidden="true" />}
            {uploading ? "Uploading…" : "Attach file"}
          </FileInput>
        )}
      </div>
    </div>
  );
}

/**
 * Freight (#709): the one freight service, its own amount and currency, the mark that the supplier
 * billed it (so it is not counted twice) and its file.
 */
export function FreightField({ ipas, form, set, disabled }) {
  const options = optionsForPicker(ipas.options ?? [], IPAS_OPTION_LIST.FREIGHT_SERVICE, ipas.freight_service_id).map(asOption);
  const amount = parseAmountInput(form.freightAmount);
  return (
    <>
      <PickField id="f-freight" label="Freight service" emptyLabel="None" options={options} value={form.freight} disabled={disabled} onChange={(v) => set("freight", v)} />
      <Field
        id="f-freightAmount"
        label="Freight amount"
        kind="amount"
        value={form.freightAmount}
        disabled={disabled}
        error={form.freightAmount !== "" && !amount.ok ? "Not a number" : undefined}
        onChange={(v) => set("freightAmount", v)}
      />
      <Field id="f-freightCurrency" label="Freight currency" placeholder={ipas.currency || "PHP"} value={form.freightCurrency} disabled={disabled} onChange={(v) => set("freightCurrency", v.toUpperCase())} />
      <FieldBox inline className="gap-1.5 self-end pb-2 text-sm text-foreground">
        <Checkbox
          tone="neutral"
          checked={form.freightBilled}
          disabled={disabled}
          aria-label="Freight billed by the supplier"
          onCheckedChange={(checked) => set("freightBilled", checked === true)}
        />
        Billed by the supplier
      </FieldBox>
      <AttachFile label="Freight file" url={form.freightUrl} disabled={disabled} onChange={(v) => set("freightUrl", v)} />
    </>
  );
}

/** Withholding (2307) on a Local IPAS: what the GM leaves out of the payment for the BIR. Changes no amount. */
export function WithholdingField({ form, set, disabled }) {
  const options = IPAS_WITHHOLDINGS.map((value) => ({ value, label: IPAS_WITHHOLDING_LABELS[value] }));
  return <PickField id="f-withholding" label="Withholding (2307)" emptyLabel="Not set" options={options} value={form.withholding} disabled={disabled} onChange={(v) => set("withholding", v)} />;
}

/** The one-line help under "Pesos taken from the bank" (#1278). */
const sentHint = (currency) => `Copy the ${currency} that reached the supplier from the bank's debit memo.`;
const PESOS_HINT = "Copy it from the bank's debit memo. Optional: add it when the bank statement arrives.";

/**
 * A typo check only: the rate worked out from the pesos and the amount is about ten times too big or too small.
 * It never blocks saving and never says what our own rate is.
 */
function RateTypoNote({ currency, paidOn, workedRate }) {
  const { data: referenceRate } = useReferenceRate(currency, paidOn, { enabled: workedRate !== null && isIsoDate(paidOn) });
  if (workedRate === null || !rateTypo(workedRate, referenceRate)) return null;
  return (
    <p className="text-xs text-amber-700 dark:text-amber-400 sm:col-span-2 lg:col-span-3" role="status" data-testid="payment-rate-typo">
      That's {formatRateNumber(workedRate)} pesos per {currency === "USD" ? "dollar" : currency}. Check the pesos and the {currency} for a missing or extra zero.
    </p>
  );
}

function ProofField({ row, disabled, required, onPatch }) {
  const [uploading, setUploading] = useState(false);
  const urls = row.proofUrls ?? [];
  // Any number of files (#1211): the TT copy and the bank slip stay together on one payment.
  const attach = async (picked) => {
    setUploading(true);
    try {
      const added = [];
      for (const file of picked) {
        if (!isAllowedAttachment(file)) {
          toast.error(`${file.name} is not a supported file type.`);
          continue;
        }
        if (isOverLimit(file)) {
          toast.error(`${file.name}: ${sizeLimitMessage(file)}.`);
          continue;
        }
        try {
          const uploaded = await storageService.uploadFileToCloudinary(file);
          if (uploaded?.url && !urls.includes(uploaded.url) && !added.includes(uploaded.url)) added.push(uploaded.url);
        } catch (error) {
          toast.error(error?.message || "The proof of payment couldn't be uploaded.");
        }
      }
      if (added.length > 0) onPatch({ proofUrls: [...urls, ...added] });
    } finally {
      setUploading(false);
    }
  };
  return (
    <div className="min-w-0" data-missing-file={urls.length === 0 && !disabled ? "payments" : undefined}>
      <FieldBox label={<>Proof of payment{required && <RequiredMark />}</>} />
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5" data-testid="payment-proof-files">
        {urls.map((url, i) => (
          <span key={url} className="inline-flex items-center gap-1" data-testid="payment-proof-file">
            <ExternalLink href={url} className="inline-flex items-center gap-1.5 text-[13px] font-medium text-foreground underline underline-offset-2">
              <Paperclip size={13} aria-hidden="true" />
              {urls.length > 1 ? `Proof of payment ${i + 1}` : "Proof of payment"}
            </ExternalLink>
            {!disabled && (
              <Button type="button" variant="ghost" size="xs" className="gap-1 text-muted-foreground" onClick={() => onPatch({ proofUrls: urls.filter((u) => u !== url) })}>
                <X size={12} />
                Remove
              </Button>
            )}
          </span>
        ))}
        {urls.length === 0 && disabled && <span className="text-sm text-muted-foreground">—</span>}
        {!disabled && (
          <FileInput accept={ALLOWED_EXTENSIONS_STRING} multiple disabled={uploading} onFiles={attach} size="sm" className="gap-1.5">
            {uploading ? <Spinner size="sm" /> : <Paperclip size={13} aria-hidden="true" />}
            {uploading ? "Uploading…" : urls.length > 0 ? "Add another" : "Attach proof"}
          </FileInput>
        )}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">Finance needs at least one proof file on every payment before it signs off. With P.O.P shows on the IPAS while any payment has one.</p>
    </div>
  );
}

/**
 * "Does this pay the open item?" on a payment not saved yet: a tick for one open ask, a pick of them plus None for
 * several. A payment saved as paying none closes none. Asks another new payment row already picked are not offered twice.
 */
function PaysAskField({ ipas, id, row, rows, disabled, onPatch, source = payableAsks, extra = null }) {
  const taken = new Set(rows.filter((other) => other.key !== row.key && other.askId && other.mode !== PAYMENT_MODE.ASK).map((other) => other.askId));
  const asks = source(ipas).filter((ask) => !taken.has(ask.id));
  if (asks.length === 0) return null;
  const label = "Does this pay the open item?";
  if (asks.length === 1) {
    const [ask] = asks;
    return (
      <div className="min-w-0 sm:col-span-2" data-testid="payment-pays-ask">
        <Tick label={label} checked={row.askId === ask.id} disabled={disabled} onChange={(on) => onPatch({ askId: on ? ask.id : "" })} />
        <p className="mt-1 pl-1 text-xs text-muted-foreground">{askLine(ask, ipas.currency)}. {extra ?? "Even a smaller payment closes it; ask again for the rest."}</p>
      </div>
    );
  }
  const options = asks.map((ask) => ({ value: ask.id, label: askLine(ask, ipas.currency) }));
  return (
    <div className="min-w-0 sm:col-span-2" data-testid="payment-pays-ask">
      <PickField id={id} label={label} emptyLabel="None" options={options} value={row.askId} disabled={disabled} onChange={(v) => onPatch({ askId: v })} />
    </div>
  );
}

/** What a payment can be asked for from here; Freight asks belong to Charges (#1227). */
const ASK_PURPOSES_ON_PAYMENTS = ["down_payment", "balance", "full_payment"];

function PaymentRow({ ipas, form, row, index, saved, fresh, disabled, base, onPatch, onRemove }) {
  const { isPhp } = form;
  const currency = ipas.currency || "Odoo PO currency";
  const methods = optionsForPicker(ipas.options ?? [], IPAS_OPTION_LIST.PAYMENT_METHOD, saved?.method_id ?? null).map(asOption);
  const id = (name) => `pay-${row.key}-${name}`;
  const amount = parseAmountInput(row.amount);
  const rate = parseAmountInput(row.forexRate);
  const fee = parseAmountInput(row.chargeFeePhp);
  const stamp = parseAmountInput(row.docStampPhp);
  const misc = parseAmountInput(row.miscFeePhp);
  const pesos = parseAmountInput(row.phpDebited);
  // The rate is worked out, never typed: typed pesos / amount, else the stored rate of an old payment (#1278).
  const kept = pesosReplaceRate(row.phpDebited, row.forexRate);
  const workedRate = isPhp || !amount.ok || !(amount.value > 0)
    ? null
    : kept.pesos !== null
      ? kept.pesos / amount.value
      : kept.rate > 0
        ? kept.rate
        : null;
  // An old payment with a stored rate and blank pesos shows its pesos as amount x rate; display only.
  const shownPesos = !isPhp && pesos.value === null && amount.ok && rate.ok && amount.value > 0 && rate.value > 0 ? pesosFromRate(amount.value, rate.value) : null;
  const kindLabel = IPAS_PAYMENT_KIND_LABELS[saved?.kind] ?? "payment";
  const showPercent = percentApplies(row.kind);
  const percent = parsePercentInput(row.percentOfOrder);
  // A new row is Paid already or For payment (#1225); a stored payment is paid. Nothing shows until the pick is made.
  const asking = !saved && row.mode === PAYMENT_MODE.ASK;
  const paid = Boolean(saved) || row.mode === PAYMENT_MODE.PAID;
  // A new payment that pays a request in pesos: the pesos go in "Pesos taken from the bank", the PO-currency amount is typed from the debit memo (#1279).
  const fromPesosAsk = !saved && !isPhp && Boolean(row.askId) && payableAsks(ipas).some((a) => a.id === row.askId && a.currency === "PHP");
  return (
    <DraftRow
      label={asking ? "For payment" : `Payment ${index + 1}`}
      testId={saved ? "ipas-payment-row" : undefined}
      fresh={fresh}
      focusId={id(row.mode ? "amount" : "mode")}
      header={
        <RowHeader
          title={saved ? `Payment ${index + 1}` : `${asking ? "For payment" : `Payment ${index + 1}`} (not saved yet)`}
          badge={saved?.paid_before_approval ? <StatusBadge theme="amber" label="Paid before approval" /> : null}
          canRemove={!disabled}
          removeLabel={saved ? `Remove ${kindLabel} of ${formatDay(saved.paid_on)}` : `Remove payment ${index + 1}`}
          onRemove={onRemove}
        />
      }
    >
      {!saved && <PaidOrAskChoice id={id("mode")} value={row.mode} disabled={disabled} onChange={(mode) => onPatch({ mode })} />}
      {asking && (
        <AskDraftFields
          id={id}
          row={row}
          purposes={ASK_PURPOSES_ON_PAYMENTS}
          locks={askPurposeLocks(ipas)}
          currencyLabel={isPhp ? "Amount (PHP)" : `Amount (${currency})`}
          prefix={isPhp ? "PHP" : currency}
          base={base}
          poCurrency={ipas.currency}
          switchable={!isPhp}
          disabled={disabled}
          onPatch={onPatch}
        />
      )}
      {paid && <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <PickField id={id("kind")} label="Kind" options={KIND_OPTIONS.some((o) => o.value === row.kind) || !row.kind ? KIND_OPTIONS : [...KIND_OPTIONS, { value: row.kind, label: IPAS_PAYMENT_KIND_LABELS[row.kind] ?? row.kind }]} value={row.kind} disabled={disabled} onChange={(v) => onPatch(afterPercentEdit(row, { field: "kind", value: v }))} />
        <Field id={id("paidOn")} label="Date" kind="date" required min={IPAS_DATE_MIN} max={ipasDateMax()} error={ipasDateIssue(row.paidOn, "The payment date") ?? undefined} value={row.paidOn} disabled={disabled} onChange={(v) => onPatch({ paidOn: v })} />
        {showPercent && (
          <div className="min-w-0">
            <Field
              id={id("percentOfOrder")}
              label="% of order"
              placeholder="e.g. 30"
              value={row.percentOfOrder}
              disabled={disabled}
              error={row.percentOfOrder !== "" && !percent.ok ? "Not a percent" : undefined}
              onChange={(v) => onPatch(afterPercentEdit(row, { field: "percent", value: v, base }))}
            />
            <p className="mt-1 pl-1 text-xs text-muted-foreground" data-testid="payment-percent-base">
              {base
                ? `Worked out from the ${base.label} (${formatAmount(base.amount, ipas.currency)}). Type a different amount and the % is cleared.`
                : "No P.I/QT Amount or PO total yet, so the % can't fill the amount."}
            </p>
          </div>
        )}
        <div className="min-w-0">
          <Field
            id={id("amount")}
            label={!isPhp ? `${currency} sent` : "Amount (PHP)"}
            kind="amount"
            prefix={isPhp ? "PHP" : currency}
            required
            value={row.amount}
            disabled={disabled}
            error={row.amount !== "" && !amount.ok ? "Not a number" : undefined}
            onChange={(v) => onPatch(afterPercentEdit(row, { field: "amount", value: v, base }))}
          />
          {fromPesosAsk && (
            <p className="mt-1 pl-1 text-xs text-muted-foreground" data-testid="payment-sent-hint">
              {sentHint(currency)}
            </p>
          )}
        </div>
        {!isPhp && (
          <div className="min-w-0">
            <Field
              id={id("phpDebited")}
              label="Pesos taken from the bank"
              kind="amount"
              prefix="PHP"
              placeholder={shownPesos === null ? undefined : formatAmount(shownPesos, "PHP").replace(/^PHP\s*/, "")}
              value={row.phpDebited}
              disabled={disabled}
              error={row.phpDebited !== "" && !pesos.ok ? "Not a number" : undefined}
              onChange={(v) => onPatch({ phpDebited: v })}
            />
            <p className="mt-1 pl-1 text-xs text-muted-foreground" data-testid="payment-pesos-hint">
              {PESOS_HINT}
            </p>
          </div>
        )}
        {!isPhp && <ReadValue label={`Rate (pesos per ${ipas.currency || "unit"})`}>{workedRate === null ? null : `PHP ${formatRateNumber(workedRate)}`}</ReadValue>}
        {!isPhp && <RateTypoNote currency={ipas.currency} paidOn={row.paidOn} workedRate={workedRate} />}
        <Field
          id={id("chargeFeePhp")}
          label="Bank charge (PHP)"
          kind="amount"
          prefix="PHP"
          value={row.chargeFeePhp}
          disabled={disabled}
          error={row.chargeFeePhp !== "" && !fee.ok ? "Not a number" : undefined}
          onChange={(v) => onPatch({ chargeFeePhp: v })}
        />
        <Field
          id={id("docStampPhp")}
          label="Doc stamp (PHP)"
          kind="amount"
          prefix="PHP"
          value={row.docStampPhp}
          disabled={disabled}
          error={row.docStampPhp !== "" && !stamp.ok ? "Not a number" : undefined}
          onChange={(v) => onPatch({ docStampPhp: v })}
        />
        <Field
          id={id("miscFeePhp")}
          label="Misc fee (PHP)"
          kind="amount"
          prefix="PHP"
          value={row.miscFeePhp}
          disabled={disabled}
          error={row.miscFeePhp !== "" && !misc.ok ? "Not a number" : undefined}
          onChange={(v) => onPatch({ miscFeePhp: v })}
        />
        <PickField id={id("methodId")} label="Method" required placeholder="Pick a method" options={methods} value={row.methodId} disabled={disabled} onChange={(v) => onPatch({ methodId: v, methodIsOthers: isOthersMethod((ipas.options ?? []).find((o) => o.id === v)?.label) })} />
        {row.methodIsOthers && (
          <Field id={id("methodOther")} label="What was the method?" required placeholder="Type the payment method" value={row.methodOther} disabled={disabled} onChange={(v) => onPatch({ methodOther: v })} />
        )}
        <Field id={id("checkNo")} label="Check No." placeholder="When paid by check" value={row.checkNo} disabled={disabled} onChange={(v) => onPatch({ checkNo: v })} />
        {!saved && <PaysAskField ipas={ipas} id={id("askId")} row={row} rows={form.payments} disabled={disabled} onPatch={onPatch} />}
      </div>}
      {paid && <ProofField row={row} disabled={disabled} required={fileRulesOf(ipas).proofOnEveryPayment} onPatch={onPatch} />}
    </DraftRow>
  );
}

/**
 * "Record as paid" on a grey row of the read-only table opens the edit form on this section and leaves a request
 * (`{ section, ask }`). Once the form is up, the section takes it once: it fills a new row linked to that ask, the
 * same as its own "Record as paid" would, and tells the page it is handled.
 */
function useTakeRecordRequest(section, request, onHandled, record) {
  const taken = useRef(null);
  useEffect(() => {
    if (!request || request.section !== section || taken.current === request) return;
    taken.current = request;
    record(request.ask);
    onHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per request
  }, [request]);
}

/** Section 1's payments: DP and FP read off the saved rows, then one inline form per payment. */
export function PaymentsFields({ ipas, form, rows, fresh, canRecord, onRemoveSaved, onEditAsk, onWithdrawAsk, recordingAsk, onRecordingHandled }) {
  const sum = ipas.paymentSummary;
  const currency = ipas.currency;
  const savedById = new Map((ipas.payments ?? []).map((payment) => [payment.id, payment]));
  // The % is taken from the P.I/QT Amount as typed on the form, else the PO total (#958).
  const poTotal = odooPoTotal(ipas.odoo_copy)?.total ?? null;
  const base = percentBase({ piQtAmount: parseAmountInput(form.piQtAmount).value, poTotal });
  // A row picked as For payment is not paid: it counts toward nothing here.
  const warnings = paymentWarnings(form.payments.filter((row) => row.mode !== PAYMENT_MODE.ASK), base?.amount ?? null);
  const asks = payableAsks(ipas);
  // "Record as paid" opens a new payment row filled from the ask and linked to it (#1225); any box can still change.
  const recordAsk = (ask) => {
    const kind = paidKindForAsk(ask, ipasFigures(ipas).remainingBalance);
    // A request in pesos is not in the PO's currency: its amount is not copied into the payment's PO-currency box.
    const inPesosAsk = ask.currency === "PHP" && !form.isPhp;
    const percent = percentApplies(kind) && ask.percent_of_order ? formatPercent(ask.percent_of_order) : "";
    rows.add("payments", { ...newPaymentDraft(ask.id, PAYMENT_MODE.PAID), kind, amount: inPesosAsk ? "" : String(Number(ask.amount)), phpDebited: inPesosAsk ? String(Number(ask.amount)) : "", percentOfOrder: percent });
  };
  useTakeRecordRequest("payments", recordingAsk, onRecordingHandled, recordAsk);
  // When the base changes while editing, a payment with a % follows it (#958): the label, amount and
  // printed % must agree. Not on first paint: opening a saved IPAS never edits it.
  const lastBase = useRef(base?.amount ?? null);
  useEffect(() => {
    const before = lastBase.current;
    lastBase.current = base?.amount ?? null;
    if (!canRecord || before === null || before === lastBase.current) return;
    for (const { key, amount } of refillAmountsFromPercent(form.payments, base)) rows.patch("payments", key, { amount });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the base amount changes
  }, [base?.amount]);
  return (
    <Titled title="Payments" action={
        canRecord && (
          <AddButton
            onClick={() => {
              // "Does this pay the open item?" starts on the oldest open ask no other new row has picked.
              const picked = new Set(form.payments.filter((row) => row.mode !== PAYMENT_MODE.ASK).map((row) => row.askId).filter(Boolean));
              // A new request starts on the first "What for" that is not greyed out.
              const purpose = firstOpenPurpose(ASK_PURPOSES_ON_PAYMENTS, askPurposeLocks(ipas));
              rows.add("payments", { ...newPaymentDraft(payableAsks(ipas).find((ask) => !picked.has(ask.id))?.id ?? ""), ...(purpose ? { askPurpose: purpose } : {}) });
            }}
          >
            Add payment
          </AddButton>
        )
      }>
      <p className="text-xs text-muted-foreground" data-testid="payment-duties-hint">
        Paying duties, taxes or brokerage? Use{" "}
        <Button type="button" variant="link" className="h-auto p-0 align-baseline text-xs font-medium text-foreground" aria-label="Go to 3 · Costs" onClick={() => scrollToSection("costs")}>
          3 · Costs
        </Button>
        , which is in pesos.
      </p>
      <div className={GRID}>
        <ReadValue label="DP">{sum.downPayment > 0 ? formatAmount(sum.downPayment, currency) : null}</ReadValue>
        <ReadValue label="FP">{sum.fullPayment > 0 ? formatAmount(sum.fullPayment, currency) : null}</ReadValue>
        <ReadValue label="Total debited">
          {sum.count > 0 ? `${formatAmount(sum.totalDebitedPhp, "PHP")}${sum.missingPhp > 0 ? " (pesos missing)" : ""}` : null}
        </ReadValue>
      </div>
      {warnings.percentOver && (
        <AmberNote testId="payment-percent-warning">
          The percents add up to {formatPercent(warnings.percentOver.total)}%, more than the whole order. You can still save.
        </AmberNote>
      )}
      {warnings.amountOver && (
        <AmberNote testId="payment-amount-warning">
          The payments add up to {formatAmount(warnings.amountOver.paid, currency)}, which is {formatAmount(warnings.amountOver.over, currency)} more than the order amount of {formatAmount(warnings.amountOver.order, currency)}. You can still save.
        </AmberNote>
      )}
      <AskLiners
        asks={asks}
        currency={ipas.currency}
        canRecord={canRecord}
        recording={form.payments.filter((row) => row.mode === PAYMENT_MODE.PAID).map((row) => row.askId).filter(Boolean)}
        onRecord={recordAsk}
        onEdit={onEditAsk}
        onWithdraw={onWithdrawAsk}
      />
      {form.payments.length === 0 ? (
        <EmptyNote>
          No payments recorded yet.
          {canRecord && " Add payment starts one here."}
          {!form.isPhp && " Until one is, the Draft Landed Cost converts at the Reference Rate."}
        </EmptyNote>
      ) : (
        form.payments.map((row, index) => (
          <PaymentRow
            key={row.key}
            ipas={ipas}
            form={form}
            row={row}
            index={index}
            saved={savedById.get(row.id) ?? null}
            fresh={fresh === row.key}
            disabled={!canRecord}
            base={base}
            onPatch={(patch) => rows.patch("payments", row.key, patch)}
            onRemove={() => (row.id ? onRemoveSaved("payment", savedById.get(row.id)) : rows.drop("payments", row.key))}
          />
        ))
      )}
    </Titled>
  );
}

// ── Section 3: charges, documents, bank details ─────────────────────────────

function ChargeRow({ ipas, form, row, index, saved, fresh, disabled, onPatch, onRemove }) {
  const kinds = optionsForPicker(ipas.options ?? [], IPAS_OPTION_LIST.CHARGE_KIND, saved?.kind_id ?? null).map(asOption);
  const id = (name) => `chg-${row.key}-${name}`;
  const amount = parseAmountInput(row.amountPhp);
  // A charge can be typed in any currency: the amount and the rate Purchasing agreed are typed, the pesos worked out (the one figure Landed Cost adds up).
  const foreign = chargeIsForeign(row);
  const code = (row.currency ?? "").trim().toUpperCase();
  const amountForeign = parseAmountInput(row.amountForeign);
  const rate = parseAmountInput(row.rate);
  // The day's BSP rate fills the rate box once when it is empty; "bspFilled" remembers it so the small note goes once it is edited.
  const [bspFilled, setBspFilled] = useState(null);
  const today = getCurrentLocalDate();
  const { data: bsp } = useReferenceRate(code, today, { enabled: foreign && !disabled });
  const bspRate = bsp?.php_per_unit ? String(Number(bsp.php_per_unit)) : null;
  useEffect(() => {
    if (!foreign || disabled || !bspRate || row.rate !== "" || bspFilled !== null) return;
    setBspFilled(bspRate);
    const pesos = pesosFromRate(parseAmountInput(row.amountForeign).value, Number(bspRate));
    onPatch({ rate: bspRate, amountPhp: pesos === null ? "" : String(pesos) });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the rate arrives or the box is emptied
  }, [bspRate, row.rate, foreign]);
  const patchMoney = (next) => {
    const merged = { ...row, ...next };
    if (!chargeIsForeign(merged)) {
      onPatch({ ...next, ...(chargeIsForeign(row) ? { amountForeign: "", rate: "" } : {}) });
      return;
    }
    const pesos = pesosFromRate(parseAmountInput(merged.amountForeign).value, parseAmountInput(merged.rate).value);
    onPatch({ ...next, amountPhp: pesos === null ? "" : String(pesos) });
  };
  // A new row is Paid already or For payment (#1227); a stored charge is paid. Nothing shows until the pick is made.
  const asking = !saved && row.mode === PAYMENT_MODE.ASK;
  const paid = Boolean(saved) || row.mode === PAYMENT_MODE.PAID;
  return (
    <DraftRow
      label={asking ? "For payment" : `Charge ${index + 1}`}
      testId={saved ? "ipas-charge-row" : undefined}
      fresh={fresh}
      focusId={id(row.mode ? "amountPhp" : "mode")}
      header={
        <RowHeader
          title={saved ? `Charge ${index + 1}` : `${asking ? "For payment" : `Charge ${index + 1}`} (not saved yet)`}
          canRemove={!disabled}
          removeLabel={saved ? `Remove ${saved.kindLabel ?? "charge"} of ${formatDay(saved.charged_on)}` : `Remove charge ${index + 1}`}
          onRemove={onRemove}
        />
      }
    >
      {!saved && <PaidOrAskChoice id={id("mode")} value={row.mode} disabled={disabled} onChange={(mode) => onPatch({ mode })} />}
      {asking && <ChargeAskFields id={id} row={row} kinds={kinds} disabled={disabled} onPatch={onPatch} />}
      {paid && (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
        <PickField id={id("kindId")} label="Kind" required placeholder="Pick a kind" options={kinds} value={row.kindId} disabled={disabled || Boolean(saved)} onChange={(v) => onPatch({ kindId: v })} />
        <Field id={id("chargedOn")} label="Date" kind="date" required={!saved} min={IPAS_DATE_MIN} max={ipasDateMax()} error={ipasDateIssue(row.chargedOn, "The charge date") ?? undefined} value={row.chargedOn} disabled={disabled} onChange={(v) => onPatch({ chargedOn: v })} />
        <PickField
          id={id("currency")}
          label="Currency"
          options={(CHARGE_CURRENCIES.includes(code) || !code ? CHARGE_CURRENCIES : [...CHARGE_CURRENCIES, code]).map((value) => ({ value, label: value }))}
          value={code || "PHP"}
          disabled={disabled}
          onChange={(v) => {
            setBspFilled(null);
            // A new currency starts its own rate: the old one was for another currency.
            patchMoney({ currency: v, ...(v !== code && foreign ? { rate: "" } : {}) });
          }}
        />
        {foreign ? (
          <>
            <Field
              id={id("amountForeign")}
              label={`Amount (${code || "currency"})`}
              kind="amount"
              prefix={code}
              required={!saved}
              value={row.amountForeign}
              disabled={disabled}
              error={row.amountForeign !== "" && !amountForeign.ok ? "Not a number" : undefined}
              onChange={(v) => patchMoney({ amountForeign: v })}
            />
            <div className="min-w-0">
              <Field
                id={id("rate")}
                label={`Rate (PHP per ${code || "unit"})`}
                kind="amount"
                prefix="PHP"
                required={!saved}
                value={row.rate}
                disabled={disabled}
                error={row.rate !== "" && !rate.ok ? "Not a number" : undefined}
                onChange={(v) => patchMoney({ rate: v })}
              />
              {bspFilled !== null && row.rate === bspFilled && (
                <p className="mt-1 pl-1 text-xs text-muted-foreground" data-testid="charge-rate-bsp">
                  BSP rate today
                </p>
              )}
            </div>
            <ReadValue label="Amount (PHP)">{amount.ok && amount.value > 0 ? formatAmount(amount.value, "PHP") : null}</ReadValue>
            {/^[A-Z]{3}$/.test(code) && <RateTypoNote currency={code} paidOn={row.chargedOn} workedRate={rate.ok && rate.value > 0 ? rate.value : null} />}
          </>
        ) : (
          <Field
            id={id("amountPhp")}
            label="Amount (PHP)"
            kind="amount"
            prefix="PHP"
            required={!saved}
            value={row.amountPhp}
            disabled={disabled}
            error={row.amountPhp !== "" && !amount.ok ? "Not a number" : undefined}
            onChange={(v) => onPatch({ amountPhp: v })}
          />
        )}
        <AttachFile label="File" url={row.attachmentUrl} disabled={disabled} missingIn="costs" onChange={(v) => onPatch({ attachmentUrl: v })} />
        {saved && !disabled && (
          <p className="text-xs text-muted-foreground sm:col-span-4" data-testid="charge-kind-fixed">
            To change the kind, remove this charge and add it again.
          </p>
        )}
        {row.askHint && (
          <p className="text-xs text-muted-foreground sm:col-span-4" data-testid="charge-ask-hint">
            Asked for {formatAmount(Number(row.askHint.amount), row.askHint.currency)}. Charges are recorded in pesos, so type the pesos paid.
          </p>
        )}
        {!saved && <PaysAskField ipas={ipas} id={id("askId")} row={row} rows={form.charges} disabled={disabled} onPatch={onPatch} source={chargeAsks} extra="Even a smaller charge closes it; ask again for the rest." />}
      </div>
      )}
    </DraftRow>
  );
}

/** Section 3's importation charges: typed in pesos or any currency, always kept in pesos for Landed Cost. */
export function ChargesFields({ ipas, form, rows, fresh, canRecord, onRemoveSaved, onEditAsk, onWithdrawAsk, recordingAsk, onRecordingHandled }) {
  const savedById = new Map((ipas.charges ?? []).map((charge) => [charge.id, charge]));
  // One note for the lot, not one under every row: saved charges whose amount is still blank.
  const noAmount = form.charges.filter((row) => row.id && row.amountPhp === "").length;
  const asks = chargeAsks(ipas);
  // "Record as paid" opens a new charge row filled from the ask and linked to it (#1227). The kind comes across;
  // the amount only for a PHP ask, since charges are in pesos. A foreign-currency ask keeps its amount as a hint.
  const recordAsk = (ask) => {
    const inPesos = isPhpCurrency(ask.currency ?? "PHP");
    rows.add("charges", {
      ...newChargeDraft(ask.id, PAYMENT_MODE.PAID),
      kindId: ask.charge_kind_id ?? "",
      amountPhp: inPesos ? String(Number(ask.amount)) : "",
      askHint: inPesos ? null : { amount: ask.amount, currency: ask.currency },
    });
  };
  useTakeRecordRequest("costs", recordingAsk, onRecordingHandled, recordAsk);
  return (
    <Titled
      title="Importation charges"
      action={
        canRecord && (
          <AddButton
            onClick={() => {
              // "Does this pay the open item?" starts on the oldest open Charge ask no other new row has picked.
              const picked = new Set(form.charges.filter((row) => row.mode !== PAYMENT_MODE.ASK).map((row) => row.askId).filter(Boolean));
              rows.add("charges", newChargeDraft(asks.find((ask) => !picked.has(ask.id))?.id ?? ""));
            }}
          >
            Add charge
          </AddButton>
        )
      }
    >
      <AskLiners
        asks={asks}
        currency={ipas.currency}
        canRecord={canRecord}
        recording={form.charges.filter((row) => row.mode === PAYMENT_MODE.PAID).map((row) => row.askId).filter(Boolean)}
        onRecord={recordAsk}
        onEdit={onEditAsk}
        onWithdraw={onWithdrawAsk}
      />
      {form.charges.length === 0 ? (
        <EmptyNote>No charges recorded yet. A charge covering several Odoo POs is recorded as this IPAS&apos;s own share.</EmptyNote>
      ) : (
        <>
          {noAmount > 0 && (
            <p role="status" className="pl-1 text-xs text-amber-11">
              {noAmount === 1 ? "1 charge has" : `${noAmount} charges have`} no amount and {noAmount === 1 ? "counts" : "count"} as zero in the Draft Landed Cost. Fill {noAmount === 1 ? "it" : "them"} in or remove {noAmount === 1 ? "it" : "them"} before Landed Cost can be Final.
            </p>
          )}
          {form.charges.map((row, index) => (
            <ChargeRow
              key={row.key}
              ipas={ipas}
              form={form}
              row={row}
              index={index}
              saved={savedById.get(row.id) ?? null}
              fresh={fresh === row.key}
              disabled={!canRecord}
              onPatch={(patch) => rows.patch("charges", row.key, patch)}
              onRemove={() => (row.id ? onRemoveSaved("charge", savedById.get(row.id)) : rows.drop("charges", row.key))}
            />
          ))}
          <p className="pl-1 text-xs text-muted-foreground">
            Total charges saved: <span className="font-mono font-semibold tabular-nums">{formatAmount(ipas.paymentSummary.chargesPhp, "PHP")}</span>
          </p>
        </>
      )}
    </Titled>
  );
}

function AttachmentField({ document, row, disabled, onPatch }) {
  const files = row.files ?? [];
  return (
    <DocumentFiles
      label={document.label}
      files={files}
      canChange={!disabled}
      missing={files.length === 0}
      onAdd={async (picked) => onPatch({ files: [...files, ...picked.map((p) => ({ id: null, url: p.url, fileName: p.fileName }))] })}
      onRemove={(file) => onPatch({ files: files.filter((f) => f !== file) })}
    />
  );
}

function SavedDocumentRow({ document, row, required, canChange, canTickFinance, onPatch, onRemove }) {
  return (
    <div role="group" aria-label={document.label} data-testid="ipas-document-row" className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-border bg-muted/20 px-4 py-3">
      <div className="min-w-[10rem] flex-1">
        <span className="text-sm font-medium text-foreground">
          {document.label}
          {required && (
            <>
              <RequiredMark />
              <span className="sr-only"> (required)</span>
            </>
          )}
        </span>
        <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
          {document.byHand ? (
            <span className="text-xs text-muted-foreground">Added by hand</span>
          ) : (
            <span className="text-xs text-muted-foreground">{IPAS_DOCUMENT_APPLIES_TO_LABELS[document.appliesTo] ?? ""}</span>
          )}
        </span>
      </div>
      <AttachmentField document={document} row={row} disabled={!canChange} onPatch={onPatch} />
      {/* The "has it" ticks are hidden for now: nothing waits on them, and Filing keeps its own ticks. */}
      {SHOW_HAS_TICKS && (
      <>
      <FieldBox inline className="gap-1.5 text-xs text-foreground">
        <Checkbox
          tone="neutral"
          checked={row.purchasingHas}
          disabled={!canChange}
          aria-label={`${IPAS_TICK_SIDE_LABELS[IPAS_TICK_SIDE.PURCHASING]}: ${document.label}`}
          onCheckedChange={(value) => onPatch({ purchasingHas: Boolean(value) })}
        />
        {IPAS_TICK_SIDE_LABELS[IPAS_TICK_SIDE.PURCHASING]}
      </FieldBox>
      <FieldBox inline className="gap-1.5 text-xs text-foreground">
        <Checkbox
          tone="neutral"
          checked={row.financeHas}
          disabled={!canTickFinance}
          aria-label={`${IPAS_TICK_SIDE_LABELS[IPAS_TICK_SIDE.FINANCE]}: ${document.label}`}
          onCheckedChange={(value) => onPatch({ financeHas: Boolean(value) })}
        />
        {IPAS_TICK_SIDE_LABELS[IPAS_TICK_SIDE.FINANCE]}
      </FieldBox>
      </>
      )}
      {/* Only a document added by hand can be removed; a suggested one is ticked or left. */}
      {canChange && document.byHand && (
        <Button type="button" variant="ghost" size="icon-xs" className="text-muted-foreground hover:text-red-11" aria-label={`Remove ${document.label}`} onClick={onRemove}>
          <Trash2 />
        </Button>
      )}
    </div>
  );
}

function NewDocumentRow({ ipas, form, row, index, fresh, onPatch, onRemove }) {
  const kinds = kindsToAdd(ipas.options ?? [], ipas.documents ?? []).filter(
    (kind) => kind.id === row.choice || !form.documents.some((d) => d.id === null && d.key !== row.key && d.choice === kind.id),
  );
  const options = [...kinds.map((kind) => ({ value: kind.id, label: kind.label })), { value: BY_HAND, label: "Something else — I'll type its name" }];
  const id = (name) => `doc-${row.key}-${name}`;
  return (
    <DraftRow
      label={`New document ${index + 1}`}
      fresh={fresh}
      focusId={id("choice")}
      header={<RowHeader title="New document (not saved yet)" canRemove removeLabel={`Remove new document ${index + 1}`} onRemove={onRemove} />}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <PickField id={id("choice")} label="Document" required placeholder="Pick a document" options={options} value={row.choice} onChange={(v) => onPatch({ choice: v })} />
        {row.choice === BY_HAND && (
          <Field id={id("label")} label="Name" required placeholder="e.g. Warranty card" value={row.label} onChange={(v) => onPatch({ label: v })} />
        )}
      </div>
    </DraftRow>
  );
}

/** Section 3's documents: a row each with its attachment and two ticks, and new rows to fill in. */
export function DocumentsFields({ ipas, form, rows, fresh, canChange, canTickFinance, onRemoveSaved, onSuggest }) {
  const savedById = new Map((ipas.documents ?? []).map((document) => [document.id, document]));
  const suggested = ipas.suggestedDocuments ?? [];
  const hasKinds = kindsToAdd(ipas.options ?? [], ipas.documents ?? []).length > 0;
  // The kinds a sign-off waits on for this Source (#711), from the settings (#959) like missingDocumentsByPart.
  const requiredIds = new Set(Object.values(requiredKindsByPart(fileRulesOf(ipas), ipas.source)).flat().map((kind) => kind.id));
  const isRequired = (document) => !document.byHand && requiredIds.has(document.kind_id);
  return (
    <div data-testid="ipas-documents">
      <Titled
        title="Documents"
        action={
          canChange && (
            <div className="flex flex-wrap gap-2">
              {suggested.length > 0 && (
                <AddButton icon={ListPlus} onClick={onSuggest}>
                  Add {suggested.length} suggested
                </AddButton>
              )}
              <AddButton onClick={() => rows.add("documents", newDocumentDraft(hasKinds))}>Add document</AddButton>
            </div>
          )
        }
      >
        {form.documents.length === 0 ? (
          <EmptyNote>No documents on this IPAS yet.{canChange ? " Add the ones this purchase asks for." : ""}</EmptyNote>
        ) : (
          (() => {
            // Tiles, not one long row each: the required ones first, then the rest; a new row being typed stays full width.
            const saved = form.documents.filter((row) => savedById.has(row.id));
            const drafts = form.documents.filter((row) => !savedById.has(row.id));
            const tile = (row) => (
              <SavedDocumentRow
                key={row.key}
                document={savedById.get(row.id)}
                row={row}
                required={isRequired(savedById.get(row.id))}
                canChange={canChange}
                canTickFinance={canTickFinance}
                onPatch={(patch) => rows.patch("documents", row.key, patch)}
                onRemove={() => onRemoveSaved(savedById.get(row.id))}
              />
            );
            const needed = saved.filter((row) => isRequired(savedById.get(row.id)));
            const other = saved.filter((row) => !isRequired(savedById.get(row.id)));
            const group = (title, list) =>
              list.length > 0 && (
                <div className="space-y-2">
                  <p className="pl-1 text-xs font-semibold text-muted-foreground">
                    {title} · {list.filter((row) => (row.files ?? []).length > 0).length} of {list.length} attached
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2 2xl:grid-cols-3">{list.map(tile)}</div>
                </div>
              );
            return (
              <>
                {group("Needed before signing", needed)}
                {group("Other documents", other)}
                {drafts.map((row) => (
                  <NewDocumentRow
                    key={row.key}
                    ipas={ipas}
                    form={form}
                    row={row}
                    index={drafts.indexOf(row)}
                    fresh={fresh === row.key}
                    onPatch={(patch) => rows.patch("documents", row.key, patch)}
                    onRemove={() => rows.drop("documents", row.key)}
                  />
                ))}
              </>
            );
          })()
        )}
      </Titled>
    </div>
  );
}

/** The supplier's bank details. Shown only to people the database lets read them; Purchasing types them. */
export function BankFields({ ipas, form, set, canChange }) {
  if (!ipas.canReadBankDetails) return null;
  const flagged = Boolean(ipas.bankDetails?.flagged);
  return (
    <div data-testid="ipas-bank-details">
      <Titled title="Bank details">
        {flagged && (
          <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-7 bg-red-3/40 p-3 text-sm text-red-11">
            <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            <div>
              <p className="font-semibold">Account # changed</p>
              <p className="mt-0.5 text-xs opacity-90">
                It differs from this supplier&apos;s last IPAS. Confirm it with the supplier before anyone approves or pays. Any approval given on section{" "}
                {ipasSectionLabel(3)} was cleared.
              </p>
            </div>
          </div>
        )}
        {canChange && (
          <p className="text-xs text-muted-foreground">
            A changed Account # is how payment fraud usually gets in. If it differs from this supplier&apos;s last IPAS it is flagged and the section {ipasSectionLabel(3)} approval
            given so far is cleared. Spaces and dashes don&apos;t count as a difference.
          </p>
        )}
        <div className="grid gap-4 sm:grid-cols-3">
          <Field id="f-bankName" label="Bank Name" value={form.bankName} disabled={!canChange} onChange={(v) => set("bankName", v)} />
          <Field id="f-accountName" label="Account Name" value={form.accountName} disabled={!canChange} onChange={(v) => set("accountName", v)} />
          <Field id="f-accountNumber" label="Account #" value={form.accountNumber} disabled={!canChange} onChange={(v) => set("accountNumber", v)} />
        </div>
        {flagged && <StatusBadge theme="red" label="Changed account" />}
      </Titled>
    </div>
  );
}

// ── Section 4: status and spread ────────────────────────────────────────────

/**
 * The computation status and the spread, typed here and stored with the rest. The
 * steps jump to any step either way, and only Purchasing gives them; Landed Cost
 * below is worked out from what is stored.
 */
export function CostingFields({ ipas, form, set, canChange, canSetStatus }) {
  const stored = ipas.computationStatus;
  const shown = { ...ipas, computationStatus: form.computationStatus, landedCostSplit: form.split };
  const mayGive = (from, to) => {
    if (to === stored) return true;
    return canSetStatus ? canSetStatus(stored, to) : canChange;
  };
  return (
    <div className="space-y-2">
      <IpasCostingSection
        ipas={shown}
        canChange={canChange}
        canSetStatus={mayGive}
        onSetStatus={(status) => set("computationStatus", status)}
        onSetSplit={(value) => set("split", value)}
      />
      <p className="pl-1 text-xs text-muted-foreground">Landed Cost is worked out again after Save all.</p>
    </div>
  );
}
