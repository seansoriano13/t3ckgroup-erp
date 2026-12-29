import { useParams, useLocation, useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Store } from "lucide-react";

import ProtectedRoute from "@/components/ProtectedRoute";
import PropertyPills from "@/components/record/PropertyPills";
import { supplierKeys } from "@/components/supplier/supplierKeys";
import { Button } from "@/components/ui/button";
import PageLoading from "@/components/ui/PageLoading";
import PageShell from "@/components/ui/PageShell";
import QueryError from "@/components/ui/QueryError";
import RecordNotFound from "@/components/ui/RecordNotFound";
import { supplierService } from "@/services/supplierService";
import { accreditationSummary, deliverySummary, offersSummary, ordersSummary, problemsSummary } from "@/utils/supplierPage";
import SupplierAccreditation from "./_components/SupplierAccreditation";
import SupplierLinkedNames from "./_components/SupplierLinkedNames";
import { SupplierOffers, SupplierOrders, SupplierProblems } from "./_components/SupplierRecords";

// Past this the database's integer can't hold it, so it is no supplier.
const MAX_ID = 2147483647;

function SupplierPage() {
  const { odooSupplierId } = useParams();
  const id = /^\d+$/.test(odooSupplierId) && Number(odooSupplierId) <= MAX_ID ? Number(odooSupplierId) : null;
  const navigate = useNavigate();
  const { backTo, backPath } = useLocation().state ?? {};
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: supplierKeys.header(id),
    queryFn: () => supplierService.getHeader(id),
    enabled: id !== null,
  });
  const found = Boolean(data?.name);

  return (
    <PageShell
      title={data?.name ?? "Supplier"}
      description="Orders, offers, problems and accreditation for one Odoo supplier."
      action={
        backTo && (
          <Button variant="outline" onClick={() => navigate(backPath ?? -1)} className="gap-1.5">
            <ArrowLeft size={14} aria-hidden="true" />
            Back to {backTo}
          </Button>
        )
      }
    >
      {isLoading && <PageLoading label="the supplier" />}
      {isError && <QueryError title="The supplier could not be loaded." onRetry={refetch} />}
      {!isLoading && !isError && !found && (
        <RecordNotFound recordType="supplier" onBack={() => navigate(-1)} />
      )}
      {found && (
        <div className="space-y-8">
          <PropertyPills
            items={[
              { label: "Accreditation", value: accreditationSummary(data.accreditation) },
              { label: "Orders", value: ordersSummary(data.orders) },
              { label: "Delivery", value: deliverySummary(data.orders) },
              { label: "Offers", value: offersSummary(data.offers) },
              { label: "Problems", value: problemsSummary(data.problems) },
            ]}
          />
          {data.orders && <SupplierOrders supplierId={id} name={data.name} />}
          <SupplierProblems supplierId={id} name={data.name} />
          <SupplierOffers supplierId={id} name={data.name} />
          {(data.accreditation || data.applications.length > 0) && <SupplierAccreditation applications={data.applications} />}
          {data.linked_names.length > 0 && <SupplierLinkedNames names={data.linked_names} />}
        </div>
      )}
    </PageShell>
  );
}

export default function SupplierRoute() {
  return (
    <ProtectedRoute>
      <SupplierPage />
    </ProtectedRoute>
  );
}
