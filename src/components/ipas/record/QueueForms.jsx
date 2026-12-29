// The two forms that open inside a row of the payment queue (ADR 0063). The row already says what it is for, so a form
// asks only what is new: "Record as paid" the day, the amount and the proof; "Ask for payment" the amount and priority.
// Both save at once, by the same checks as the long edit form's Save all.

import { useEffect, useRef, useState } from "react";

import InlineError from "@/components/record/InlineError";
import { Button } from "@/components/ui/button";
import { IPAS_OPTION_LIST } from "@/constants/ipas";
import { formatAmount, ipasErrorMessage } from "@/utils/ipas";
import { IPAS_DATE_MIN, ipasDateIssue, ipasDateMax } from "@/utils/ipasDateLimits";
import { fileRulesOf } from "@/utils/ipasDocuments";
import { odooPoTotal } from "@/utils/ipasFigures";
import { askCurrency, askWhat } from "@/utils/ipasPaymentAsk";
import { afterPercentEdit, percentBase } from "@/utils/ipasPaymentPercent";
import { isOthersMethod, optionsForPicker, parseAmountInput } from "@/utils/ipasPayments";
import { isPhpCurrency, toCents } from "@/utils/landedCost";
import { knownRate, likelyTypo } from "@/utils/likelyTypo";
import TypoHint from "../TypoHint";
import { ChargeAskFields } from "./AskRows";
import { Field, PickField } from "./FormFields";
import { AttachFile, ChargeMoneyBoxes, ProofField, RateTypoNote } from "./MoneyBoxes";
import { PAYMENT_MODE, chargeFromAsk, chargeIsForeign, formFromIpas, newChargeDraft, newPaymentDraft, paymentFromAsk, planSave } from "./editFormModel";
import { PESOS_HINT, sentHint } from "./formHelpers";

// Sized by the row, not the screen: the "Your move" rail can take a third of the window.
const BOXES = "grid grid-cols-1 gap-3 @md:grid-cols-2 @3xl:grid-cols-4";

/** What saving this one row sends, checked by the long form's own rules. */
function planRow(ipas, list, row) {
  const base = formFromIpas(ipas);
  return planSave({ ...base, [list]: [...base[list], row] }, base);
}

/**
 * The form's frame: a problem is said beside the buttons, a refused save with Retry, and Escape closes it. `submit`
 * returns a sentence when something is still to fill in, else a promise for the save.
 */
function RowForm({ label, saveLabel, submit, typed, onCancel, children }) {
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState(null);
  const [failure, setFailure] = useState(null);
  const box = useRef(null);

  // Typing answers whatever was said about the last try.
  const [seen, setSeen] = useState(typed);
  if (seen !== typed) {
    setSeen(typed);
    setProblem(null);
    setFailure(null);
  }

  // The cursor goes to the first box once the row has opened, unless the person is already in another one.
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!box.current || box.current.contains(document.activeElement)) return;
      box.current.querySelector("input")?.focus({ preventScroll: true });
    }, 200);
    return () => clearTimeout(timer);
  }, []);

  const save = async (event) => {
    event?.preventDefault();
    if (saving) return;
    setFailure(null);
    const next = submit();
    if (typeof next === "string") {
      setProblem(next);
      return;
    }
    setSaving(true);
    try {
      await next();
    } catch (error) {
      setFailure(ipasErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      ref={box}
      aria-label={label}
      onSubmit={save}
      onKeyDown={(event) => {
        // An open list or date picker closes itself first.
        if (event.key !== "Escape" || event.defaultPrevented || saving) return;
        event.stopPropagation();
        onCancel();
      }}
      className="@container space-y-4 border-t border-border px-3 pt-3 pb-4"
    >
      <fieldset disabled={saving} className="min-w-0 space-y-4">
        {children}
      </fieldset>
      {failure && <InlineError message={failure} busy={saving} onRetry={() => save()} onDismiss={() => setFailure(null)} />}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {problem && (
          <p role="alert" className="mr-auto text-xs font-medium text-destructive">
            {problem}
          </p>
        )}
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? "Saving…" : saveLabel}
        </Button>
      </div>
    </form>
  );
}

