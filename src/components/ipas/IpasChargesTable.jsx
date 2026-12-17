// Section 3's Freight and charges as one bordered table (spec #699, ticket #709, layout M1), in the
// same chrome as the Payments table: Charge, Date, Amount and File, freight first, and a totals row
// "Spread over the lines". A blank charge is tinted amber and reads "Fill or remove"; it counts as zero in the
// Draft Landed Cost and keeps it a Draft (ADR 0060).
// One table, nothing nested in its rows.

import { CircleAlert, Paperclip, Pencil, Trash2 } from "lucide-react";

import { Button } from "../ui/button";
import { ExternalLink } from "../ui/external-link";
import LinerList from "../record/LinerList";
import WarningLine from "../ui/WarningLine";
import IpasAskTableRow from "./IpasAskTableRow";
import { AskLiners } from "./record/AskRows";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "../ui/table";
import { cn } from "@/lib/utils";
import { formatAmount } from "../../utils/ipas";
import { chargeAsks } from "../../utils/ipasPaymentAsk";
import { formatDay } from "../../utils/ipasPayments";
import { finiteNumber, isPhpCurrency, sumPesos } from "../../utils/landedCost";

const th = "border-b border-r border-mauve-5 bg-mauve-2 px-3 py-2 text-left text-label uppercase tracking-wider text-mauve-11 whitespace-nowrap last:border-r-0";
const td = "border-b border-r border-mauve-5 px-3 py-2.5 align-top text-[13px] leading-snug last:border-r-0";
const num = "text-right tabular-nums whitespace-nowrap";
const foot = "border-r border-mauve-5 bg-mauve-2 px-3 py-2.5 text-[13px] font-semibold last:border-r-0";
const blankRow = "hover:bg-transparent [&>td]:bg-amber-2";

const php = (value) => (value === null || value === undefined ? "—" : formatAmount(value, "PHP"));

const BILLED_NOTE = "billed by the supplier, inside the payments";
const freightLabel = (ipas) => `Freight${ipas.freightService?.label ? ` · ${ipas.freightService.label}` : ""}`;
const chargeDay = (charge) => (charge.charged_on ? formatDay(charge.charged_on) : "—");

/** An amber "Not typed" / "Fill or remove" in an Amount cell or liner. */
function AmountWarning({ children }) {
  return (
    <WarningLine className="inline-flex items-center gap-1">
      <CircleAlert size={12} aria-hidden="true" /> {children}
    </WarningLine>
  );
}

/** Freight's amount: "$470.00 × ₱59.32", or a warning while it is not typed. */
function FreightAmount({ freight }) {
  if (!freight) return <AmountWarning>Not typed</AmountWarning>;
  return (
    <>
      {formatAmount(freight.amount, freight.currency)}
      {freight.rate ? ` × ₱${freight.rate.toFixed(2)}` : ""}
    </>
  );
}

/** A charge's pesos, or a warning while it is blank. */
function ChargeAmount({ amount, charge }) {
  if (amount === null) return <AmountWarning>Fill or remove</AmountWarning>;
  // A charge typed in another currency shows it, like freight: "USD 100.00 × ₱58.50" over the pesos.
  if (charge?.currency && charge.amount_foreign && charge.rate) {
    return (
      <>
        <span className="block text-xs text-muted-foreground">
          {formatAmount(Number(charge.amount_foreign), charge.currency)} × ₱{Number(charge.rate).toFixed(2)}
        </span>
        {php(amount)}
      </>
    );
  }
  return php(amount);
}

function ChargeActions({ charge, onEdit, onRemove }) {
  const label = charge.kindLabel ?? "charge";
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      <Button variant="ghost" size="icon" aria-label={`Edit ${label}`} onClick={() => onEdit?.(charge)}>
        <Pencil />
      </Button>
      <Button variant="ghost" size="icon" className="text-muted-foreground hover:text-red-11" aria-label={`Remove ${label}`} onClick={() => onRemove?.(charge)}>
        <Trash2 />
      </Button>
    </span>
  );
}

