// 2 · Payments as a queue (ADR 0063): every open ask on the IPAS, for the product and for charges alike, most urgent
// first. A row is one line that opens in place, so the payment is typed under the ask it pays; once saved, the row
// leaves and the payment is in 3 · Costs. Under it, the usual charges nobody asked for yet.

import { useId, useRef, useState } from "react";
import { ChevronRight, Paperclip, Pencil, Plus, Undo2, WalletCards } from "lucide-react";

import StatusBadge from "@/components/StatusBadge";
import DetailGrid from "@/components/record/DetailGrid";
import Reveal from "@/components/record/Reveal";
import SectionHeader from "@/components/ui/SectionHeader";
import { Button } from "@/components/ui/button";
import { ExternalLink } from "@/components/ui/external-link";
import { cn } from "@/lib/utils";
import { formatAmount } from "@/utils/ipas";
import { ACCOUNT_STOP_TEXT, accountStopped, chargeStopped } from "@/utils/ipasAccountCheck";
import { askCurrency, askPriorityLabel, askWhat } from "@/utils/ipasPaymentAsk";
import { formatPercent } from "@/utils/ipasPaymentPercent";
import { notAskedYet, paymentQueue } from "@/utils/ipasPaymentQueue";
import { formatDay } from "@/utils/ipasPayments";
import { AskChargeForm, RecordPaidForm } from "./QueueForms";

const PRIORITY_THEME = { very_high: "red", high: "amber", medium: "mauve" };

/**
 * A row whose form opens under it. The form starts fresh each time the row opens, and stays while the row closes, so
 * there is something to animate from.
 */
function FormRow({ open, form, testId, children }) {
  const [opened, setOpened] = useState(0);
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setOpened((n) => n + 1);
  }
  return (
    <li className={cn("transition-colors", open && "bg-muted/50")} data-testid={testId}>
      {children}
      <Reveal open={open}>{opened > 0 && <div key={opened}>{form}</div>}</Reveal>
    </li>
  );
}

/** Hands the focus back to the button that opened a form. It is hidden while the form is open, so it waits a frame or two. */
const focusSoon = (ref) => requestAnimationFrame(() => requestAnimationFrame(() => ref.current?.focus()));

function AskRow({ ask, ipas, canAct, on, open, onOpen, onClose, onSaved }) {
  const trigger = useRef(null);
  // A charge ask is paid as a charge, which the account check doesn't stop.
  const stopped = ask.purpose !== "charge" && accountStopped(ipas);
  const what = askWhat(ask);
  const percent = formatPercent(ask.percent_of_order);
  const note = typeof ask.note === "string" ? ask.note.trim() : "";
  const cancel = () => {
    onClose();
    focusSoon(trigger);
  };
  return (
    <FormRow
      open={open}
      testId="payment-queue-row"
      form={<RecordPaidForm ask={ask} ipas={ipas} onCancel={cancel} onSave={(...args) => on.recordPaid({ ask }, ...args).then(onSaved)} />}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5 @2xl:grid @2xl:grid-cols-[minmax(0,1fr)_6rem_8rem_12.5rem]">
        <div className="order-1 min-w-0 grow basis-[calc(100%-8.5rem)]">
          <div className="text-[13px] font-semibold text-foreground">
            {what}
            {percent ? ` · ${percent}%` : ""}
          </div>
          <div className="text-xs text-muted-foreground">
            {ask.purpose === "charge" ? "Charge" : "Product"} · asked {formatDay(ask.asked_at)}
            {ask.asker?.name ? ` by ${ask.asker.name}` : ""}
          </div>
          {note && <div className="text-xs break-words text-muted-foreground">{note}</div>}
        </div>
        <div className="order-3 mr-auto @2xl:order-2 @2xl:mr-0">
          {ask.priority && <StatusBadge theme={PRIORITY_THEME[ask.priority] ?? "mauve"} label={askPriorityLabel(ask.priority)} />}
        </div>
        <div className="order-2 text-right text-sm font-semibold whitespace-nowrap tabular-nums @2xl:order-3">{formatAmount(Number(ask.amount), askCurrency(ask, ipas.currency))}</div>
        {canAct && (
          <span className={cn("order-4 flex items-center justify-end gap-1", open && "hidden @2xl:invisible @2xl:flex")}>
            <Button ref={trigger} type="button" size="xs" variant="outline" className="gap-1" aria-expanded={open} aria-label={`Record as paid: ${what}`} disabled={stopped} title={stopped ? ACCOUNT_STOP_TEXT : undefined} onClick={onOpen}>
              <WalletCards size={12} aria-hidden="true" />
              Record as paid
            </Button>
            <Button type="button" size="icon" variant="ghost" title="Edit" aria-label={`Edit ${what}`} onClick={() => on.editAsk(ask)}>
              <Pencil />
            </Button>
            <Button type="button" size="icon" variant="ghost" title="Withdraw" className="text-muted-foreground hover:text-red-11" aria-label={`Withdraw ${what}`} onClick={() => on.withdrawAsk(ask)}>
              <Undo2 />
            </Button>
          </span>
        )}
      </div>
    </FormRow>
  );
}

