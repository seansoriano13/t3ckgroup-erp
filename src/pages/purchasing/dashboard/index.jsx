import { useRequestInGlobalWindow } from "@/hooks/useRequestInGlobalWindow";
import { Navigate, useNavigate, useSearchParams } from "react-router";

import PageLoading from "../../../components/ui/PageLoading";
import TabGroup from "../../../components/ui/TabGroup";
import { useAuth } from "../../../context/AuthContext";
import { useRecordParam } from "../../../hooks/useRecordParam";
import { canReadSorRegister, getPermissionContext } from "../../../utils/permissions";
import { linkFor } from "../../../utils/purchasingDashboard";
import PaidNotHere from "./_components/PaidNotHere";
import TotalNeeded from "./_components/TotalNeeded";
import Tracker from "./_components/Tracker";
import { useTrackerFilters } from "./_components/useTrackerFilters";

/** The Dashboard's views, kept in the address as `?view=`; the first is the default and is not written. */
const VIEWS = [
  { value: "tracker", label: "By project" },
  { value: "paid-not-here", label: "Paid but not here" },
  { value: "total-needed", label: "Total needed" },
];

/**
 * The Purchasing Dashboard: one tracker of every SOR's buying, from the first
 * Requested Item to the filed IPAS, with the next move and who owes it. It
 * replaces the Projects, What needs doing and Register tabs, which read the
 * same work three ways. A SOR opens in a slide-over (`?sor=`); a Purchase
 * Request picked from it opens here (`?request=`, like the Purchase Requests
 * list); every other record opens the place that owns it. The old
 * `/purchasing/order-monitoring` redirects here, and a leftover `?tab=` is ignored.
 * Paid but not here (#2005) and Total needed (#2006) are views beside the tracker.
 */
function PurchasingDashboard({ canOpenSor }) {
  const navigate = useNavigate();
  const filters = useTrackerFilters();
  const { recordId, open } = useRecordParam("request");
  useRequestInGlobalWindow(recordId);

  const [params, setParams] = useSearchParams();
  const view = VIEWS.some((v) => v.value === params.get("view")) ? params.get("view") : VIEWS[0].value;
  // A view starts clean: the other view's open record does not follow it.
  const showView = (next) => setParams(next === VIEWS[0].value ? {} : { view: next });
  const tabs = <TabGroup variant="underline" size="md" label="View" tabs={VIEWS} activeTab={view} onChange={showView} />;

  const openRow = (row) => {
    if (row.target_kind === "purchase_request") {
      open(row.target_id);
      return;
    }
    const link = linkFor(row);
    navigate(link.to);
  };
  // An order that names a Transmittal opens that slip (#588); every other order opens its IPAS.
  const openOrder = (order) =>
    navigate(order.next?.slip?.id ? `/purchasing/transmittals/${order.next.slip.id}` : `/purchasing/ipas/${order.id}`);
  // A SOR opens on the SOR Register; a Direct request has no SOR, so it opens its request.
  const openSor = (sor) => {
    if (sor.oppId) navigate(`/sors?open=sor:${sor.oppId}`);
    else if (sor.rows[0]) openRow(sor.rows[0]);
  };

  if (view === "paid-not-here") return <PaidNotHere tabs={tabs} />;
  if (view === "total-needed") return <TotalNeeded tabs={tabs} onOpenRequest={open} />;
  return (
    <Tracker filters={filters} handlers={{ onOpenRow: openRow, onOpenOrder: openOrder, onOpenSor: openSor, canOpenSor }} suspended={Boolean(recordId)} tabs={tabs} />
  );
}

/** Purchasing access, Finance access or a Super Admin; everyone else is sent home. */
export default function PurchasingDashboardPage() {
  const { user, isAuthLoading } = useAuth();
  if (isAuthLoading) return <PageLoading label="Purchasing Dashboard" />;
  const ctx = getPermissionContext(user);
  if (!user || !(ctx.isSuperAdmin || ctx.canViewPurchasing || ctx.canViewFinance)) {
    return <Navigate to="/" replace />;
  }
  // View only on Purchasing or Finance follows the buying here; the SOR itself needs its own access (#1849).
  const canOpenSor = ctx.isSuperAdmin || ctx.hasPurchasingFlow || ctx.hasFinanceFlow || canReadSorRegister(ctx);
  return <PurchasingDashboard canOpenSor={canOpenSor} />;
}
