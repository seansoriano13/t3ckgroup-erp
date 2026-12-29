import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useIsFetching, useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "react-router";
import { PackageCheck, Scale, TriangleAlert } from "lucide-react";

import LinerList from "@/components/record/LinerList";
import { supplierKeys } from "@/components/supplier/supplierKeys";
import QueryError from "@/components/ui/QueryError";
import SectionHeader from "@/components/ui/SectionHeader";
import Spinner from "@/components/ui/Spinner";
import { TablePager } from "@/components/ui/TablePager";
import { IPAS_STATUS_LABELS } from "@/constants/ipas";
import { supplierService } from "@/services/supplierService";
import { canvassHref } from "@/utils/canvassList";
import { formatAmount } from "@/utils/canvassGrid";
import { formatDateOnly, formatDateWith } from "@/utils/formatDate";
import { inLastTwelveMonths, PROBLEM_KINDS, promisedTook } from "@/utils/supplierPage";

const LINK = "underline decoration-border underline-offset-2 hover:decoration-foreground";

/** A link from a supplier's page to a record, which names the supplier as the way back. */
function RecordLink({ to, from, children }) {
  return (
    <Link to={to} state={{ backTo: from }} className={LINK}>
      {children}
    </Link>
  );
}

/** One section of the page, read a page at a time. */
function PagedSection({ ref, icon: Icon, title, description, noun, empty, queryKey, read, rowOf }) {
  const [paging, setPaging] = useState({ page: 1, pageSize: 10 });
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: queryKey(paging),
    queryFn: () => read(paging),
    placeholderData: keepPreviousData,
  });
  const total = data?.[0]?.total_count ?? 0;

  return (
    <section ref={ref} className="scroll-mt-4 space-y-3" aria-label={title}>
      <SectionHeader
        title={
          <>
            <Icon size={16} aria-hidden="true" className="text-muted-foreground" />
            {title}
            {total > 0 && <span className="font-normal tabular-nums text-muted-foreground">{total}</span>}
          </>
        }
        description={description}
      />
      {isLoading ? (
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      ) : isError ? (
        <QueryError title={`The ${noun} could not be loaded.`} onRetry={refetch} />
      ) : (
        <>
          <LinerList label={title} rows={data.map(rowOf)} empty={empty} />
          {total > 10 && (
            <TablePager
              className="border-t-0 px-0"
              total={total}
              page={paging.page}
              pageSize={paging.pageSize}
              totalPages={Math.ceil(total / paging.pageSize)}
              setPage={(page) => setPaging((p) => ({ ...p, page }))}
              setPageSize={(pageSize) => setPaging({ page: 1, pageSize })}
              noun={noun}
            />
          )}
        </>
      )}
    </section>
  );
}

export function SupplierOrders({ supplierId, name }) {
  return (
    <PagedSection
      icon={PackageCheck}
      title="Orders"
      noun="orders"
      description="Days are counted from the order to the delivery."
      empty="No IPAS order from this supplier yet."
      queryKey={(paging) => supplierKeys.orders(supplierId, paging)}
      read={(paging) => supplierService.getOrders(supplierId, paging)}
      rowOf={(o) => ({
        key: o.ipas_id,
        testId: "supplier-order",
        main: (
          <RecordLink to={`/purchasing/ipas/${o.ipas_id}`} from={name}>
            {o.ipas_number}
          </RecordLink>
        ),
        sub: [
          `PO ${o.po_number}`,
          o.order_day ? `Ordered ${formatDateOnly(o.order_day)}` : "No order day",
          o.delivery_day && `Delivered ${formatDateOnly(o.delivery_day)}`,
          o.on_hold ? "On hold" : IPAS_STATUS_LABELS[o.status],
        ]
          .filter(Boolean)
          .join(" · "),
        subWrap: true,
        quantity: promisedTook(o),
        badge:
          o.took_days != null && o.promised_days != null && o.took_days > o.promised_days
            ? { label: "Late", theme: "red" }
            : { label: o.done ? "Done" : "Open", theme: o.done ? "green" : "blue" },
        metaBelow: true,
      })}
    />
  );
}

export function SupplierProblems({ supplierId, name }) {
  // The Canvass's warning (#1997) opens the page at this list, once everything above it has its rows.
  const wanted = useLocation().hash === "#problems";
  const busy = useIsFetching({ queryKey: supplierKeys.supplier(supplierId) });
  const ref = useRef(null);
  const shown = useRef(false);
  useEffect(() => {
    if (!wanted || busy || shown.current) return;
    shown.current = true;
    ref.current?.scrollIntoView?.({ block: "start" });
  }, [wanted, busy]);

  return (
    <PagedSection
      ref={ref}
      icon={TriangleAlert}
      title="Problems"
      noun="problems"
      description="Damaged or short items on Transmittals, and orders later than promised. All time, newest first; a Canvass counts those marked Last 12 months."
      empty="No problems found."
      queryKey={(paging) => supplierKeys.problems(supplierId, paging)}
      read={(paging) => supplierService.getProblems(supplierId, paging)}
      rowOf={(p) => {
        const kind = PROBLEM_KINDS[p.kind];
        const to = p.record_type === "ipas" ? `/purchasing/ipas/${p.record_id}` : `/purchasing/transmittals/${p.record_id}`;
        return {
          key: `${p.kind}-${p.record_id}-${p.item}-${p.quantity}-${p.detail}`,
          testId: "supplier-problem",
          main: p.kind === "late" ? `Late delivery, PO ${p.item}` : p.item,
          mainWrap: true,
          sub: (
            <>
              <RecordLink to={to} from={name}>
                {p.reference}
              </RecordLink>
              {[formatDateOnly(p.happened_on), p.detail].filter(Boolean).map((part) => ` · ${part}`)}
              {inLastTwelveMonths(p.happened_on) && <span className="font-semibold text-foreground"> · Last 12 months</span>}
            </>
          ),
          subWrap: true,
          quantity: kind.amount(Number(p.quantity)),
          badge: { label: kind.label, theme: kind.theme },
          metaBelow: true,
        };
      }}
    />
  );
}

export function SupplierOffers({ supplierId, name }) {
  return (
    <PagedSection
      icon={Scale}
      title="Offers"
      noun="offers"
      description="What they quoted on Canvasses you can open, newest first."
      empty="No offer from this supplier that you can open."
      queryKey={(paging) => supplierKeys.offers(supplierId, paging)}
      read={(paging) => supplierService.getOffers(supplierId, paging)}
      rowOf={(o) => ({
        key: o.quote_id,
        testId: "supplier-offer",
        main: o.brand ? `${o.item_name} (${o.brand})` : o.item_name,
        mainWrap: true,
        sub: (
          <>
            <RecordLink to={canvassHref({ requestId: o.request_id })} from={name}>
              {o.canvass_number}
            </RecordLink>
            {` · ${o.request_label} · ${formatDateWith(o.offered_at, { month: "short", day: "numeric", year: "numeric" })} · Typed as ${o.typed_name}`}
          </>
        ),
        subWrap: true,
        quantity: o.price_hidden ? "Price not shown" : o.unit_price == null ? "No price" : formatAmount(o.unit_price, o.currency),
        badge: o.won ? { label: "Won", theme: "green" } : { label: "Not picked", theme: "mauve" },
        metaBelow: true,
      })}
    />
  );
}
