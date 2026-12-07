import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Layers, X } from "lucide-react";
import toast from "react-hot-toast";
import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/Tooltip";
import ProtectedRoute from "../../../components/ProtectedRoute";
import { meetingRequestService } from "../../../services/meetingRequestService";
import { meetingToItem } from "../../../utils/approvalItems.js";
import { useRecordParam } from "../../../hooks/useRecordParam";
import { refreshActivityQueries } from "../../../hooks/activityQueries";
import { APPROVAL_QUEUES, useApprovalQueues } from "../_components/useApprovalQueues";
import { ApprovalCenterLayout } from "../_components/ApprovalCenterLayout";
import { ApprovalToolbar } from "../_components/ApprovalToolbar";
import { ApprovalTable } from "../_components/ApprovalTable";
import { ApprovalSheet } from "../_components/ApprovalSheet";
import { MeetingReview } from "../_components/MeetingReview";
import { EngineQueue } from "../_components/EngineQueue";
import { useAuth } from "../../../context/AuthContext";
import { useLiveApprovalTypes } from "../../../components/approval/useApprovalEngine";

const QUEUE = APPROVAL_QUEUES.find((q) => q.key === "meetings");
const DONE_TEXT = { APPROVE: "Approved.", DECLINE: "Declined.", RETURN: "Returned." };

/**
 * Activities (#624, #748) in the Approval Center. HR is the only approver: HR and Super
 * Admins see the pending-HR requests; nobody else has a queue.
 */
export default function MeetingApprovalsPage() {
  return (
    <ProtectedRoute>
      <MeetingApprovalsByMode />
    </ProtectedRoute>
  );
}

/** Once Activities are Live this page is the All page narrowed to them (#1515); until then, as before. */
function MeetingApprovalsByMode() {
  const { user } = useAuth();
  const { live, isLoading } = useLiveApprovalTypes(user);
  if (isLoading) return <PageLoading label="activities" />;
  if (live.some((d) => d.key === "activity")) return <EngineQueue typeKey="activity" />;
  return <MeetingApprovalsQueue />;
}

function MeetingApprovalsQueue() {
  const queryClient = useQueryClient();
  const q = useApprovalQueues();
  const { user } = q.roles;

  const { recordId, open: openRecord, step: stepRecord, close: closeRecord } = useRecordParam();
  const [search, setSearch] = useState("");
  const [person, setPerson] = useState("ALL");

  const all = useMemo(
    () => q.meetingsPending.map((r) => meetingToItem(r)).sort((a, b) => new Date(a.clockAt) - new Date(b.clockAt)),
    [q.meetingsPending],
  );
  const people = useMemo(() => {
    const m = new Map();
    for (const i of all) m.set(i.person.id, { id: i.person.id, name: i.person.name, count: (m.get(i.person.id)?.count || 0) + 1 });
    return [...m.values()].sort((a, b) => b.count - a.count);
  }, [all]);

  const needle = search.trim().toLowerCase();
  const items = all.filter(
    (i) =>
      (person === "ALL" || i.person.id === person) &&
      (!needle || [i.person.name, i.source.purpose, i.source.venue?.name, i.ref].some((f) => (f || "").toLowerCase().includes(needle))),
  );
  const index = items.findIndex((i) => String(i.id) === recordId);
  const open = index >= 0 ? items[index] : null;
  // #1027: a link to a request that is no longer in the queue (someone else decided it first) says so and clears the address.
  const queueReady = !q.isLoadingMeetings && !q.isErrorMeetings;
  const inQueue = all.some((i) => String(i.id) === recordId);
  // The request this person is deciding right now leaves the queue before the answer comes back (the live
  // update beats the notifications). It is not "someone else's", so it gets no toast (#1085).
  const deciding = useRef(new Set());
  useEffect(() => {
    if (!queueReady || !recordId || inQueue || deciding.current.has(recordId)) return;
    toast("This request is not waiting on you any more.");
    closeRecord();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queueReady, recordId, inQueue]);

  // The queue's own key sits under "meeting-requests", so this refreshes it along with the Calendar (#1090).
  const refresh = () => refreshActivityQueries(queryClient);

  const decide = useMutation({
    mutationFn: ({ item, decision, note }) => {
      deciding.current.add(String(item.id));
      return meetingRequestService.decide({ requestId: item.id, decision, note, actor: user });
    },
    onSuccess: (_d, { decision, afterDecided }) => {
      // Move the address on before the refresh drops the item from the queue.
      afterDecided?.();
      toast.success(DONE_TEXT[decision]);
      refresh();
    },
    onError: (err) => toast.error(err.message || "Could not record the decision."),
    onSettled: (_d, _e, { item }) => deciding.current.delete(String(item.id)),
  });

  const stepAfter = (item) => {
    const at = items.findIndex((i) => i.id === item.id);
    const next = items[at + 1] || items[at - 1];
    if (String(item.id) !== recordId) return;
    if (next) stepRecord(next.id);
    else closeRecord();
  };
  const onDecide = (item, decision, note) => decide.mutate({ item, decision, note, afterDecided: () => stepAfter(item) });
  const busy = decide.isPending;

  if (q.isErrorMeetings) return <QueryError className="m-6" title="Activities could not be loaded." onRetry={q.refetchMeetings} />;
  if (q.isLoadingMeetings) return <PageLoading label="activities" />;

  return (
    <>
      <ApprovalCenterLayout
        toolbar={
          <ApprovalToolbar
            views={[{ value: "ALL", label: "All Pending", icon: Layers, badge: all.length || undefined }]}
            view="ALL"
            onViewChange={() => setPerson("ALL")}
            people={people}
            person={person}
            onPersonChange={setPerson}
            personLabel="Requested by"
            search={search}
            onSearchChange={setSearch}
          />
        }
      >
        <ApprovalTable
          items={items}
          filtered={all.length > 0}
          onClearFilters={() => {
            setSearch("");
            setPerson("ALL");
          }}
          queueIcon={QUEUE.icon}
          personLabel="Requested by"
          onOpen={(item) => openRecord(item.id)}
          searchTerm={search}
          keyboard={!open}
          renderRowAction={(item) => (
            <>
              <Tooltip content="Review to decline or return">
                <Button variant="outline" size="icon-sm" aria-label={`Review ${item.person.name}'s activity`} disabled={busy} onClick={() => openRecord(item.id)}>
                  <X size={14} />
                </Button>
              </Tooltip>
              <Tooltip content="Approve">
                <Button
                  variant="outline"
                  size="icon-sm"
                  aria-label={`Approve ${item.person.name}'s activity`}
                  disabled={busy}
                  className="hover:border-green-7 hover:bg-green-3 hover:text-green-11"
                  onClick={() => onDecide(item, "APPROVE", "")}
                >
                  <Check size={14} />
                </Button>
              </Tooltip>
            </>
          )}
          empty={{ title: "Nothing waiting on you right now", description: "Activities waiting for HR show up here." }}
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
      >
        {(item) => (
          <MeetingReview key={item.id} item={item} onDecide={onDecide} isSubmitting={busy} />
        )}
      </ApprovalSheet>
    </>
  );
}
