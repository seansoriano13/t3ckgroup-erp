// The IPAS edit form's money, typed in place (#581). A new payment or charge is typed in 2 · Payments, a saved one is
// corrected in 3 · Costs (ADR 0063); bank details, documents, the status and the spread each in their own section.
// They replace the payment, charge, document and bank dialogs; the same service calls store them when the form saves.
//
// Rows (payments, charges, documents) are drafts held by the form. A new row
// has no `id`: "Add" puts one in, scrolls it into view and eases it in; removing
// it just drops it. Removing a saved row goes through `onRemoveSaved`, which
// asks first, as before.

import { useEffect, useRef } from "react";
import { ListPlus, Paperclip, Plus, Trash2, TriangleAlert, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ExternalLink } from "@/components/ui/external-link";
import { FieldBox } from "@/components/ui/FieldBox";
import { FileInput } from "@/components/ui/FileInput";
import Spinner from "@/components/ui/Spinner";
import StatusBadge from "@/components/StatusBadge";
import { IpasCostingSection } from "@/components/ipas/IpasMoneySections";
import { DocumentFiles } from "@/components/ipas/DocumentFiles";
import { cn } from "@/lib/utils";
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
import { formatAmount } from "@/utils/ipas";
import { ACCOUNT_STOP_TEXT, accountStopped } from "@/utils/ipasAccountCheck";
import { odooPoTotal } from "@/utils/ipasFigures";
import { afterPercentEdit, formatPercent, parsePercentInput, paymentWarnings, percentApplies, percentBase, refillAmountsFromPercent } from "@/utils/ipasPaymentPercent";
import { fileRulesOf, kindsToAdd, requiredKindsByPart } from "@/utils/ipasDocuments";
import { IPAS_DATE_MIN, ipasDateIssue, ipasDateMax } from "@/utils/ipasDateLimits";
import { formatDay, isOthersMethod, optionsForPicker, parseAmountInput, pesosReplaceRate } from "@/utils/ipasPayments";
import { pesosFromRate } from "@/utils/landedCost";
import { formatRateNumber } from "@/utils/referenceRate";
import { askLine, askPurposeLocks, chargeAsks, firstOpenPurpose, payableAsks } from "@/utils/ipasPaymentAsk";
import { Field, GroupTitle, PickField, ReadValue, RequiredMark, Tick } from "./FormFields";
import { AskDraftFields, ChargeAskFields, PaidOrAskChoice } from "./AskRows";
import { AttachFile, ChargeMoneyBoxes, ProofField, RateTypoNote } from "./MoneyBoxes";
import { reducedMotion, scrollIntoViewGently } from "@/utils/scroll";
import { GRID, PESOS_HINT, sentHint } from "./formHelpers";
import TypoHint from "../TypoHint";
import { knownRate, likelyPaymentTypo } from "@/utils/likelyTypo";
import { BY_HAND, PAYMENT_MODE, chargeFromAsk, newChargeDraft, newDocumentDraft, newPaymentDraft, paymentFromAsk } from "./editFormModel";

export const SHOW_HAS_TICKS = false;

const KIND_OPTIONS = IPAS_PAYMENT_KINDS_OFFERED.map((value) => ({ value, label: IPAS_PAYMENT_KIND_LABELS[value] }));

const asOption = (option) => ({ value: option.id, label: option.active ? option.label : `${option.label} (deactivated)` });

/**
 * A row's card. A row just added scrolls into view, takes the cursor at `focusId` and eases in. `picked` is the saved
 * row whose pencil opened the form: the same, once its section has finished opening.
 */
function DraftRow({ label, fresh, picked = false, focusId, header, testId, children }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!fresh && !picked) return undefined;
    const show = () => {
      scrollIntoViewGently(ref.current);
      document.getElementById(focusId)?.focus({ preventScroll: true });
    };
    if (fresh) {
      show();
      return undefined;
    }
    const timer = setTimeout(show, 400);
    return () => clearTimeout(timer);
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

function AddButton({ onClick, children, icon: Icon = Plus, disabled, title }) {
  return (
    <Button type="button" size="sm" variant="outline" className="gap-1.5" disabled={disabled} title={title} onClick={onClick}>
      <Icon size={14} />
      {children}
    </Button>
  );
}