function ReminderRow({ charge, ipas, canAct, on, open, onOpen, onClose, onSaved }) {
  // Which of the two forms is under the row. Kept while the row closes.
  const [which, setWhich] = useState("ask");
  const askButton = useRef(null);
  const paidButton = useRef(null);
  const name = charge.kindLabel ?? "Charge";
  const stopped = chargeStopped(ipas, name);
  const start = (next) => {
    setWhich(next);
    onOpen();
  };
  const cancel = () => {
    onClose();
    focusSoon(which === "ask" ? askButton : paidButton);
  };
  return (
    <FormRow
      open={open}
      testId="not-asked-row"
      form={
        which === "paid" ? (
          <RecordPaidForm reminder={charge} ipas={ipas} onCancel={cancel} onSave={(...args) => on.recordPaid({ reminder: charge }, ...args).then(onSaved)} />
        ) : (
          <AskChargeForm reminder={charge} ipas={ipas} onCancel={cancel} onSave={(values) => on.askCharge(values).then(onSaved)} />
        )
      }
    >
      <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-[13px]">
        <span className={cn("min-w-0 flex-1 basis-40 text-foreground", open && "font-semibold")}>
          {name}
          {charge.attachment_url && (
            <ExternalLink href={charge.attachment_url} className="ml-2 inline-flex items-center gap-1 text-xs font-medium underline underline-offset-2">
              <Paperclip size={12} aria-hidden="true" />
              File
            </ExternalLink>
          )}
        </span>
        {canAct && !open && (
          <span className="flex shrink-0 flex-wrap items-center gap-1">
            <Button ref={askButton} type="button" size="xs" variant="outline" aria-label={`Ask for payment: ${name}`} disabled={stopped} title={stopped ? ACCOUNT_STOP_TEXT : undefined} onClick={() => start("ask")}>
              Ask for payment
            </Button>
            <Button ref={paidButton} type="button" size="xs" variant="ghost" aria-label={`Record as paid: ${name}`} onClick={() => start("paid")}>
              Record as paid
            </Button>
            <Button type="button" size="xs" variant="ghost" className="text-muted-foreground" aria-label={`Not needed: ${name}`} onClick={() => on.dropReminder(charge)}>
              Not needed
            </Button>
          </span>
        )}
      </div>
    </FormRow>
  );
}

