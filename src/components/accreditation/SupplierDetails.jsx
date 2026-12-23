import { useState } from "react";
import { Check, Lock, PencilLine } from "lucide-react";

import SupplierSection from "@/components/accreditation/SupplierSection";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ACCREDITATION_DETAIL_FIELDS } from "@/constants/accreditation";
import { cn } from "@/lib/utils";

const COMPANY_FIELDS = ACCREDITATION_DETAIL_FIELDS.filter((f) => !f.bank);
const BANK_FIELDS = ACCREDITATION_DETAIL_FIELDS.filter((f) => f.bank);
const ACCOUNT_NUMBER = "account_number";

const block = (e) => e.preventDefault();
/** Keeps bank details from being copied off the page. It stops a slip, not someone reading the screen. */
const NO_COPY = { onCopy: block, onCut: block, onDragStart: block };

/** Saved details as plain facts, for what can no longer be typed over. */
function Facts({ fields, values, locked = false }) {
  return (
    <dl
      className={cn("grid gap-px border border-border bg-border sm:grid-cols-2", locked && "select-none [-webkit-touch-callout:none]")}
      {...(locked && { ...NO_COPY, onContextMenu: block })}
    >
      {fields.map((field) => (
        <div key={field.key} className="flex items-start justify-between gap-3 bg-background px-3.5 py-3 sm:last:odd:col-span-2">
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">{field.label}</dt>
            <dd className="text-sm font-semibold break-words text-foreground tabular-nums">{values[field.key] || "—"}</dd>
          </div>
          {locked && <Lock aria-hidden size={14} className="mt-1 shrink-0 text-muted-foreground" />}
        </div>
      ))}
    </dl>
  );
}

function Fields({ fields, values, placeholders = {}, onEdit, focusFirst = false }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {fields.map((field, i) => (
        <Input
          key={field.key}
          autoFocus={focusFirst && i === 0}
          label={field.label}
          maxLength={500}
          containerClassName="rounded-none bg-background sm:last:odd:col-span-2"
          className="placeholder:text-muted-foreground"
          placeholder={placeholders[field.key]}
          value={values[field.key]}
          onChange={(e) => onEdit(field.key, e.target.value)}
        />
      ))}
    </div>
  );
}

/**
 * The company and bank details. Saved bank details stay on screen, locked, until Change is pressed.
 * A saved account number is only ever `maskedAccount`, its last four: changing it means typing it again,
 * and leaving it blank keeps it. `onSave` resolves once the details are saved.
 */
export default function SupplierDetails({ canEdit, values, bankSaved, maskedAccount, onEdit, onSave, saving, saved }) {
  const [changingBank, setChangingBank] = useState(false);
  const bankLocked = !canEdit || (bankSaved && !changingBank);

  return (
    <form
      className="space-y-10"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await onSave()) setChangingBank(false);
      }}
    >
      <SupplierSection title="Company details">
        {canEdit ? <Fields fields={COMPANY_FIELDS} values={values} onEdit={onEdit} /> : <Facts fields={COMPANY_FIELDS} values={values} />}
      </SupplierSection>

      <SupplierSection
        title="Bank details"
        aside={
          canEdit &&
          bankLocked && (
            <Button type="button" variant="outline" className="rounded-none" onClick={() => setChangingBank(true)}>
              <PencilLine />
              Change
            </Button>
          )
        }
      >
        {bankLocked ? (
          <Facts locked fields={BANK_FIELDS} values={{ ...values, [ACCOUNT_NUMBER]: maskedAccount }} />
        ) : (
          <div {...NO_COPY}>
            <Fields
              fields={BANK_FIELDS}
              values={values}
              placeholders={{ [ACCOUNT_NUMBER]: maskedAccount && `${maskedAccount} (type a new one to replace it)` }}
              onEdit={onEdit}
              focusFirst={changingBank}
            />
          </div>
        )}
        {canEdit && (
          <p className="text-[13px] text-muted-foreground">
            {bankLocked ? "Saved and locked. Press Change to correct them." : "These lock once you save, so they are not changed by accident."}
          </p>
        )}
        {canEdit && (
          <div className="flex items-center gap-3 pt-2">
            <Button type="submit" variant="outline" className="h-10 rounded-none px-4 font-semibold" disabled={saving}>
              {saving ? "Saving…" : "Save details"}
            </Button>
            {saved && (
              <span className="flex items-center gap-1.5 text-sm font-semibold text-green-11 duration-200 animate-in fade-in-0">
                <Check aria-hidden size={16} strokeWidth={2.5} />
                Saved
              </span>
            )}
          </div>
        )}
      </SupplierSection>
    </form>
  );
}