// ── Section 1: freight and payments ─────────────────────────────────────────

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

/**
 * A new "Paid already" row that looks like something already in the queue says so, with one click to use it, so the
 * same thing is not paid twice. `asks` are the open asks it could be; one another new row already pays is not offered.
 * Left alone, the row is saved as its own payment and the ask stays in the queue.
 */
function InQueueNote({ asks, currency, row, rows, disabled, onUse, onLeave }) {
  const taken = new Set(rows.filter((other) => other.key !== row.key && other.askId && other.mode !== PAYMENT_MODE.ASK).map((other) => other.askId));
  const open = asks.filter((ask) => !taken.has(ask.id));
  const picked = open.find((ask) => ask.id === row.askId);
  const shown = picked ? [picked] : open;
  if (shown.length === 0) return null;
  return (
    <ul className="col-span-full space-y-2 rounded-lg border border-amber-a4 bg-amber-a2 px-3 py-2 text-xs text-amber-11" role="status" data-testid="already-in-queue">
      {shown.map((ask) => (
        <li key={ask.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 flex-1 basis-60">
            {picked ? `This pays the request in the queue: ${askLine(ask, currency)}.` : `Already in the queue: ${askLine(ask, currency)}. Is this the same one?`}
          </span>
          <Button type="button" size="xs" variant="outline" disabled={disabled} onClick={() => (picked ? onLeave() : onUse(ask))}>
            {picked ? "No, it's separate" : "Yes, same one"}
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** What a payment can be asked for from here; Freight asks belong to Charges (#1227). */
const ASK_PURPOSES_ON_PAYMENTS = ["down_payment", "balance", "full_payment"];

function PaymentRow({ ipas, form, row, index, saved, fresh, picked, disabled, base, onPatch, onRemove }) {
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
  const kindLabel = IPAS_PAYMENT_KIND_LABELS[saved?.kind] ?? "Payment";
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
      picked={picked}
      focusId={id(row.mode ? "amount" : "mode")}
      header={
        <RowHeader
          title={saved ? `Payment ${index + 1} · ${kindLabel}` : `${asking ? "For payment" : `Payment ${index + 1}`} (not saved yet)`}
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
        {!saved && <InQueueNote asks={payableAsks(ipas)} currency={ipas.currency} row={row} rows={form.payments} disabled={disabled} onUse={(ask) => onPatch(paymentFromAsk(ask, ipas))} onLeave={() => onPatch({ askId: "" })} />}
      </div>}
      {paid && <ProofField row={row} disabled={disabled} required={fileRulesOf(ipas).proofOnEveryPayment} missingIn={saved ? "costs" : undefined} onPatch={onPatch} />}
    </DraftRow>
  );
}

/**
 * A button of the read view that needs the edit form ("Add payment", "Add charge", the pencil on a paid row) opens it
 * and leaves a request: `{ add: "payments" | "charges" }`. Once the form is up, the list it names takes it once.
 */
function useTakeRequest(list, request, onHandled, add) {
  const taken = useRef(null);
  useEffect(() => {
    if (!request || request.add !== list || taken.current === request) return;
    taken.current = request;
    add();
    onHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per request
  }, [request]);
}

/** The rows one section types: the new ones in 2 · Payments, the saved ones in 3 · Costs (ADR 0063). */
const rowsOf = (list, saved) => list.filter((row) => Boolean(row.id) === saved);

/**
 * Payments to the supplier, one inline form each: `saved` false is 2 · Payments, where a new one is added; true is
 * 3 · Costs, where a paid one is corrected.
 */
export function PaymentsFields({ ipas, form, rows, fresh, canRecord, saved = false, onRemoveSaved, request, onRequestHandled }) {
  const currency = ipas.currency;
  const savedById = new Map((ipas.payments ?? []).map((payment) => [payment.id, payment]));
  const mine = rowsOf(form.payments, saved);
  // The % is taken from the P.I/QT Amount as typed on the form, else the PO total (#958).
  const poTotal = odooPoTotal(ipas.odoo_copy)?.total ?? null;
  const base = percentBase({ piQtAmount: parseAmountInput(form.piQtAmount).value, poTotal });
  // A row picked as For payment is not paid: it counts toward nothing here.
  const warnings = paymentWarnings(form.payments.filter((row) => row.mode !== PAYMENT_MODE.ASK), base?.amount ?? null);
  const overHint = warnings.amountOver
    ? likelyPaymentTypo({
        amounts: form.payments.filter((row) => row.mode !== PAYMENT_MODE.ASK).map((row) => parseAmountInput(row.amount).value),
        order: warnings.amountOver.order,
        currency,
        rate: knownRate(ipas),
      })
    : null;
  // Said once: where a new payment is being typed, else with the paid ones.
  const typingNew = form.payments.some((row) => !row.id && row.mode === PAYMENT_MODE.PAID);
  const warnHere = typingNew !== saved;
  const add = () => {
    // A new request starts on the first "What for" that is not greyed out.
    const purpose = firstOpenPurpose(ASK_PURPOSES_ON_PAYMENTS, askPurposeLocks(ipas));
    rows.add("payments", { ...newPaymentDraft(), ...(purpose ? { askPurpose: purpose } : {}) });
  };
  useTakeRequest("payments", saved ? null : request, onRequestHandled, add);
  // When the base changes while editing, a payment with a % follows it (#958): the label, amount and
  // printed % must agree. Not on first paint: opening a saved IPAS never edits it.
  const lastBase = useRef(base?.amount ?? null);
  useEffect(() => {
    const before = lastBase.current;
    lastBase.current = base?.amount ?? null;
    if (!canRecord || before === null || before === lastBase.current) return;
    for (const { key, amount } of refillAmountsFromPercent(mine, base)) rows.patch("payments", key, { amount });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the base amount changes
  }, [base?.amount]);
  return (
    <Titled title={saved ? "Product, paid" : "For the product"} action={!saved && canRecord && <AddButton onClick={add} disabled={accountStopped(ipas)} title={accountStopped(ipas) ? ACCOUNT_STOP_TEXT : undefined}>Add payment</AddButton>}>
      {warnHere && warnings.percentOver && (
        <AmberNote testId="payment-percent-warning">
          The percents add up to {formatPercent(warnings.percentOver.total)}%, more than the whole order. You can still save.
        </AmberNote>
      )}
      {warnHere && warnings.amountOver && (
        <AmberNote testId="payment-amount-warning">
          The payments add up to {formatAmount(warnings.amountOver.paid, currency)}, which is {formatAmount(warnings.amountOver.over, currency)} more than the order amount of {formatAmount(warnings.amountOver.order, currency)}. You can still save.
        </AmberNote>
      )}
      {warnHere && <TypoHint hint={overHint} />}
      {saved && mine.length === 0 && <EmptyNote>Nothing paid to the supplier yet.</EmptyNote>}
      {mine.map((row) => (
        <PaymentRow
          key={row.key}
          ipas={ipas}
          form={form}
          row={row}
          index={form.payments.indexOf(row)}
          saved={savedById.get(row.id) ?? null}
          fresh={fresh === row.key}
          picked={saved && request?.show === row.key}
          disabled={!canRecord}
          base={base}
          onPatch={(patch) => rows.patch("payments", row.key, patch)}
          onRemove={() => (row.id ? onRemoveSaved("payment", savedById.get(row.id)) : rows.drop("payments", row.key))}
        />
      ))}
    </Titled>
  );
}

// ── Section 3: charges, documents, bank details ─────────────────────────────

function ChargeRow({ ipas, form, row, index, saved, fresh, picked, disabled, onPatch, onRemove }) {
  const kinds = optionsForPicker(ipas.options ?? [], IPAS_OPTION_LIST.CHARGE_KIND, saved?.kind_id ?? null).map(asOption);
  const id = (name) => `chg-${row.key}-${name}`;
  // A new row is Paid already or For payment (#1227); a stored charge is paid. Nothing shows until the pick is made.
  const asking = !saved && row.mode === PAYMENT_MODE.ASK;
  const paid = Boolean(saved) || row.mode === PAYMENT_MODE.PAID;
  return (
    <DraftRow
      label={asking ? "For payment" : `Charge ${index + 1}`}
      testId={saved ? "ipas-charge-row" : undefined}
      fresh={fresh}
      picked={picked}
      focusId={id(row.mode ? "amountPhp" : "mode")}
      header={
        <RowHeader
          title={saved ? `Charge ${index + 1} · ${saved.kindLabel ?? "Charge"}` : `${asking ? "For payment" : `Charge ${index + 1}`} (not saved yet)`}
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
        {/* A request is matched by its kind, so another kind of charge no longer pays the one picked. */}
        <PickField id={id("kindId")} label="Kind" required placeholder="Pick a kind" options={kinds} value={row.kindId} disabled={disabled || Boolean(saved)} onChange={(v) => onPatch({ kindId: v, askId: "" })} />
        <Field id={id("chargedOn")} label="Date" kind="date" required={!saved} min={IPAS_DATE_MIN} max={ipasDateMax()} error={ipasDateIssue(row.chargedOn, "The charge date") ?? undefined} value={row.chargedOn} disabled={disabled} onChange={(v) => onPatch({ chargedOn: v })} />
        <ChargeMoneyBoxes id={id} row={row} saved={Boolean(saved)} disabled={disabled} onPatch={onPatch} />
        <AttachFile label="File" url={row.attachmentUrl} disabled={disabled} missingIn={saved ? "costs" : undefined} onChange={(v) => onPatch({ attachmentUrl: v })} />
        {saved && !disabled && (
          <p className="text-xs text-muted-foreground sm:col-span-4" data-testid="charge-kind-fixed">
            To change the kind, remove this charge and add it again.
          </p>
        )}
        {!saved && <InQueueNote asks={chargeAsks(ipas).filter((ask) => ask.charge_kind_id === row.kindId)} currency={ipas.currency} row={row} rows={form.charges} disabled={disabled} onUse={(ask) => onPatch(chargeFromAsk(ask))} onLeave={() => onPatch({ askId: "" })} />}
      </div>
      )}
    </DraftRow>
  );
}

/**
 * Charges, typed in pesos or any currency and always kept in pesos for Landed Cost: a new one in 2 · Payments, a paid
 * one corrected in 3 · Costs (`saved`).
 */
export function ChargesFields({ ipas, form, rows, fresh, canRecord, saved = false, onRemoveSaved, request, onRequestHandled }) {
  const savedById = new Map((ipas.charges ?? []).map((charge) => [charge.id, charge]));
  const mine = rowsOf(form.charges, saved);
  // One note for the lot, not one under every row: a paid charge whose amount was cleared goes back to the reminders.
  const noAmount = mine.filter((row) => row.id && row.amountPhp === "").length;
  const add = () => rows.add("charges", newChargeDraft());
  useTakeRequest("charges", saved ? null : request, onRequestHandled, add);
  return (
    <Titled title={saved ? "Charges, paid" : "For charges"} action={!saved && canRecord && <AddButton onClick={add}>Add charge</AddButton>}>
      {saved && mine.length === 0 && <EmptyNote>No charges paid yet.</EmptyNote>}
      {noAmount > 0 && (
        <p role="status" className="pl-1 text-xs text-amber-11">
          {noAmount === 1 ? "1 charge has" : `${noAmount} charges have`} no amount. Saved like this, {noAmount === 1 ? "it goes" : "they go"} back to Not asked yet in 2 · Payments.
        </p>
      )}
      {mine.map((row) => (
        <ChargeRow
          key={row.key}
          ipas={ipas}
          form={form}
          row={row}
          index={form.charges.indexOf(row)}
          saved={savedById.get(row.id) ?? null}
          fresh={fresh === row.key}
          picked={saved && request?.show === row.key}
          disabled={!canRecord}
          onPatch={(patch) => rows.patch("charges", row.key, patch)}
          onRemove={() => (row.id ? onRemoveSaved("charge", savedById.get(row.id)) : rows.drop("charges", row.key))}
        />
      ))}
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
