import { useEffect, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, Clock, Inbox, Layers, X } from "lucide-react";
import toast from "react-hot-toast";
import { useNavigate, useSearchParams } from "react-router";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/Tooltip";
import { NoAccess } from "../../../components/ProtectedRoute";
import { approvalRecordKey } from "../../../components/approval/approvalKeys";
import { isAskedOfMe, useApprovalWaiting } from "../../../components/approval/useApprovalEngine";
import { approvalQueueKey, purchaseRequestKeys } from "../../../components/purchase-request/queryKeys";
import { refusal } from "../../../components/purchase-request/requestHooks";
import { useRecordParam } from "../../../hooks/useRecordParam";
import { approvalService } from "../../../services/approvalService";
import { getPermissionContext } from "../../../utils/permissions";
import { useAuth } from "../../../context/AuthContext";
import { APPROVAL_TYPES, waitingToItem } from "./approvalTypes";
import TabGroup from "../../../components/ui/TabGroup";
import PageShell from "../../../components/ui/PageShell";
import { ApprovalCenterError, ApprovalCenterLoading } from "./ApprovalCenterLayout";
import { useQueueHeading } from "./useQueueHeading";
import { ApprovalToolbar, PillFilter } from "./ApprovalToolbar";
import { ApprovalTable } from "./ApprovalTable";
import { ApprovalSheet } from "./ApprovalSheet";
import { EngineReview } from "./EngineReview";

const ANSWERED = { approved: "Approved.", declined: "Declined.", returned: "Returned." };

/**
 * Everything waiting for me, from the approval engine (#1513, spec #1508): one list of every Live
 * Approval, oldest first, with All Pending, Active and Overdue views, a type filter, a person filter
 * and search. With `typeKey` it is the same page narrowed to that type, which is how an existing
 * page keeps its address. A row answers in one click where its type allows it; the rest open the one
 * review panel, which steps to the next after an answer. A notification opens `?record=<id>`; one
 * already answered opens its own record window instead.
 *
 * All opens on My team for a Super Admin, who may answer every record in the company: only what is asked
 * of them, with System-wide for the rest.
 */
