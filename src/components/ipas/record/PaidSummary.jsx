// What is already paid on the IPAS, at the top of 3 · Costs (ADR 0063): the product payments and the charges, each
// group with its total, then the total of both. Nothing is added here; a payment or charge starts in 2 · Payments.

import { ArrowUpRight, Paperclip, Pencil, Trash2 } from "lucide-react";

import StatusBadge from "@/components/StatusBadge";
import LinerList from "@/components/record/LinerList";
import SectionHeader from "@/components/ui/SectionHeader";
import { Button } from "@/components/ui/button";
import { ExternalLink } from "@/components/ui/external-link";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { formatAmount } from "@/utils/ipas";
import { askCurrency, askWhat } from "@/utils/ipasPaymentAsk";
import { paymentQueue } from "@/utils/ipasPaymentQueue";
import { formatDay } from "@/utils/ipasPayments";
import { paidRows, paidTotal } from "./paidRows";

const th = "border-b border-r border-mauve-5 bg-mauve-2 px-2.5 py-2 text-left text-label uppercase tracking-wider text-mauve-11 whitespace-nowrap last:border-r-0";
const td = "border-b border-r border-mauve-5 px-2.5 py-2.5 align-top text-[13px] leading-snug last:border-r-0";
const num = "text-right tabular-nums whitespace-nowrap";
const group = "border-b border-mauve-5 bg-mauve-2 px-2.5 py-2 text-[13px] font-semibold";
const php = (value) => (value === null || value === undefined ? "—" : formatAmount(value, "PHP"));

function Files({ row }) {
  if (row.files.length === 0) return row.type === "freight" ? <span className="text-xs text-mauve-11">No file</span> : <StatusBadge theme="amber" label="Missing" />;
  return (
    <span className="flex flex-col gap-1">
      {row.files.map((url, index) => (
        <ExternalLink key={url} href={url} className="inline-flex items-center gap-1 text-xs font-medium text-foreground underline underline-offset-2">
          <Paperclip size={12} aria-hidden="true" />
          {row.files.length > 1 ? `View ${index + 1}` : "View"}
        </ExternalLink>
      ))}
    </span>
  );
}

function RowActions({ row, on }) {
  if (row.type === "freight") return null;
  const name = row.date ? `${row.name}, ${formatDay(row.date)}` : row.name;
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      <Button variant="ghost" size="icon-xs" title="Edit" aria-label={`Edit ${name}`} onClick={() => on.editPaid(row.key)}>
        <Pencil />
      </Button>
      <Button
        variant="ghost"
        size="icon-xs"
        title="Remove"
        className="text-muted-foreground hover:text-red-11"
        aria-label={`Remove ${name}`}
        onClick={() => (row.type === "payment" ? on.removePayment(row.raw) : on.removeCharge(row.raw))}
      >
        <Trash2 />
      </Button>
    </span>
  );
}

const beforeApproval = <StatusBadge theme="amber" label="Paid before approval" />;

function PaidRow({ row, canRecord, on }) {
  return (
    <TableRow data-testid={row.type === "payment" ? "ipas-payment-row" : "ipas-charge-row"} className="hover:bg-transparent">
      <TableCell className={cn(td, "min-w-36")}>
        <div className="font-semibold">{row.name}</div>
        {row.note && <div className="text-xs text-mauve-11">{row.note}</div>}
        {row.beforeApproval && beforeApproval}
      </TableCell>
      <TableCell className={td}>
        <div className="whitespace-nowrap">{row.date ? formatDay(row.date) : "—"}</div>
        {row.method && <div className="text-xs text-mauve-11">{row.method}</div>}
        {row.checkNo && <div className="text-xs text-mauve-11">Check No. {row.checkNo}</div>}
      </TableCell>
      <TableCell className={cn(td, num)}>
        {row.amount}
        {row.rate && <div className="text-xs text-mauve-11">× ₱{row.rate.toFixed(2)}</div>}
      </TableCell>
      <TableCell className={cn(td, num)}>{row.pesos === null ? <span className="text-amber-11">Not in yet</span> : php(row.pesos)}</TableCell>
      <TableCell className={cn(td, num)} title={row.feeParts.join("\n") || undefined}>
        {row.fees ? php(row.fees) : "—"}
      </TableCell>
      <TableCell className={cn(td, num, "font-semibold")}>{php(row.total)}</TableCell>
      <TableCell className={td}>
        <Files row={row} />
      </TableCell>
      {canRecord && (
        <TableCell className={td}>
          <RowActions row={row} on={on} />
        </TableCell>
      )}
    </TableRow>
  );
}