function FileCell({ url, needed }) {
  if (url) {
    return (
      <ExternalLink href={url} className="inline-flex items-center gap-1 text-xs font-medium text-foreground underline underline-offset-2">
        <Paperclip size={12} aria-hidden="true" />
        View
      </ExternalLink>
    );
  }
  return <span className={cn("text-xs", needed ? "font-semibold text-amber-12" : "text-mauve-11")}>{needed ? "File needed" : "No file"}</span>;
}

/** How freight reads in its Amount cell: "$470.00 × ₱59.32", plus a note when the supplier billed it. */
function freightFigures(ipas) {
  const amount = finiteNumber(ipas.freight_amount);
  if (amount === null) return null;
  const currency = ipas.freight_currency || "PHP";
  const billed = Boolean(ipas.freight_billed_by_supplier);
  const rate = ipas.landedCost?.rate?.rate;
  const converts = !isPhpCurrency(currency) && currency.toUpperCase() === String(ipas.currency ?? "").toUpperCase() && rate;
  return { amount, currency, billed, rate: converts ? rate : null };
}

export default function IpasChargesTable({ ipas, canRecord = false, canAsk = false, onEditCharge, onRemoveCharge, onRecordAsk, onEditAsk, onWithdrawAsk }) {
  const charges = ipas.charges ?? [];
  const freight = freightFigures(ipas);
  const blanks = charges.filter((charge) => finiteNumber(charge.amount_php) === null).length;
  const chargesTotal = sumPesos(charges.map((charge) => finiteNumber(charge.amount_php) ?? 0));
  const freightPhp = ipas.landedCost?.totals?.freightPhp ?? 0;
  const bankCharges = ipas.paymentSummary?.chargeFeesPhp ?? 0;
  const asks = chargeAsks(ipas);
  // The grey "Not paid yet" rows count in the Draft Landed Cost (#1642), so they add to the total too. The figure is the
  // database's; with no figure yet (nothing paid on a foreign PO), only an ask in pesos can be added, as it is. Like
  // the database, that is every open Charge or Freight ask (a supplier ask never joins the pool).
  const poolAsks = (ipas.payment_asks ?? []).filter(
    (ask) => ask && !ask.closed_at && (ask.charge_kind_id || ["charge", "freight"].includes(ask.purpose)),
  );
  const totals = ipas.landedCost?.totals;
  const asksPhp = totals
    ? (totals.asksPhp ?? 0)
    : sumPesos(poolAsks.filter((ask) => isPhpCurrency(ask.currency)).map((ask) => finiteNumber(ask.amount) ?? 0));
  const spreadTotal = sumPesos([chargesTotal, freightPhp, asksPhp]);
  // The grey ask rows carry their own buttons for anyone who may write, even where the rows below are read-only.
  const showActions = canRecord || canAsk;

  return (
    <div className="space-y-2">
      {/* Phone: one liner per charge, amount on the right (#1380). */}
      <div className="sm:hidden" data-testid="ipas-charges-liners">
        {asks.length > 0 && (
          <div className="mb-2">
            <AskLiners asks={asks} currency={ipas.currency} canRecord={canAsk} onRecord={onRecordAsk} onEdit={onEditAsk} onWithdraw={onWithdrawAsk} />
          </div>
        )}
        <LinerList
          label="Freight and charges"
          rows={[
            {
              key: "freight",
              main: freightLabel(ipas),
              mainWrap: true,
              subWrap: true,
              sub: (
                <>
                  {freight?.billed && <span className="block">{BILLED_NOTE}</span>}
                  <FileCell url={ipas.freight_attachment_url} needed={false} />
                </>
              ),
              quantity: <FreightAmount freight={freight} />,
            },
            ...charges.map((charge) => {
              const amount = finiteNumber(charge.amount_php);
              const empty = amount === null;
              return {
                key: charge.id,
                main: charge.kindLabel ?? "—",
                mainWrap: true,
                subWrap: true,
                sub: (
                  <>
                    <span className="block">{chargeDay(charge)}</span>
                    <FileCell url={charge.attachment_url} needed={!empty} />
                  </>
                ),
                quantity: <ChargeAmount amount={amount} charge={charge} />,
                actions: canRecord ? <ChargeActions charge={charge} onEdit={onEditCharge} onRemove={onRemoveCharge} /> : undefined,
              };
            }),
          ]}
          total={{
            label: (
              <>
                <span className="font-semibold text-foreground">Spread over the lines</span> + bank charges {php(bankCharges)}
              </>
            ),
            value: php(spreadTotal),
          }}
        />
      </div>
      <div className="hidden overflow-x-auto border-t border-mauve-5 sm:block" data-testid="ipas-charges-table">
        <Table className="border-separate border-spacing-0">
          <TableHeader className="bg-transparent">
            <TableRow>
              <th className={th}>Charge</th>
              <th className={th}>Date</th>
              <th className={cn(th, "text-right")}>Amount</th>
              <th className={th}>File</th>
              {showActions && <th className={th}><span className="sr-only">Actions</span></th>}
            </TableRow>
          </TableHeader>
          <TableBody className="divide-y-0">
            {asks.map((ask) => (
              <IpasAskTableRow
                key={ask.id}
                ask={ask}
                currency={ipas.currency}
                canAct={canAsk}
                actionsColumn={showActions}
                testId="ipas-charge-ask-row"
                noteFallback="Asked for payment. Counted at the amount asked until the charge is recorded."
                onRecord={onRecordAsk}
                onEdit={onEditAsk}
                onWithdraw={onWithdrawAsk}
              />
            ))}
            <TableRow data-testid="ipas-freight-row" className={freight ? "hover:bg-transparent" : blankRow}>
              <TableCell className={td}>
                <div className="font-semibold">{freightLabel(ipas)}</div>
                {freight?.billed && <div className="text-xs text-mauve-11">{BILLED_NOTE}</div>}
              </TableCell>
              <TableCell className={td}>—</TableCell>
              <TableCell className={cn(td, num)}>
                <FreightAmount freight={freight} />
              </TableCell>
              <TableCell className={td}>
                <FileCell url={ipas.freight_attachment_url} needed={false} />
              </TableCell>
              {showActions && <TableCell className={td} />}
            </TableRow>
            {charges.map((charge) => {
              const amount = finiteNumber(charge.amount_php);
              const empty = amount === null;
              return (
                <TableRow key={charge.id} data-testid="ipas-charge-row" className={empty ? blankRow : "hover:bg-transparent"}>
                  <TableCell className={cn(td, "font-semibold")}>{charge.kindLabel ?? "—"}</TableCell>
                  <TableCell className={td}>{chargeDay(charge)}</TableCell>
                  <TableCell className={cn(td, num)}>
                    <ChargeAmount amount={amount} charge={charge} />
                  </TableCell>
                  <TableCell className={td}>
                    <FileCell url={charge.attachment_url} needed={!empty} />
                  </TableCell>
                  {showActions && (
                    <TableCell className={td}>
                      {canRecord && <ChargeActions charge={charge} onEdit={onEditCharge} onRemove={onRemoveCharge} />}
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
          <tfoot>
            <tr>
              <td className={foot}>Spread over the lines</td>
              <td className={foot} />
              <td className={cn(foot, num)}>{php(spreadTotal)}</td>
              <td className={cn(foot, "font-normal text-mauve-11")}>+ bank charges {php(bankCharges)}</td>
              {showActions && <td className={foot} />}
            </tr>
          </tfoot>
        </Table>
      </div>
      {blanks > 0 && (
        <p role="status" data-testid="ipas-charges-blank-note" className="flex items-start gap-2 text-xs text-amber-11">
          <CircleAlert size={14} className="mt-px shrink-0" aria-hidden="true" />
          <span>
            {blanks} {blanks === 1 ? "charge is" : "charges are"} blank and {blanks === 1 ? "counts" : "count"} as zero in the Draft Landed Cost. Fill{" "}
            {blanks === 1 ? "it" : "each"} in or remove it before Landed Cost can be Final.
          </span>
        </p>
      )}
    </div>
  );
}
