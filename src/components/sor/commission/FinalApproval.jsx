import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import toast from "react-hot-toast";
import { APPROVER_LIST_PLACES } from "../../../constants/approvers";
import { COMMISSION_FINAL_APPROVERS_LIST } from "../../../constants/ipas";
import { approvalService } from "../../../services/approvalService";
import { manilaDayOf } from "@/lib/manilaDate.js";
import ApprovalYourMove from "../../approval/ApprovalYourMove";
import { refreshAfterAnswer } from "../../approval/afterAnswer";
import StatusBadge from "../../StatusBadge";
import { Button } from "../../ui/button";
import ConfirmDialog from "../../ui/ConfirmDialog";
import { Input } from "../../ui/input";
import { Tooltip } from "../../ui/Tooltip";
import WarningLine from "../../ui/WarningLine";
import { actorName, employmentLabel, formatContractDate, formatDay, releaseName } from "./commissionView";
import Releasing from "./Releasing";
import { useNotRegular } from "./useNotRegular";

const APPROVAL = "commission_release";
const PLACES = APPROVER_LIST_PLACES[COMMISSION_FINAL_APPROVERS_LIST];

const LINES = {
  done: "Approved.",
  cancelled: "Lines are still waiting.",
  asked: { default: "Check the lines, then approve this release." },
  waiting: { default: "Waiting for the other Final Approver." },
};

const HISTORY = {
  final_approved: () => "Approved the release",
  final_approval_cleared: (d, by) => (by?.id === d.approvedBy ? "Took the approval back" : `${d.name}'s approval no longer stands`),
};

/** What a Draft waits for, in one line. */
function waitsFor(release, people) {
  if (release.waitingCount > 0) return `Lines waiting for approval: ${release.waitingCount}`;
  if (people.some((p) => !p.employee)) return "Two Commission Final Approvers are needed. A Super Admin sets them in Settings > Approvers.";
  if (release.open?.length > 0) return `Still open: ${release.open.length}. See the list above.`;
  return `Waiting for ${people.filter((p) => !p.approved).map((p) => p.employee.name).join(" and ")}.`;
}

/** Who is not paid if the release is approved now (#1902), read again when the question opens. */
function NotPaid({ check }) {
  if (check.isFetching) return <p className="text-sm text-muted-foreground">Checking who is not Regular…</p>;
  if (check.error) return <WarningLine>Couldn&apos;t check who is not Regular. Anyone who is not is still not paid.</WarningLine>;
  const people = check.data?.people ?? [];
  if (people.length === 0) return null;
  return (
    <WarningLine className="max-h-40 overflow-y-auto">
      Not Regular today, so the company keeps their share: {people.map((p) => `${p.employee.name} (${employmentLabel(p)})`).join(", ")}
    </WarningLine>
  );
}

function Person({ person }) {
  const place = PLACES[person.place - 1];
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2">
      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground">{person.employee?.name ?? "Nobody yet"}</p>
        <Tooltip content={place.who}>
          <span tabIndex={0} className="text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
            {place.label}
          </span>
        </Tooltip>
      </div>
      {person.approved ? (
        <StatusBadge label={`Approved ${formatDay(person.at)}`} theme="green" />
      ) : (
        <StatusBadge label="Not approved yet" theme="gray" />
      )}
    </li>
  );
}

