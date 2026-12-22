// The money boxes the long edit form (MoneyFields) and the queue's own forms (QueueForms) share, so a payment or a
// charge is typed the same way in both: its file, its proofs, its currency, amount and rate.

import { useEffect, useState } from "react";
import toast from "react-hot-toast";
import { Paperclip, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ExternalLink } from "@/components/ui/external-link";
import { FieldBox } from "@/components/ui/FieldBox";
import { FileInput } from "@/components/ui/FileInput";
import Spinner from "@/components/ui/Spinner";
import { uploadDocumentFile } from "@/components/ipas/uploadDocumentFile";
import { useReferenceRate } from "@/hooks/useReferenceRate";
import { storageService } from "@/services/storageService";
import { ALLOWED_EXTENSIONS_STRING, isAllowedAttachment, isOverLimit, sizeLimitMessage } from "@/utils/attachments";
import { getCurrentLocalDate } from "@/utils/formatDate.js";
import { formatAmount } from "@/utils/ipas";
import { isIsoDate, parseAmountInput } from "@/utils/ipasPayments";
import { formatRateNumber, rateTypo } from "@/utils/referenceRate";
import { Field, PickField, ReadValue, RequiredMark } from "./FormFields";
import { chargeIsForeign, chargeMoneyPatch } from "./editFormModel";

/** The currencies a charge is usually in; a saved charge in another one still shows its own. */
const CHARGE_CURRENCIES = ["PHP", "USD", "EUR", "JPY", "CNY", "HKD", "SGD", "GBP", "AUD", "KRW", "TWD", "THB"];

/** A file attached to a freight or charge row: shows the link, or an Attach button (#709). */
export function AttachFile({ label, url, disabled, onChange, missingIn }) {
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
 * A typo check only: the rate worked out from the pesos and the amount is about ten times too big or too small.
 * It never blocks saving and never says what our own rate is.
 */
export function RateTypoNote({ currency, paidOn, workedRate }) {
  const { data: referenceRate } = useReferenceRate(currency, paidOn, { enabled: workedRate !== null && isIsoDate(paidOn) });
  if (workedRate === null || !rateTypo(workedRate, referenceRate)) return null;
  return (
    <p className="text-xs text-amber-700 dark:text-amber-400 col-span-full" role="status" data-testid="payment-rate-typo">
      That's {formatRateNumber(workedRate)} pesos per {currency === "USD" ? "dollar" : currency}. Check the pesos and the {currency} for a missing or extra zero.
    </p>
  );
}

/** Proof of payment on one payment: any number of files. `missingIn` is the section the edit bar jumps to for it. */
export function ProofField({ row, disabled, required, missingIn, onPatch }) {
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
    <div className="min-w-0" data-missing-file={urls.length === 0 && !disabled ? missingIn : undefined}>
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
 * A paid charge's currency and amount. It can be typed in any currency: the amount and the rate Purchasing agreed are
 * typed, the pesos worked out (the one figure Landed Cost adds up). `showCurrency` off leaves the picker out, for a
 * charge whose currency is already settled; `amountLabel` names the amount box.
 */
export function ChargeMoneyBoxes({ id, row, saved = false, disabled, showCurrency = true, amountLabel, onPatch }) {
  const amount = parseAmountInput(row.amountPhp);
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
    onPatch(chargeMoneyPatch(row, { rate: bspRate }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the rate arrives or the box is emptied
  }, [bspRate, row.rate, foreign]);
  return (
    <>
      {showCurrency && (
        <PickField
          id={id("currency")}
          label="Currency"
          options={(CHARGE_CURRENCIES.includes(code) || !code ? CHARGE_CURRENCIES : [...CHARGE_CURRENCIES, code]).map((value) => ({ value, label: value }))}
          value={code || "PHP"}
          disabled={disabled}
          onChange={(v) => {
            setBspFilled(null);
            // A new currency starts its own rate: the old one was for another currency.
            onPatch(chargeMoneyPatch(row, { currency: v, ...(v !== code && foreign ? { rate: "" } : {}) }));
          }}
        />
      )}
      {foreign ? (
        <>
          <Field
            id={id("amountForeign")}
            label={amountLabel ?? `Amount (${code || "currency"})`}
            kind="amount"
            prefix={code}
            required={!saved}
            value={row.amountForeign}
            disabled={disabled}
            error={row.amountForeign !== "" && !amountForeign.ok ? "Not a number" : undefined}
            onChange={(v) => onPatch(chargeMoneyPatch(row, { amountForeign: v }))}
          />
          <div className="min-w-0">
            <Field
              id={id("rate")}
              label={amountLabel ? `Rate per ${code}` : `Rate (PHP per ${code || "unit"})`}
              kind="amount"
              prefix="PHP"
              required={!saved}
              value={row.rate}
              disabled={disabled}
              error={row.rate !== "" && !rate.ok ? "Not a number" : undefined}
              onChange={(v) => onPatch(chargeMoneyPatch(row, { rate: v }))}
            />
            {bspFilled !== null && row.rate === bspFilled && (
              <p className="mt-1 pl-1 text-xs text-muted-foreground" data-testid="charge-rate-bsp">
                BSP rate today
              </p>
            )}
          </div>
          <ReadValue label={amountLabel ? "In pesos" : "Amount (PHP)"}>{amount.ok && amount.value > 0 ? formatAmount(amount.value, "PHP") : null}</ReadValue>
          {/^[A-Z]{3}$/.test(code) && <RateTypoNote currency={code} paidOn={row.chargedOn} workedRate={rate.ok && rate.value > 0 ? rate.value : null} />}
        </>
      ) : (
        <Field
          id={id("amountPhp")}
          label={amountLabel ?? "Amount (PHP)"}
          kind="amount"
          prefix="PHP"
          required={!saved}
          value={row.amountPhp}
          disabled={disabled}
          error={row.amountPhp !== "" && !amount.ok ? "Not a number" : undefined}
          onChange={(v) => onPatch({ amountPhp: v })}
        />
      )}
    </>
  );
}
