import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ShoppingCart } from "lucide-react";
import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import ProtectedRoute, { NoAccess } from "../../../components/ProtectedRoute";
import { approvalQueueKey } from "../../../components/purchase-request/queryKeys";
import { openPurchaseRequest } from "../../../components/sor/modal/useSorPurchaseRequest";
import { purchaseRequestService } from "../../../services/purchaseRequestService";
import { purchaseRequestToItem } from "../../../utils/approvalItems.js";
import { APPROVAL_QUEUES, useApprovalRoles } from "../_components/useApprovalQueues";
import { ApprovalCenterLayout } from "../_components/ApprovalCenterLayout";
import { ApprovalToolbar } from "../_components/ApprovalToolbar";
import { ApprovalTable } from "../_components/ApprovalTable";

const QUEUE = APPROVAL_QUEUES.find((q) => q.key === "purchaseRequests");

/**
 * Purchase Requests (#1495, spec #1493) in the Approval Center: every request waiting for approval,
 * for the people on the Request approver list. Copied from the Transmittal Check by tab. The list is
 * live: a request on a Lost deal drops out and returns when the deal is reopened. Opening a row opens
 * the request window, where the approver answers.
 */
export default function PurchaseRequestApprovalsPage() {
  return (
    <ProtectedRoute>
      <PurchaseRequestApprovals />
    </ProtectedRoute>
  );
}

function PurchaseRequestApprovals() {
  const { user, isRequestApprover } = useApprovalRoles();
  const [search, setSearch] = useState("");

  const requestsQuery = useQuery({
    queryKey: [...approvalQueueKey, user?.id],
    queryFn: () => purchaseRequestService.listApprovalQueue(),
    enabled: !!user?.id && isRequestApprover,
    staleTime: 0,
  });

  const all = useMemo(() => (requestsQuery.data || []).map((row) => purchaseRequestToItem(row)), [requestsQuery.data]);
  const needle = search.trim().toLowerCase();
  const items = all.filter(
    (i) =>
      !needle ||
      [i.ref, i.title, i.typeLabel, i.person.name].some((f) => (f || "").toLowerCase().includes(needle)),
  );

  if (!isRequestApprover) return <NoAccess needs="a place on the Purchase Request approver list" grantedBy="a Super Admin" />;

  if (requestsQuery.isError) {
    return <QueryError className="m-6" title="Purchase Requests could not be loaded." onRetry={requestsQuery.refetch} />;
  }
  if (requestsQuery.isLoading) return <PageLoading label="Purchase Requests" />;

  return (
    <ApprovalCenterLayout
      toolbar={
        <ApprovalToolbar
          views={[{ value: "ALL", label: "Waiting for approval", icon: QUEUE.icon, badge: all.length || undefined }]}
          view="ALL"
          onViewChange={() => {}}
          people={[]}
          person="ALL"
          onPersonChange={() => {}}
          personLabel="Opened by"
          search={search}
          onSearchChange={setSearch}
        />
      }
    >
      <ApprovalTable
        items={items}
        filtered={all.length > 0}
        onClearFilters={() => setSearch("")}
        queueIcon={ShoppingCart}
        personLabel="Opened by"
        onOpen={(item) => openPurchaseRequest(item.id)}
        searchTerm={search}
        empty={{
          title: "No Purchase Request is waiting for approval",
          description: "Requests that are opened show up here until an approver answers them.",
        }}
      />
    </ApprovalCenterLayout>
  );
}
