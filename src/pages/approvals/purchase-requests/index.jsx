import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, Clock, Layers, X } from "lucide-react";
import toast from "react-hot-toast";
import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/Tooltip";
import { APPROVAL_STATE } from "@/constants/purchaseRequest";
import ProtectedRoute, { NoAccess } from "../../../components/ProtectedRoute";
import { approvalQueueFor, approvalQueueKey, purchaseRequestKeys } from "../../../components/purchase-request/queryKeys";
import { refusal } from "../../../components/purchase-request/requestHooks";
import { useSearchParams } from "react-router";
import { useRecordParam } from "../../../hooks/useRecordParam";
import { itemToRecordKey, withRecord } from "../../../utils/recordLink";
import { purchaseRequestService } from "../../../services/purchaseRequestService";
import { purchaseRequestToItem } from "../../../utils/approvalItems.js";
import { APPROVAL_QUEUES, useApprovalRoles } from "../_components/useApprovalQueues";
import { useAuth } from "../../../context/AuthContext";
import { useLiveApprovalTypes } from "../../../components/approval/useApprovalEngine";
import { EngineQueue } from "../_components/EngineQueue";
import { ApprovalCenterLayout } from "../_components/ApprovalCenterLayout";
import { ApprovalToolbar } from "../_components/ApprovalToolbar";
import { ApprovalTable } from "../_components/ApprovalTable";
import { ApprovalSheet } from "../_components/ApprovalSheet";
import { PurchaseRequestReview } from "../_components/PurchaseRequestReview";

const QUEUE = APPROVAL_QUEUES.find((q) => q.key === "purchaseRequests");

/**
 * Purchase Requests (#1495, spec #1493) in the Approval Center: every request waiting for approval,
 * for the people on the Request approver list. It works like the Leave and IPAS tabs: Approve on the
 * row in one click, Decline from the review panel (it needs a reason), the review panel steps to the
 * next request after an answer, and All / Active / Overdue views. The list is live: a request on a
 * Lost deal drops out and returns when the deal is reopened. A notification opens `?record=<id>`;
 * a request no longer waiting opens in its request window instead.
 */
export default function PurchaseRequestApprovalsPage() {
  return (
    <ProtectedRoute>
      <PurchaseRequestApprovalsByMode />
    </ProtectedRoute>
  );
}

/** Once Request approval is Live this page is the All page narrowed to it (#1513); until then, as before. */
function PurchaseRequestApprovalsByMode() {
  const { user } = useAuth();
  const { live, isLoading } = useLiveApprovalTypes(user);
  if (isLoading) return <PageLoading label="Purchase Requests" />;
  if (live.some((d) => d.key === "request_approval")) return <EngineQueue typeKey="request_approval" />;
  return <PurchaseRequestApprovals />;
}