const withoutRowNumber = (sentence) => sentence.replace(/^(Charge|Payment) \d+: /, "");

/** Paid against asked, in the currency asked, or null when they match or cannot be compared. Paying less still closes the ask. */
function differenceNote(ask, ipas, row, isCharge) {
  if (!ask) return null;
  const currency = askCurrency(ask, ipas.currency) || "PHP";
  if (isCharge && String(row.currency ?? "PHP").toUpperCase() !== currency.toUpperCase()) return null;
  const inPesosAsk = !isCharge && ask.currency === "PHP" && !isPhpCurrency(ipas.currency);
  const typed = isCharge ? (chargeIsForeign(row) ? row.amountForeign : row.amountPhp) : inPesosAsk ? row.phpDebited : row.amount;
  const paid = parseAmountInput(typed);
  if (!paid.ok || !(paid.value > 0)) return null;
  const off = toCents(paid.value) - toCents(Number(ask.amount));
  if (off === 0) return null;
  const text = formatAmount(Math.abs(off) / 100, currency);
  return {
    text: off < 0 ? `${text} less than asked. The request still leaves the queue, so ask again for the rest.` : `${text} more than asked.`,
    hint: likelyTypo({ typed: paid.value, expected: Number(ask.amount), currency, expectedCurrency: currency, rate: knownRate(ipas) }),
  };
}

/**
 * "Record as paid", for an open ask (`ask`) or a charge nobody asked for yet (`reminder`). `onSave(list, values,
 * isPhpPo)` stores it: `list` is "payments" or "charges".
 */
export function RecordPaidForm({ ask = null, reminder = null, ipas, onSave, onCancel }) {
  const isCharge = Boolean(reminder) || ask.purpose === "charge";
  const list = isCharge ? "charges" : "payments";
  const [row, setRow] = useState(() => {
    if (reminder) return { ...newChargeDraft("", PAYMENT_MODE.PAID), kindId: reminder.kind_id ?? "" };
    return isCharge ? { ...newChargeDraft(ask.id, PAYMENT_MODE.PAID), ...chargeFromAsk(ask) } : { ...newPaymentDraft(ask.id, PAYMENT_MODE.PAID), ...paymentFromAsk(ask, ipas) };
  });
  const patch = (next) => setRow((current) => ({ ...current, ...next }));
  const id = (name) => `paid-${(ask ?? reminder).id}-${name}`;
  const note = differenceNote(ask, ipas, row, isCharge);

  const submit = () => {
    const plan = planRow(ipas, list, row);
    if (plan.error) return withoutRowNumber(plan.error);
    return () => onSave(list, plan[list].add[0].values, plan.payments.isPhpPo);
  };

  return (
    <RowForm label={`Record ${ask ? askWhat(ask) : (reminder.kindLabel ?? "charge")} as paid`} saveLabel="Save as paid" submit={submit} typed={row} onCancel={onCancel}>
      {isCharge ? (
        <div className={BOXES}>
          <Field id={id("date")} label="Date paid" kind="date" required min={IPAS_DATE_MIN} max={ipasDateMax()} error={ipasDateIssue(row.chargedOn, "The charge date") ?? undefined} value={row.chargedOn} onChange={(v) => patch({ chargedOn: v })} />
          {/* A peso request is paid in pesos; anything else may have been paid in another currency. */}
          <ChargeMoneyBoxes id={id} row={row} showCurrency={!ask || !isPhpCurrency(ask.currency ?? "PHP")} amountLabel="Amount paid" onPatch={patch} />
          <AttachFile label="Proof" url={row.attachmentUrl} onChange={(v) => patch({ attachmentUrl: v })} />
        </div>
      ) : (
        <PaymentBoxes id={id} row={row} patch={patch} ipas={ipas} ask={ask} />
      )}
      {note && (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground" data-testid="paid-against-asked">{note.text}</p>
          <TypoHint hint={note.hint} />
        </div>
      )}
    </RowForm>
  );
}

