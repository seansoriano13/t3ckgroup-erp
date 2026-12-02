import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import MarketplaceBreakdown from "./MarketplaceBreakdown";
import OrdersByMonth from "./OrdersByMonth";
import { RetailOrderTable } from "./RetailOrderRow";

const order = {
  id: "o1",
  odoo_so_number: "S00001",
  marketplace: "Shopee",
  marketplace_order_id: "MP-1",
  buyer_name: "Buyer",
  ordered_at: "2026-11-02T00:00:00Z",
  amount: 1000,
  marketplace_fee: 100,
  order_income: 900,
};

describe("Retail UI sweep (#1409)", () => {
  it("stacks the Marketplace breakdown into cards on a phone, Marketplace as the title", () => {
    render(<MarketplaceBreakdown orders={[order]} />);
    const table = screen.getByRole("table", { name: "Marketplace breakdown" });
    expect(table.className).toContain("max-md:block");
    expect(screen.getByRole("columnheader", { name: "Marketplace" })).toHaveAttribute("data-phone", "title");
  });

  it("gives the order table the stacked phone cards and the edge fade wrapper", () => {
    const { container } = render(<RetailOrderTable orders={[order]} />);
    const table = screen.getByRole("table");
    expect(table.className).toContain("max-md:block");
    expect(container.querySelector('[data-slot="table-container"]').parentElement).toHaveClass("relative");
  });

  it("shows the Marketplace name in Orders by month as the shared badge", () => {
    render(
      <OrdersByMonth
        groups={[{ id: "g1", month: "November 2026", marketplace: "Shopee", total: 900, orders: [order] }]}
        empty={{ title: "None", description: "" }}
        arrivals={new Set()}
        searching={false}
      />,
    );
    const badge = screen.getByText("Shopee");
    expect(badge).toHaveClass("rounded-full", "uppercase", "border-mauve-5");
  });
});