function PurchaseRequestApprovals() {
  const queryClient = useQueryClient();
  const { user, isRequestApprover } = useApprovalRoles();
  const [view, setView] = useState("ALL");
  const [search, setSearch] = useState("");
  const [person, setPerson] = useState("ALL");
  const { recordId, open: openRecord, step: stepRecord, close: closeRecord } = useRecordParam();
  const [, setParams] = useSearchParams();
  // Swap the review panel's `?record=` for the request window's own address in one write. Two
  // separate writes race, and the panel's id would stay in the address and reopen on refresh.
  const showRequestWindow = (id, { replace = false } = {}) =>
    setParams(
      (prev) => {
        const next = withRecord(prev, itemToRecordKey({ id, type: "PURCHASE_REQUEST" }));
        next.delete("record");
        return next;
      },
      { replace },
    );

  const requestsQuery = useQuery({
    queryKey: approvalQueueFor(user?.id),
    queryFn: () => purchaseRequestService.listApprovalQueue(),
    enabled: !!user?.id && isRequestApprover,
    staleTime: 0,
  });

  const all = useMemo(
    () => (requestsQuery.data || []).map((row) => purchaseRequestToItem(row)).sort((a, b) => new Date(a.clockAt) - new Date(b.clockAt)),
    [requestsQuery.data],
  );
  const stale = all.filter((i) => i.isStale);
  const active = all.filter((i) => !i.isStale);
  const source = view === "STALE" ? stale : view === "ACTIVE" ? active : all;

  const people = useMemo(() => {
    const m = new Map();
    for (const i of source) m.set(i.person.id, { id: i.person.id, name: i.person.name, count: (m.get(i.person.id)?.count || 0) + 1 });
    return [...m.values()].sort((a, b) => b.count - a.count);
  }, [source]);

  const needle = search.trim().toLowerCase();
  const items = source.filter(
    (i) =>
      (person === "ALL" || i.person.id === person) &&
      (!needle || [i.ref, i.title, i.typeLabel, i.person.name].some((f) => (f || "").toLowerCase().includes(needle))),
  );

  const index = items.findIndex((i) => String(i.id) === recordId);
  const open = index >= 0 ? items[index] : null;
  const queueReady = requestsQuery.isSuccess;
  useEffect(() => {
    if (!queueReady || !recordId || open) return;
    const elsewhere = all.find((i) => String(i.id) === recordId);
    if (elsewhere) {
      // Waiting, but hidden by a view or filter: show everything so it can open.
      setView("ALL");
      setPerson("ALL");
      setSearch("");
      return;
    }
    // Answered already, or never waiting: the request window still shows it and its answer.
    showRequestWindow(recordId, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queueReady, recordId, open]);

  const answer = useMutation({
    mutationFn: ({ item, state, reason }) => purchaseRequestService.answerApproval(item.id, state, reason),
    onSuccess: (_data, { state }) => toast.success(state === APPROVAL_STATE.APPROVED ? "Approved." : "Declined."),
    onError: (err) => toast.error(refusal(err)),
    onSettled: (_data, _err, { item }) => {
      queryClient.invalidateQueries({ queryKey: approvalQueueKey });
      queryClient.invalidateQueries({ queryKey: purchaseRequestKeys.all(item.id) });
    },
  });

  const onDecide = (item, state, reason) => {
    const at = items.findIndex((i) => i.id === item.id);
    const next = items[at + 1] || items[at - 1];
    answer.mutate(
      { item, state, reason },
      {
        onSuccess: () => {
          if (String(item.id) !== recordId) return;
          if (next) stepRecord(next.id);
          else closeRecord();
        },
      },
    );
  };

  const openRequest = (item) => showRequestWindow(item.id);

  if (!isRequestApprover) return <NoAccess needs="a place on the Purchase Request approver list" grantedBy="a Super Admin" />;

  if (requestsQuery.isError) {
    return <QueryError className="m-6" title="Purchase Requests could not be loaded." onRetry={requestsQuery.refetch} />;
  }
  if (requestsQuery.isLoading) return <PageLoading label="Purchase Requests" />;

  return (
    <>
      <ApprovalCenterLayout
        toolbar={
          <ApprovalToolbar
            views={[
              { value: "ALL", label: "All Pending", icon: Layers, badge: all.length || undefined },
              { value: "ACTIVE", label: "Active", hint: "Waiting less than 48 hours", icon: Clock, badge: active.length || undefined },
              { value: "STALE", label: "Overdue", hint: "Waiting 48 hours or more", icon: AlertTriangle, badge: stale.length || undefined },
            ]}
            view={view}
            onViewChange={(v) => {
              setView(v);
              setPerson("ALL");
            }}
            people={people}
            person={person}
            onPersonChange={setPerson}
            personLabel="Opened by"
            search={search}
            onSearchChange={setSearch}
          />
        }
      >
        <ApprovalTable
          items={items}
          filtered={source.length > 0}
          onClearFilters={() => {
            setSearch("");
            setPerson("ALL");
          }}
          queueIcon={QUEUE.icon}
          personLabel="Opened by"
          onOpen={(item) => openRecord(item.id)}
          searchTerm={search}
          keyboard={!open}
          renderRowAction={(item) => (
            <>
              <Tooltip content="Decline">
                <Button variant="outline" size="icon-sm" aria-label={`Decline ${item.title}`} disabled={answer.isPending} onClick={() => openRecord(item.id)}>
                  <X size={14} />
                </Button>
              </Tooltip>
              <Tooltip content="Approve">
                <Button
                  variant="outline"
                  size="icon-sm"
                  aria-label={`Approve ${item.title}`}
                  disabled={answer.isPending}
                  className="hover:border-green-7 hover:bg-green-3 hover:text-green-11"
                  onClick={() => onDecide(item, APPROVAL_STATE.APPROVED, null)}
                >
                  <Check size={14} />
                </Button>
              </Tooltip>
            </>
          )}
          empty={{
            title: "No Purchase Request is waiting for approval",
            description: "Requests that are opened show up here until an approver answers them.",
          }}
        />
      </ApprovalCenterLayout>

      <ApprovalSheet
        item={open}
        queueLabel={QUEUE.label}
        queueIcon={QUEUE.icon}
        index={index}
        total={items.length}
        onStep={(d) => {
          const to = items[index + d];
          if (to) stepRecord(to.id);
        }}
        onClose={closeRecord}
        onOpenDetails={open ? () => openRequest(open) : undefined}
      >
        {(item) => <PurchaseRequestReview key={item.id} item={item} onDecide={onDecide} onOpenRequest={openRequest} isSubmitting={answer.isPending} />}
      </ApprovalSheet>
    </>
  );
}