function Group({ title, rows, empty, canRecord, on }) {
  return (
    <TableBody className="divide-y-0" aria-label={title}>
      <TableRow className="hover:bg-transparent">
        <TableCell className={group} colSpan={5}>
          {title} <span className="font-normal text-mauve-11">· {rows.length}</span>
        </TableCell>
        <TableCell className={cn(group, num)}>{php(paidTotal(rows))}</TableCell>
        <TableCell className={group} colSpan={canRecord ? 2 : 1} />
      </TableRow>
      {rows.length === 0 && (
        <TableRow className="hover:bg-transparent">
          <TableCell className={cn(td, "text-muted-foreground")} colSpan={canRecord ? 8 : 7}>
            {empty}
          </TableCell>
        </TableRow>
      )}
      {rows.map((row) => (
        <PaidRow key={row.key} row={row} canRecord={canRecord} on={on} />
      ))}
    </TableBody>
  );
}

/** One paid row on a phone: its name, its total in pesos, and the rest under it. */
const linerOf = (row, canRecord, on) => ({
  key: row.key,
  main: row.name,
  mainWrap: true,
  subWrap: true,
  quantity: row.total === null ? "Pesos not in yet" : php(row.total),
  sub: (
    <>
      <span className="block">
        {row.date ? formatDay(row.date) : "—"}
        {row.method ? ` · ${row.method}` : ""}
        {row.checkNo ? ` · Check No. ${row.checkNo}` : ""}
      </span>
      {(row.rate || row.total === null) && <span className="block">{`${row.amount}${row.rate ? ` × ₱${row.rate.toFixed(2)}` : ""}`}</span>}
      {row.fees > 0 && <span className="block">With bank fees of {php(row.fees)}</span>}
      {row.note && <span className="block">{row.note}</span>}
      {row.beforeApproval && beforeApproval}
      <span className="mt-0.5 block">
        <Files row={row} />
      </span>
    </>
  ),
  actions: canRecord ? <RowActions row={row} on={on} /> : undefined,
});

/** The asks still waiting, named in one line with the way to them: the Draft Landed Cost under it counts them. */
function StillToPay({ ipas, on }) {
  const asks = paymentQueue(ipas);
  if (asks.length === 0) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-[13px] text-muted-foreground" data-testid="still-to-pay">
      <span>Not paid yet: {asks.map((ask) => `${askWhat(ask)} ${formatAmount(Number(ask.amount), askCurrency(ask, ipas.currency))}`).join(", ")}</span>
      <Button type="button" variant="link" className="h-auto gap-1 p-0 text-[13px] font-medium text-foreground" onClick={() => on.showSection("payments")}>
        2 · Payments
        <ArrowUpRight size={12} aria-hidden="true" />
      </Button>
    </p>
  );
}

export default function PaidSummary({ ipas, canRecord = false, on = {} }) {
  const { product, charges } = paidRows(ipas);
  const count = product.length + charges.length;
  const total = php(paidTotal([...product, ...charges]));
  return (
    <div className="space-y-3">
      <SectionHeader title={`Paid · ${count}`} className="border-b-0 pb-2" />
      {count === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing is paid yet.</p>
      ) : (
        <>
          <div className="sm:hidden" data-testid="paid-summary-liners">
            <LinerList
              label="Paid"
              groups={[
                { key: "product", title: "Product", count: product.length, rows: product.map((row) => linerOf(row, canRecord, on)) },
                { key: "charges", title: "Charges", count: charges.length, rows: charges.map((row) => linerOf(row, canRecord, on)) },
              ]}
              total={{ label: "Total paid", value: total }}
            />
          </div>
          <div className="hidden overflow-x-auto rounded-xl border border-mauve-5 bg-card sm:block" data-testid="paid-summary">
            <Table className="border-separate border-spacing-0">
              <TableHeader className="bg-transparent">
                <TableRow>
                  <th className={th}>Paid for</th>
                  <th className={th}>Date and method</th>
                  <th className={cn(th, "text-right")}>Amount</th>
                  <th className={cn(th, "text-right")}>In pesos</th>
                  <th className={cn(th, "text-right")}>Bank fees</th>
                  <th className={cn(th, "text-right")}>Total</th>
                  <th className={th}>Proof</th>
                  {canRecord && (
                    <th className={th}>
                      <span className="sr-only">Actions</span>
                    </th>
                  )}
                </TableRow>
              </TableHeader>
              <Group title="Product" rows={product} canRecord={canRecord} on={on} empty="Nothing paid to the supplier yet." />
              <Group title="Charges" rows={charges} canRecord={canRecord} on={on} empty="No charges paid yet." />
              <tfoot>
                <tr>
                  <td className="bg-mauve-2 px-2.5 py-2.5 text-[13px] font-semibold" colSpan={5}>
                    Total paid
                  </td>
                  <td className={cn("bg-mauve-2 px-2.5 py-2.5 text-[13px] font-semibold", num)} data-testid="paid-total">
                    {total}
                  </td>
                  <td className="bg-mauve-2" colSpan={canRecord ? 2 : 1} />
                </tr>
              </tfoot>
            </Table>
          </div>
        </>
      )}
      <StillToPay ipas={ipas} on={on} />
    </div>
  );
}