/** A Draft's whole-release approval (#1901): who has approved, who has not, and the viewer's own move. */
function Waiting({ release }) {
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(null);
  const [reason, setReason] = useState("");
  const { people, canAnswer, canTakeBack, history, fingerprint, beforeCutoff } = release.finalApproval;
  const isLast = people.some((p) => p.approved);
  const notRegular = useNotRegular();

  const act = useMutation({
    mutationFn: (move) =>
      move === "takeBack"
        ? approvalService.takeBack({ type: APPROVAL, recordId: release.id, step: "approve", reason: reason.trim() })
        : // What is on screen: the database refuses if the release has changed since.
          approvalService.answer({ type: APPROVAL, recordId: release.id, step: "approve", answer: "approved", seenState: "waiting", detail: { fingerprint } }),
    // The first of two, or the other yes no longer stood: it is still a Draft.
    onSuccess: (data, move) => toast.success(move === "takeBack" ? "Approval taken back." : data?.state === "approved" ? "Release approved." : "Your approval is saved. The other one is still needed."),
    onError: (err) => toast.error(err.message),
    onSettled: () => refreshAfterAnswer(queryClient, { typeKey: APPROVAL, recordId: release.id }),
  });

  const nobodyPaid = release.approvedCount ? "" : "No line is approved, so nobody gets an amount. ";
  // Never a reason to refuse: only what it costs to be early (#1898).
  const early = beforeCutoff ? `The cut-off is ${formatContractDate(release.collectionCutoff)}. A project collected from now on goes to the next release.` : "";
  const says = isLast
    ? `${nobodyPaid}Yours is the second approval: its lines, cuts, adjustments and Release Conditions can no longer change. This cannot be undone.`
    : `${nobodyPaid}It stays a Draft until both of you have approved it. If a line or a cut changes before then, you are asked again.`;

  return (
    <div className="space-y-3">
      <div>
        <p className="text-sm font-semibold text-foreground">Final approval</p>
        <p className="text-xs text-muted-foreground">{waitsFor(release, people)}</p>
        <WarningLine>{early}</WarningLine>
      </div>
      <ul className="divide-y divide-border/60" aria-label="Final approval">
        {people.map((person) => (
          <Person key={person.place} person={person} />
        ))}
      </ul>
      {history.length > 0 && (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          {history.map((h) => (
            <p key={`${h.action}-${h.at}`}>
              {formatDay(h.at)} · {actorName(h.by)} · {HISTORY[h.action](h.detail, h.by)}
              {h.reason && `: ${h.reason}`}
            </p>
          ))}
        </div>
      )}
      {canAnswer && (
        <ApprovalYourMove
          type={APPROVAL}
          recordId={release.id}
          busy={act.isPending}
          lines={LINES}
          answerWord={{ approved: "Approved" }}
          movesAt={(_step, move) => [move("approve", Check, "Approve release", "approve", "Both Final Approvers approve it.", () => { notRegular.refetch(); setAsking("approve"); })]}
        />
      )}
      {canTakeBack && (
        <div className="flex justify-end">
          <Button type="button" variant="outline" size="sm" disabled={act.isPending} onClick={() => { setReason(""); setAsking("takeBack"); }}>
            Take my approval back
          </Button>
        </div>
      )}
      {asking && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setAsking(null)}
          title={asking === "takeBack" ? `Take approval back: ${releaseName(release)}` : `Approve ${releaseName(release)}`}
          description={asking === "takeBack" ? "The release waits for your approval again." : says}
          confirmLabel={asking === "takeBack" ? "Take my approval back" : "Approve release"}
          confirmDisabled={asking === "takeBack" ? !reason.trim() : notRegular.isFetching}
          tone={asking === "takeBack" ? "default" : "approve"}
          onConfirm={() => act.mutate(asking)}
        >
          {asking === "approve" && (
            <div className="space-y-2">
              <WarningLine>{early}</WarningLine>
              <NotPaid check={notRegular} />
            </div>
          )}
          {asking === "takeBack" && <Input aria-label="Reason" placeholder="Why?" value={reason} onChange={(e) => setReason(e.target.value)} />}
        </ConfirmDialog>
      )}
    </div>
  );
}

/** Approving the whole release: both Commission Final Approvers, then Finance marks it Released. */
export default function FinalApproval({ release }) {
  if (release.status === "draft") return <Waiting release={release} />;
  // A release approved before #1901 has one approver.
  const names = release.finalApproval.people.map((p) => p.employee?.name);
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Approved by {(names.length ? names : [release.approvedBy?.name]).filter(Boolean).join(" and ")} on {formatContractDate(manilaDayOf(release.approvedAt))}. Nothing on it changes.
      </p>
      <Releasing release={release} />
    </div>
  );
}