export function EngineQueue({ typeKey = null, typeKeys = null }) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { live, rows, query, isLoading } = useApprovalWaiting(user);
  const [view, setView] = useState("ALL");
  const [askedOnly, setAskedOnly] = useState(true);
  const [search, setSearch] = useState("");
  const [person, setPerson] = useState("ALL");
  const [type, setType] = useState("ALL");
  const { recordId, open: openRecord, step: stepRecord, close: closeRecord } = useRecordParam();
  const [, setParams] = useSearchParams();
  const navigate = useNavigate();
  // A record with a page of its own (#1514) opens by route; the rest open as a window over this page.
  const showRecord = (def, id, { replace = false } = {}) =>
    def.openPath ? navigate(def.openPath(id), { replace }) : setParams((prev) => def.openRecord(prev, id), { replace });
  const keys = typeKeys ?? (typeKey ? [typeKey] : null);
  const narrowed = keys ? APPROVAL_TYPES[keys[0]] : null;
  const heading = useQueueHeading();

  // Only All has the switch; a page narrowed to its type lists everything of it.
  const hasScope = !narrowed && getPermissionContext(user).isSuperAdmin;

  const everything = useMemo(
    () =>
      rows
        .filter((r) => !keys || keys.includes(r.type_key))
        .map((r) => waitingToItem(r))
        .sort((a, b) => new Date(a.clockAt) - new Date(b.clockAt)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, typeKey, typeKeys],
  );
  const all = useMemo(() => (hasScope && askedOnly ? everything.filter((i) => isAskedOfMe(i.source)) : everything), [everything, hasScope, askedOnly]);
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
      (type === "ALL" || i.typeKey === type) &&
      (person === "ALL" || i.person.id === person) &&
      (!needle || [i.ref, i.title, i.typeLabel, i.person.name].some((f) => (f || "").toLowerCase().includes(needle))),
  );

  const index = items.findIndex((i) => String(i.id) === recordId);
  const open = index >= 0 ? items[index] : null;
  const ready = query.isSuccess;
  useEffect(() => {
    if (!ready || !recordId || open) return;
    // A notification's link names the record alone: open its row.
    const byRecord = everything.filter((i) => String(i.recordId) === recordId);
    if (byRecord.length) {
      const shown = byRecord.find((i) => items.includes(i));
      if (shown) stepRecord(shown.id, { replace: true });
      else {
        setAskedOnly(false);
        setView("ALL");
        setPerson("ALL");
        setType("ALL");
        setSearch("");
      }
      return;
    }
    const elsewhere = everything.find((i) => String(i.id) === recordId);
    if (elsewhere) {
      // Waiting, but hidden by a view or filter: show everything so it can open.
      setAskedOnly(false);
      setView("ALL");
      setPerson("ALL");
      setType("ALL");
      setSearch("");
      return;
    }
    // Answered already, or never waiting for me: the record's own window shows it and its answer.
    const [rowType, rowRecord] = recordId.includes("~") ? recordId.split("~") : [null, recordId];
    const def = (rowType && APPROVAL_TYPES[rowType]) ?? narrowed ?? Object.values(APPROVAL_TYPES).find((d) => live.some((l) => l.key === d.key));
    if (!def) return;
    showRecord(def, rowRecord, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, recordId, open, askedOnly, view, person, type, search]);

  const answer = useMutation({
    mutationFn: ({ item, step, answer: a, reason, detail = {} }) =>
      // Every row here waits: an answer from a list that is out of date is refused, not applied over the newer one.
      approvalService.answer({ type: item.typeKey, recordId: item.recordId, step, answer: a, reason, detail, seenState: "waiting" }),
    onSuccess: (_data, { item, step, answer: a }) =>
      toast.success(APPROVAL_TYPES[item.typeKey]?.stepDone?.[step]?.[a] ?? ANSWERED[a] ?? "Answered."),
    onError: (err) => toast.error(refusal(err)),
    onSettled: (_data, _err, { item }) => {
      queryClient.invalidateQueries({ queryKey: approvalQueueKey });
      queryClient.invalidateQueries({ queryKey: approvalRecordKey(item.typeKey, item.recordId) });
      queryClient.invalidateQueries({ queryKey: purchaseRequestKeys.all(item.recordId) });
      queryClient.invalidateQueries({ queryKey: ["costing"] });
    },
  });

  const onAnswer = (args) => {
    const { item } = args;
    const at = items.findIndex((i) => i.id === item.id);
    const next = items[at + 1] || items[at - 1];
    answer.mutate(args, {
      onSuccess: () => {
        if (String(item.id) !== recordId) return;
        if (next) stepRecord(next.id);
        else closeRecord();
      },
    });
  };

  if (!isLoading && live.length === 0) {
    return <NoAccess needs={narrowed ? `a place on the ${narrowed.label} approver list` : "a place on an approver list"} grantedBy="a Super Admin" />;
  }
  if (query.isError) return <ApprovalCenterError message="Approvals could not be loaded." onRetry={query.refetch} />;
  if (isLoading) return <ApprovalCenterLoading label="Approvals" />;

  const typeOptions = [{ value: "ALL", label: "Every type" }, ...live.map((d) => ({ value: d.key, label: d.label }))];
  const openItemDef = open ? APPROVAL_TYPES[open.typeKey] : null;

  return (
    <>
      <PageShell
        title={heading.title}
        description={heading.description}
        className="pb-28"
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
            personLabel={narrowed?.personLabel ?? "Asked by"}
            extraFilters={
              <>
                {hasScope && (
                  <TabGroup
                    variant="pill"
                    size="sm"
                    tabs={[
                      { value: "ME", label: "My team" },
                      { value: "ALL", label: "System-wide" },
                    ]}
                    activeTab={askedOnly ? "ME" : "ALL"}
                    onChange={(v) => {
                      setAskedOnly(v === "ME");
                      setPerson("ALL");
                    }}
                  />
                )}
                {!narrowed && live.length > 1 && (
                  <PillFilter label="Type" icon={<Inbox size={13} className="text-muted-foreground" />} value={type} options={typeOptions} onChange={setType} />
                )}
              </>
            }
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
            setType("ALL");
          }}
          queueIcon={narrowed?.icon ?? Inbox}
          personLabel={narrowed?.personLabel ?? "Asked by"}
          onOpen={(item) => openRecord(item.id)}
          searchTerm={search}
          keyboard={!open}
          paginate
          renderRowAction={(item) => {
            const def = APPROVAL_TYPES[item.typeKey];
            const oneClick = def?.oneClick ?? [];
            return (
              <>
                {(def?.labels?.declined || oneClick.includes("declined")) && (
                  <Tooltip content={def.labels?.declined ?? "Decline"}>
                    <Button variant="outline" size="icon-sm" aria-label={`Decline ${item.title}`} disabled={answer.isPending} onClick={() => openRecord(item.id)}>
                      <X size={14} />
                    </Button>
                  </Tooltip>
                )}
                {oneClick.includes("approved") && (
                  <Tooltip content={def.labels?.approved ?? "Approve"}>
                    <Button
                      variant="outline"
                      size="icon-sm"
                      aria-label={`Approve ${item.title}`}
                      disabled={answer.isPending}
                      className="hover:border-green-7 hover:bg-green-3 hover:text-green-11"
                      onClick={() => onAnswer({ item, step: item.stepKey, answer: "approved", reason: null })}
                    >
                      <Check size={14} />
                    </Button>
                  </Tooltip>
                )}
              </>
            );
          }}
          empty={{
            title: narrowed ? `No ${narrowed.singular ?? narrowed.label} is waiting for approval` : "Nothing is waiting for your approval",
            description: "Approvals that need your answer show up here, oldest first.",
          }}
        />
      </PageShell>

      <ApprovalSheet
        item={open}
        queueLabel={openItemDef?.label ?? "Approvals"}
        queueIcon={openItemDef?.icon ?? Inbox}
        index={index}
        total={items.length}
        onStep={(d) => {
          const to = items[index + d];
          if (to) stepRecord(to.id);
        }}
        onClose={closeRecord}
        onOpenDetails={
          open && openItemDef ? () => showRecord(openItemDef, open.recordId) : undefined
        }
      >
        {(item) => <EngineReview key={item.id} item={item} onAnswer={onAnswer} isSubmitting={answer.isPending} />}
      </ApprovalSheet>
    </>
  );
}
