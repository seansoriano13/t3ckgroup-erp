import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FieldBox } from "@/components/ui/FieldBox";
import ModalShell from "@/components/ui/ModalShell";
import { Textarea } from "@/components/ui/textarea";
import InlineError from "@/components/record/InlineError";
import { ipasErrorMessage } from "@/utils/ipas";
import { shortDay } from "@/utils/ipasSummary";
import { manilaToday } from "@/lib/manilaDate.js";

/**
 * "When do you expect it here?" (#2004). `current` is the day on the IPAS; changing
 * one needs a reason. `odooDay` is offered, never filled in by itself. `onSkip` shows
 * a Skip button. Both handlers return a promise; a failure shows here with Retry.
 * Mounted only while open, so the fields start empty.
 */
export default function ExpectedArrivalDialog({ open, onClose, ...body }) {
  return open ? <Body {...body} onClose={onClose} /> : null;
}

function Body({ number, current = null, late = false, odooDay = null, onSave, onSkip = null, onClose }) {
  const [day, setDay] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState(null);
  const today = manilaToday();
  const ready = day >= today && (!current || reason.trim()) && day !== current;

  const run = async (action) => {
    setSaving(true);
    setFailure(null);
    try {
      await action();
      onClose();
    } catch (error) {
      setFailure({ message: ipasErrorMessage(error), retry: () => run(action) });
    } finally {
      setSaving(false);
    }
  };

  const title = current ? "When do you expect it now?" : "When do you expect it here?";
  return (
    <ModalShell
      open
      onOpenChange={(next) => !next && onClose()}
      crumbs={["IPAS", number]}
      title={title}
      actions={
        <>
          {onSkip && (
            <Button variant="outline" disabled={saving} onClick={() => run(onSkip)}>
              Skip
            </Button>
          )}
          <Button disabled={saving || !ready} onClick={() => run(() => onSave(day, reason))}>
            {saving ? "Saving…" : "Save date"}
          </Button>
        </>
      }
    >
      <p className="text-base font-semibold text-foreground" aria-hidden="true">{title}</p>
      {current && (
        <p className="text-sm text-muted-foreground">
          {late ? `It was expected on ${shortDay(current)} and isn't Delivered.` : `Now expected on ${shortDay(current)}.`}
        </p>
      )}
      <FieldBox label="Expected on" bare>
        <Input type="date" min={today} value={day} onChange={(e) => setDay(e.target.value)} aria-label="Expected on" autoFocus />
      </FieldBox>
      {odooDay && odooDay !== current && (
        <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => setDay(odooDay)}>
          Use Odoo's date: {shortDay(odooDay)}
        </Button>
      )}
      {current && (
        <FieldBox label="Why did the date change?" bare>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} aria-label="Why did the date change?" />
        </FieldBox>
      )}
      {failure && <InlineError message={failure.message} busy={saving} onRetry={failure.retry} onDismiss={() => setFailure(null)} />}
    </ModalShell>
  );
}