/** A payment to the supplier: the kind comes from the ask, so only the day, the money, the method and the proof are typed. */
function PaymentBoxes({ id, row, patch, ipas, ask }) {
  const isPhp = isPhpCurrency(ipas.currency);
  const options = ipas.options ?? [];
  const methods = optionsForPicker(options, IPAS_OPTION_LIST.PAYMENT_METHOD, null).map((option) => ({ value: option.id, label: option.label }));
  const base = percentBase({ piQtAmount: ipas.piQtAmount, poTotal: odooPoTotal(ipas.odoo_copy)?.total ?? null });
  const amount = parseAmountInput(row.amount);
  const pesos = parseAmountInput(row.phpDebited);
  const workedRate = !isPhp && amount.ok && amount.value > 0 && pesos.ok && pesos.value > 0 ? pesos.value / amount.value : null;
  const wrong = (raw, read) => (raw !== "" && !read.ok ? "Not a number" : undefined);
  const peso = (key, label) => <Field id={id(key)} label={label} kind="amount" prefix="PHP" value={row[key]} error={wrong(row[key], parseAmountInput(row[key]))} onChange={(v) => patch({ [key]: v })} />;
  return (
    <>
      <div className={BOXES}>
        <Field id={id("date")} label="Date paid" kind="date" required min={IPAS_DATE_MIN} max={ipasDateMax()} error={ipasDateIssue(row.paidOn, "The payment date") ?? undefined} value={row.paidOn} onChange={(v) => patch({ paidOn: v })} />
        <div className="min-w-0">
          <Field
            id={id("amount")}
            label="Amount paid"
            kind="amount"
            prefix={isPhp ? "PHP" : ipas.currency}
            required
            value={row.amount}
            error={wrong(row.amount, amount)}
            onChange={(v) => patch(afterPercentEdit(row, { field: "amount", value: v, base }))}
          />
          {!isPhp && ask.currency === "PHP" && <p className="mt-1 pl-1 text-xs text-muted-foreground">{sentHint(ipas.currency)}</p>}
        </div>
        {!isPhp && (
          <div className="min-w-0">
            {peso("phpDebited", "Pesos taken from the bank")}
            <p className="mt-1 pl-1 text-xs text-muted-foreground">{PESOS_HINT}</p>
          </div>
        )}
        <PickField
          id={id("method")}
          label="Method"
          required
          placeholder="Pick a method"
          options={methods}
          value={row.methodId}
          onChange={(v) => patch({ methodId: v, methodIsOthers: isOthersMethod(options.find((option) => option.id === v)?.label) })}
        />
        {row.methodIsOthers && <Field id={id("other")} label="What was the method?" required placeholder="Type the payment method" value={row.methodOther} onChange={(v) => patch({ methodOther: v })} />}
        {!isPhp && <RateTypoNote currency={ipas.currency} paidOn={row.paidOn} workedRate={workedRate} />}
      </div>
      <div className={BOXES}>
        {peso("chargeFeePhp", "Bank charge")}
        {peso("docStampPhp", "Doc stamp")}
        {peso("miscFeePhp", "Misc fee")}
        <Field id={id("check")} label="Check No." placeholder="When paid by check" value={row.checkNo} onChange={(v) => patch({ checkNo: v })} />
      </div>
      <ProofField row={row} required={fileRulesOf(ipas).proofOnEveryPayment} onPatch={patch} />
    </>
  );
}

/** "Ask for payment" on a charge nobody asked for yet: the kind is the row's own. `onSave(values)` makes the ask. */
export function AskChargeForm({ reminder, ipas, onSave, onCancel }) {
  const [row, setRow] = useState(() => ({ ...newChargeDraft("", PAYMENT_MODE.ASK), kindId: reminder.kind_id ?? "" }));
  const submit = () => {
    const plan = planRow(ipas, "charges", row);
    if (plan.error) return withoutRowNumber(plan.error);
    return () => onSave(plan.asks.add[0].values);
  };
  return (
    <RowForm label={`Ask for payment of ${reminder.kindLabel ?? "this charge"}`} saveLabel="Ask for payment" submit={submit} typed={row} onCancel={onCancel}>
      <ChargeAskFields id={(name) => `ask-${reminder.id}-${name}`} row={row} kindFixed onPatch={(next) => setRow((current) => ({ ...current, ...next }))} />
    </RowForm>
  );
}
