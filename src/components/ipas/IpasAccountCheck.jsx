import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { PhoneCall, ShieldCheck, TriangleAlert } from "lucide-react";

import { ipasKey } from "@/components/ipas/ipasKeys";
import InlineError from "@/components/record/InlineError";
import { Button } from "@/components/ui/button";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { FieldBox } from "@/components/ui/FieldBox";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/context/AuthContext";
import { ipasAccountCheckService } from "@/services/ipasAccountCheckService";
import { ipasErrorMessage } from "@/utils/ipas";
import { ACCOUNT_STOP_TEXT } from "@/utils/ipasAccountCheck";
import { IPAS_DATE_MIN, ipasDateMax } from "@/utils/ipasDateLimits";
import { formatDay } from "@/utils/ipasPayments";
import { getPermissionContext } from "@/utils/permissions";

/**
 * The bank account check (#2003) above the payments: why paying is stopped, the call Purchasing writes down,
 * Finance's Confirmed, and "This isn't their account". The database decides who may; this only offers.
 */
export default function IpasAccountCheck({ ipas }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [calling, setCalling] = useState(false);
  const [rejecting, setRejecting] = useState(false);

  const done = () => {
    setCalling(false);
    queryClient.invalidateQueries({ queryKey: ipasKey(ipas.id) });
  };
  const confirm = useMutation({ mutationFn: (checkId) => ipasAccountCheckService.confirm(checkId), onSuccess: done });
  const reject = useMutation({ mutationFn: () => ipasAccountCheckService.reject(ipas.id), onSuccess: done });

  const state = ipas.accountCheck;
  if (!ipas.canReadBankDetails || !state) return null;
  const { reason, check, last4 } = state;

  if (!reason) {
    if (!last4 || check?.status !== "confirmed") return null;
    return (
      <p className="flex items-start gap-2 text-xs text-muted-foreground" data-testid="account-checked">
        <ShieldCheck size={14} className="mt-0.5 shrink-0 text-green-11" aria-hidden="true" />
        <span>
          {check.grandfathered
            ? `Account ending ${last4} was paid before account checks began.`
            : `Account ending ${last4} checked: ${check.called_by_name ?? "Purchasing"} spoke to ${check.spoke_to} on ${formatDay(check.called_on)}; confirmed by ${check.confirmed_by_name ?? "Finance"}.`}
        </span>
      </p>
    );
  }

  const { hasPurchasingFlow, hasFinanceFlow } = getPermissionContext(user);
  const open = ipas.state === "open";
  const checking = reason === "waiting" || reason === "called";
  const mayCall = open && checking && hasPurchasingFlow;
  const mayConfirm = open && reason === "called" && hasFinanceFlow;
  const own = check?.called_by === user?.id;
  const mayReject = open && checking && (hasPurchasingFlow || hasFinanceFlow);
  const failure = confirm.error ?? reject.error;

  return (
    <div role="alert" data-testid="account-check-banner" className="space-y-3 rounded-xl border border-red-7 bg-red-3/40 p-3 text-sm text-red-11">
      <div className="flex items-start gap-2">
        <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
        <div className="min-w-0 space-y-1">
          <p className="font-semibold">{ACCOUNT_STOP_TEXT}</p>
          {reason === "waiting" && (
            <p className="text-xs">
              {last4 ? `The account ending ${last4} is new for this supplier or changed. ` : ""}
              Purchasing calls the supplier on a number we already had, never one from the message that announced the change. Then Finance confirms.
            </p>
          )}
          {reason === "called" && check && (
            <p className="text-xs break-words">
              {check.called_by_name ?? "Purchasing"} spoke to {check.spoke_to} on {formatDay(check.called_on)}. Number from: {check.number_source}. Waiting for Finance to confirm the account ending {last4}.
            </p>
          )}
          {reason === "rejected" && (
            <p className="text-xs">The supplier said this is not their account{last4 ? ` (ending ${last4})` : ""}. It is locked: do not pay it. Type the right Account #.</p>
          )}
          {reason === "blank" && <p className="text-xs">The Account # under check was removed. Type the right one and have it checked.</p>}
          {mayConfirm && own && <p className="text-xs font-medium">You wrote down the call, so someone else in Finance confirms it.</p>}
        </div>
      </div>

      {(mayCall || mayConfirm || mayReject) && !calling && (
        <div className="flex flex-wrap gap-2">
          {mayConfirm && !own && (
            <Button size="sm" disabled={confirm.isPending} onClick={() => confirm.mutate(check.id)}>
              {confirm.isPending ? "Saving…" : "Confirmed"}
            </Button>
          )}
          {mayCall && (
            <Button size="sm" variant={reason === "called" ? "outline" : "default"} className="gap-1.5" onClick={() => setCalling(true)}>
              <PhoneCall size={14} aria-hidden="true" />
              {reason === "called" ? "Write down another call" : "Write down the call"}
            </Button>
          )}
          {mayReject && (
            <Button size="sm" variant="outline" disabled={reject.isPending} onClick={() => setRejecting(true)}>
              This isn&apos;t their account
            </Button>
          )}
        </div>
      )}
      {calling && mayCall && <CallForm ipasId={ipas.id} onSaved={done} onCancel={() => setCalling(false)} />}
      {failure && <InlineError message={ipasErrorMessage(failure)} />}

      <ConfirmDialog
        open={rejecting}
        onOpenChange={setRejecting}
        tone="destructive"
        title="This isn't their account?"
        description={`The account ending ${last4} is locked for every IPAS of this supplier, and the boss and Finance are told. This can't be undone.`}
        confirmLabel="Lock the account"
        onConfirm={() => reject.mutate()}
      />
    </div>
  );
}

function CallForm({ ipasId, onSaved, onCancel }) {
  const [spokeTo, setSpokeTo] = useState("");
  const [calledOn, setCalledOn] = useState(ipasDateMax());
  const [numberSource, setNumberSource] = useState("");
  const save = useMutation({
    mutationFn: () => ipasAccountCheckService.recordCall(ipasId, { spokeTo, calledOn, numberSource }),
    onSuccess: onSaved,
  });
  const ready = spokeTo.trim() && calledOn && numberSource.trim();
  return (
    <form
      className="space-y-3 rounded-lg border border-border bg-card p-3 text-foreground"
      aria-label="Write down the call"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) save.mutate();
      }}
    >
      <p className="text-xs text-muted-foreground">Call a number we already had, never one from the message that announced the change.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <FieldBox label="Who you spoke to" htmlFor="account-spoke-to" required bare>
          <Input id="account-spoke-to" maxLength={200} value={spokeTo} onChange={(e) => setSpokeTo(e.target.value)} />
        </FieldBox>
        <FieldBox label="Day of the call" htmlFor="account-called-on" required bare>
          <Input id="account-called-on" type="date" min={IPAS_DATE_MIN} max={ipasDateMax()} value={calledOn} onChange={(e) => setCalledOn(e.target.value)} />
        </FieldBox>
        <FieldBox label="Where the number came from" htmlFor="account-number-source" required bare className="sm:col-span-2">
          <Input id="account-number-source" maxLength={300} value={numberSource} onChange={(e) => setNumberSource(e.target.value)} placeholder="e.g. an earlier quotation, our contact list" />
        </FieldBox>
      </div>
      {save.error && <InlineError message={ipasErrorMessage(save.error)} />}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={!ready || save.isPending}>
          {save.isPending ? "Saving…" : "Save the call"}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={save.isPending} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
