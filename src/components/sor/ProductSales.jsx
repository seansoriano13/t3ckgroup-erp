import { useMemo } from "react";
import { ShoppingBag } from "lucide-react";
import EmptyState from "../ui/EmptyState";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatPHP } from "../../constants/sor";
import { productSales } from "../../utils/retailReport";
import { formatCount, formatQuantity } from "../../utils/retailFormat";

/**
 * What sells: one row per product, most sold first, with how many each
 * Storefront sold. Takes the orders the rest of the Retail report is showing
 * (range and filters already applied); the maths is `productSales`.
 */
export default function ProductSales({ orders, empty }) {
  const { products, withoutProduct } = useMemo(() => productSales(orders), [orders]);

  return (
    <div>
      <h3 className="mb-3 text-sm font-semibold text-foreground">Products sold</h3>
      <div className={products.length === 0 ? undefined : "overflow-hidden rounded-xl border border-border bg-card"}>
        {products.length === 0 ? (
          <EmptyState
            icon={ShoppingBag}
            title={orders.length === 0 ? empty.title : "No product yet"}
            description={orders.length === 0 ? empty.description : "These orders' products have not been read from Odoo."}
            className="py-4"
          />
        ) : (
          <Table scrollCue stackOnPhone aria-label="Products sold">
            <TableHeader>
              <TableRow>
                <TableHead className="py-1.5" phone="title">Product</TableHead>
                <TableHead className="py-1.5 text-right" phone="badge">Quantity</TableHead>
                <TableHead className="py-1.5">Shops</TableHead>
                <TableHead className="py-1.5 text-right">Orders</TableHead>
                <TableHead className="py-1.5 text-right">Sales</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {products.map((product) => (
                <TableRow key={product.key}>
                  <TableCell className="py-1.5 font-bold text-foreground">
                    {/* Two lines on a phone, where a title would otherwise be cut after one. */}
                    <span className="line-clamp-2">{product.name}</span>
                  </TableCell>
                  <TableCell className="py-1.5 text-right font-semibold tabular-nums text-foreground">
                    {formatQuantity(product.quantity)}
                  </TableCell>
                  <TableCell className="py-1.5 text-foreground">
                    <ul>
                      {product.shops.map((shop) => (
                        <li key={shop.name}>
                          {shop.name} <span className="font-semibold tabular-nums">{formatQuantity(shop.quantity)}</span>
                        </li>
                      ))}
                    </ul>
                  </TableCell>
                  <TableCell className="py-1.5 text-right tabular-nums text-foreground">
                    {formatCount(product.orderCount)}
                  </TableCell>
                  <TableCell className="py-1.5 text-right tabular-nums text-foreground">{formatPHP(product.sales)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
      {withoutProduct > 0 && products.length > 0 && (
        <p className="mt-2 text-xs text-muted-foreground">
          Not counted here: {formatCount(withoutProduct)} {withoutProduct === 1 ? "order" : "orders"} with no product yet.
        </p>
      )}
    </div>
  );
}
