import { ArrowUpRight, Package } from "lucide-react";
import { ExternalLink } from "../ui/external-link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import IncomeBadge from "./IncomeBadge";
import { ARRIVAL_HIGHLIGHT_CLASS } from "../../hooks/useRetailArrivals";
import { formatPHP } from "../../constants/sor";
import { orderLines } from "../../utils/retailReport";
import { odooSaleOrderUrl } from "../../utils/odooLinks";
import { BLANK, formatDateOrDash, formatPHPOrDash, formatQuantity } from "../../utils/retailFormat";

/** The products on an order: quantity, name and price each, or "No product yet". */
function OrderProducts({ order }) {
  const lines = orderLines(order);
  if (lines.length === 0) return <span className="text-muted-foreground">No product yet</span>;
  return (
    <ul className="space-y-0.5">
      {lines.map((line) => (
        <li key={line.odoo_line_id}>
          <span className="font-semibold tabular-nums">{formatQuantity(line.quantity)} ×</span> {line.product_name}
          <span className="whitespace-nowrap text-muted-foreground"> at {formatPHP(line.unit_price)}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * One Retail Order's cells. The report's month groups and the chase list show
 * the same order the same way; they differ only in an extra column each:
 * `salesperson` (the report) and `odoo` (the chase list, a link to fix the
 * Income Note). Pass `arrivals` (the set from `useRetailArrivals`) to flash the
 * row while the order is new.
 */
export default function RetailOrderRow({ order, salesperson = false, odoo = false, arrivals, note }) {
  const odooUrl = odoo ? odooSaleOrderUrl(order.odoo_so_id) : null;
  return (
    <TableRow
      data-arrived={arrivals?.has(order.id) || undefined}
      className={cn("border-t border-border/50", arrivals && ARRIVAL_HIGHLIGHT_CLASS)}
    >
      <TableCell className="flex items-center gap-1.5 py-1.5 font-mono font-bold text-foreground">
        <Package size={11} className="shrink-0 text-muted-foreground" />
        {order.odoo_so_number}
      </TableCell>
      {/* No label: on a phone the products keep their own line, outside the card's three "Label value" lines. */}
      <TableCell label="" className="py-1.5 text-foreground md:min-w-48">
        <OrderProducts order={order} />
      </TableCell>
      <TableCell label="Order ID" className="py-1.5 font-mono text-foreground max-md:flex-wrap max-md:break-all">
        {order.marketplace_order_id || BLANK}
        {note && <span className="block font-sans text-xs text-muted-foreground max-md:basis-full max-md:break-normal">{note}</span>}
      </TableCell>
      <TableCell className="py-1.5 text-foreground">{order.buyer_name || BLANK}</TableCell>
      {salesperson && (
        <TableCell className="py-1.5 text-foreground">{order.odoo_salesperson_name || BLANK}</TableCell>
      )}
      <TableCell className="py-1.5 text-muted-foreground">{formatDateOrDash(order.ordered_at)}</TableCell>
      <TableCell className="py-1.5 text-right font-semibold text-foreground">
        {formatPHP(order.amount)}
      </TableCell>
      <TableCell className="py-1.5 text-right text-foreground">{formatPHPOrDash(order.marketplace_fee)}</TableCell>
      <TableCell className="py-1.5 text-right font-semibold text-foreground">
        {formatPHPOrDash(order.order_income)}
      </TableCell>
      <TableCell className="py-1.5">
        <IncomeBadge order={order} />
      </TableCell>
      {odoo && (
        <TableCell className="py-1.5">
          {odooUrl ? (
            <ExternalLink
              href={odooUrl}
              className="inline-flex items-center gap-0.5 whitespace-nowrap font-semibold text-foreground underline-offset-2 hover:underline"
            >
              Open in Odoo
              <span className="sr-only"> {order.odoo_so_number}</span>
              <ArrowUpRight aria-hidden size={12} />
            </ExternalLink>
          ) : (
            BLANK
          )}
        </TableCell>
      )}
    </TableRow>
  );
}

/** The orders as a table: header plus a `RetailOrderRow` each. Same flags as the row. */
export function RetailOrderTable({ orders, salesperson = false, odoo = false, arrivals, notes }) {
  return (
    <Table stackOnPhone scrollCue>
      <TableHeader>
        <TableRow>
          <TableHead className="py-1.5" phone="title">Reference</TableHead>
          <TableHead className="py-1.5">Products</TableHead>
          <TableHead className="py-1.5">Marketplace Order ID</TableHead>
          <TableHead className="py-1.5" phone={odoo ? "hide" : "meta"}>Buyer</TableHead>
          {salesperson && <TableHead className="py-1.5" phone="hide">Salesperson</TableHead>}
          <TableHead className="py-1.5" phone="hide">Date</TableHead>
          <TableHead className="py-1.5 text-right" phone={odoo ? "meta" : "hide"}>Order Amount</TableHead>
          <TableHead className="py-1.5 text-right" phone="hide">Marketplace Fee</TableHead>
          <TableHead className="py-1.5 text-right" phone={odoo ? "hide" : "meta"}>Order Income</TableHead>
          <TableHead className="py-1.5" phone="badge">Income</TableHead>
          {odoo && <TableHead className="py-1.5">Odoo</TableHead>}
        </TableRow>
      </TableHeader>
      <TableBody>
        {orders.map((order) => (
          <RetailOrderRow key={order.id} order={order} salesperson={salesperson} odoo={odoo} arrivals={arrivals} note={notes?.get(order.id)} />
        ))}
      </TableBody>
    </Table>
  );
}