/** The usual charges nobody asked for yet, folded to one line that names them. */
function NotAskedYet({ reminders, ipas, canAct, on, working, setWorking, onSaved }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  if (reminders.length === 0) return null;
  return (
    <div className="rounded-xl border border-mauve-5 bg-card" data-testid="not-asked-yet">
      <Button
        type="button"
        variant="ghost"
        aria-expanded={open}
        aria-controls={panelId}
        className="h-auto w-full justify-start gap-3 rounded-xl px-3 py-2.5 text-left font-normal whitespace-normal hover:bg-muted/50"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="min-w-0 flex-1 text-[13px]">
          <span className="font-semibold text-foreground">Not asked yet · {reminders.length}</span>
          {!open && <span className="text-muted-foreground"> {reminders.map((charge) => charge.kindLabel ?? "Charge").join(", ")}</span>}
        </span>
        <ChevronRight size={16} aria-hidden="true" className={cn("shrink-0 text-muted-foreground transition-transform duration-200 ease-out-expo", open && "rotate-90")} />
      </Button>
      <Reveal open={open} id={panelId}>
        <ul className="divide-y divide-border border-t border-border" aria-label="Not asked yet">
          {reminders.map((charge) => (
            <ReminderRow
              key={charge.id}
              charge={charge}
              ipas={ipas}
              canAct={canAct}
              on={on}
              open={working === charge.id}
              onOpen={() => setWorking(charge.id)}
              onClose={() => setWorking(null)}
              onSaved={onSaved}
            />
          ))}
        </ul>
      </Reveal>
    </div>
  );
}

/**
 * `canRecord`: Purchasing, Finance or a Super Admin on an open IPAS. `editing` is the section inside the page's edit
 * form: the queue only reads there, since a new payment or charge is typed in the form under it.
 */
export default function PaymentQueue({ ipas, canRecord = false, on = {}, editing = false }) {
  const asks = paymentQueue(ipas);
  const reminders = notAskedYet(ipas);
  const canAct = canRecord && !editing;
  // One form open at a time: the id of the ask or the reminder it is under.
  const [working, setWorking] = useState(null);
  const heading = useRef(null);
  // The saved row is gone, and its button with it: the focus goes to the queue it left.
  const saved = () => {
    setWorking(null);
    heading.current?.focus({ preventScroll: true });
  };
  return (
    <div className="space-y-3" data-testid="payment-queue">
      {!editing && (
        <DetailGrid
          items={[
            { label: "P.I/QT Amount", value: <span className="font-mono tabular-nums">{ipas.piQtAmount === null || ipas.piQtAmount === undefined ? "—" : formatAmount(ipas.piQtAmount, ipas.currency)}</span> },
            { label: "Freight service", value: ipas.freightService?.label },
          ]}
        />
      )}
      <SectionHeader
        title={
          <span ref={heading} tabIndex={-1} className="outline-none">
            For payment · {asks.length}
          </span>
        }
        className="border-b-0 pb-2"
      >
        {canAct && (
          <>
            <Button size="sm" variant="outline" className="gap-1.5" disabled={accountStopped(ipas)} title={accountStopped(ipas) ? ACCOUNT_STOP_TEXT : undefined} onClick={() => on.addMoney("payments")}>
              <Plus size={14} />
              Add payment
            </Button>
            <Button size="sm" variant="outline" className="gap-1.5" onClick={() => on.addMoney("charges")}>
              <Plus size={14} />
              Add charge
            </Button>
          </>
        )}
      </SectionHeader>
      {canAct && accountStopped(ipas) && <p className="text-xs text-red-11">{ACCOUNT_STOP_TEXT}, so a payment can&apos;t be added.</p>}
      {asks.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing to pay right now.</p>
      ) : (
        <div className="@container">
          <ul className="divide-y divide-border overflow-hidden rounded-xl border border-mauve-5 bg-card" aria-label="For payment">
            {asks.map((ask) => (
              <AskRow
                key={ask.id}
                ask={ask}
                ipas={ipas}
                canAct={canAct}
                on={on}
                open={working === ask.id}
                onOpen={() => setWorking(ask.id)}
                onClose={() => setWorking(null)}
                onSaved={saved}
              />
            ))}
          </ul>
        </div>
      )}
      <NotAskedYet reminders={reminders} ipas={ipas} canAct={canAct} on={on} working={working} setWorking={setWorking} onSaved={saved} />
    </div>
  );
}
