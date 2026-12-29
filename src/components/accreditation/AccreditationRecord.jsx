import { useQuery, useQueryClient } from "@tanstack/react-query";

import { supplierPath } from "@/components/supplier/supplierPath";
import AccreditationActions from "@/components/accreditation/AccreditationActions";
import AccreditationPapers from "@/components/accreditation/AccreditationPapers";
import AccreditationYourMove from "@/components/accreditation/AccreditationYourMove";
import CertificateButton from "@/components/accreditation/CertificateButton";
import InviteActions from "@/components/accreditation/InviteActions";
import InviteLinkField from "@/components/accreditation/InviteLinkField";
import NoReplyFlag from "@/components/accreditation/NoReplyFlag";
import OdooSupplierLink from "@/components/accreditation/OdooSupplierLink";
import WhyMark from "@/components/accreditation/WhyMark";
import { accreditationKeys } from "@/components/accreditation/accreditationKeys";
import { useRecordApproval } from "@/components/approval/useRecordApproval";
import PropertyPills from "@/components/record/PropertyPills";
import RecordHeader from "@/components/record/RecordHeader";
import RecordWithRail from "@/components/record/RecordWithRail";
import ModalShell from "@/components/ui/ModalShell";
import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import RecordNotFound from "@/components/ui/RecordNotFound";
import { Tooltip } from "@/components/ui/Tooltip";
import {
  ACCREDITATION_DETAIL_FIELDS,
  ACCREDITATION_GROUPS,
  ACCREDITATION_STATUS_LABELS,
  APPLICANT_KIND_LABELS,
  accreditationState,
  viewerOpenGroups,
} from "@/constants/accreditation";
import { accreditationService } from "@/services/accreditationService";
import { formatDate, formatDateOnly } from "@/utils/formatDate";

const NEXT = {
  draft: "Waiting for the supplier to submit",
  submitted: "Waiting for review",
  under_review: "Waiting for review",
  returned: "Waiting for the supplier to re-send",
  for_approval: "Waiting for approval",
  expired: "Waiting for the supplier to renew",
};

/** Who did what. A status line's note (reason, return note, certificate, expiry) is shown under it. */
const historyLine = (event) => {
  const who = event.actor?.name ?? (event.actor_kind === "system" ? "System" : "Supplier");
  if (event.action === "status") {
    return `${who} · ${ACCREDITATION_STATUS_LABELS[event.from_status]} to ${ACCREDITATION_STATUS_LABELS[event.to_status]}`;
  }
  return `${who} · ${event.note ?? event.action}`;
};

/** One application, as a record window over the list (#1548). */
export default function AccreditationRecord({ id, onClose }) {
  const { data: app, isPending, isError, refetch } = useQuery({
    queryKey: accreditationKeys.record(id),
    queryFn: () => accreditationService.get(id),
  });
  const { data: access } = useQuery({ queryKey: accreditationKeys.access, queryFn: accreditationService.myAccess });
  const inviteId = app?.invite?.id;
  const { data: token } = useQuery({
    queryKey: accreditationKeys.token(inviteId),
    queryFn: () => accreditationService.inviteToken(inviteId),
    enabled: Boolean(inviteId && access?.invite),
  });

  const { data: summary } = useQuery({
    queryKey: accreditationKeys.summary(id),
    queryFn: () => accreditationService.reviewSummary(id),
    enabled: Boolean(app),
  });
  // The approval, from For Approval on. Asked: this person is the one who answers it now.
  const decided = app?.status === "for_approval" || app?.status === "approved" || app?.status === "rejected";
  const { askedStep } = useRecordApproval("accreditation", id, decided);
  const { data: hasApprover } = useQuery({
    queryKey: accreditationKeys.hasApprover,
    queryFn: accreditationService.hasApprover,
    enabled: app?.status === "for_approval",
  });
  const queryClient = useQueryClient();
  // The list's status changes with the record's.
  const reload = () => queryClient.invalidateQueries({ queryKey: accreditationKeys.list });
  const answers = new Map((summary ?? []).map((s) => [s.paper_id, s]));

  const openGroups = viewerOpenGroups(access, askedStep);
  const bankHidden = access && !openGroups.includes(2);
  const cancelled = Boolean(app?.invite?.cancelled_at);
  // Nothing is reviewed once the invite is cancelled.
  const reviewGroups = cancelled ? [] : (access?.review ?? []);
  // Every required paper is OK and it still has not gone for approval: something holds it.
  const held =
    app?.status === "under_review" &&
    !cancelled &&
    app.papers.filter((p) => p.required && !p.staff_only).every((p) => answers.get(p.id)?.verdict === "ok");
  const next = app && (cancelled ? "Invite cancelled: the link no longer works" : (NEXT[app.status] ?? ACCREDITATION_STATUS_LABELS[app.status]));

  return (
    <ModalShell
      open
      exitFirst
      size="record"
      onOpenChange={(open) => !open && onClose()}
      crumbs={["Accreditations", app?.invite?.company_name ?? "Application"]}
      recordName={`Accreditation ${app?.invite?.company_name ?? ""}`.trim()}
    >
      {isPending && <PageLoading label="application" />}
      {isError && <QueryError title="The application could not be loaded." onRetry={refetch} />}
      {!isPending && !isError && !app && <RecordNotFound recordType="application" onBack={onClose} />}
      {app && (
        <div className="space-y-6 pb-2">
          <RecordHeader
            name={app.invite?.company_name}
            badge={accreditationState(app)}
            line={`Invited ${formatDate(app.invite?.created_at)}${app.invite?.creator?.name ? ` by ${app.invite.creator.name}` : ""}`}
          />
          <RecordWithRail
            status={next}
            mine={Boolean(askedStep) || (reviewGroups.length > 0 && (app.status === "submitted" || app.status === "under_review"))}
            rail={
              <div className="space-y-3">
                {decided && !cancelled && <AccreditationYourMove id={id} />}
                <div className="space-y-3 rounded-xl border border-border bg-card p-4">
                  <p className="text-sm font-bold text-foreground">{next}</p>
                  {held && (
                    <WhyMark
                      label="Not sent yet"
                      why="Not sent for approval yet: a paper is still declined, or a required paper has expired."
                    />
                  )}
                  {app.status === "for_approval" && !cancelled && hasApprover === false && (
                    <p role="status" className="text-xs font-semibold text-destructive">
                      No approver is set, so nobody can approve this. A Super Admin adds one in Settings &gt; Approvers.
                    </p>
                  )}
                  {app.status === "approved" && !cancelled && app.certificate_number && (
                    <CertificateButton
                      certificate={() => ({
                        company_name: app.details.registered_name || app.invite?.company_name,
                        kind: app.kind,
                        certificate_number: app.certificate_number,
                        approved_on: app.approved_on,
                        valid_until: app.valid_until,
                      })}
                    />
                  )}
                  {reviewGroups.length > 0 && (
                    <AccreditationActions
                      id={id}
                      status={app.status}
                      hasNeedsFix={(summary ?? []).some((s) => s.verdict === "needs_fix")}
                      onChanged={reload}
                    />
                  )}
                  {access?.invite && !cancelled && (
                    <>
                      <OdooSupplierLink accreditationId={id} invite={app.invite} />
                      <InviteActions accreditationId={id} invite={app.invite} status={app.status} />
                    </>
                  )}
                </div>
              </div>
            }
          >
            {reviewGroups.length > 0 && <NoReplyFlag application={app} />}

            <PropertyPills
              items={[
                { label: "Kind", value: APPLICANT_KIND_LABELS[app.kind] },
                { label: "Email", value: app.invite?.email },
                app.invite?.odoo_supplier_id && app.kind !== "dealer"
                  ? {
                      label: "Supplier page",
                      links: [{ text: app.invite.company_name, to: supplierPath(app.invite.odoo_supplier_id), state: { backTo: "the Accreditation" } }],
                    }
                  : { label: "Odoo", value: app.invite?.odoo_supplier_id ? "Linked supplier" : "New supplier" },
                { label: "Link", value: app.invite?.first_opened_at ? "Opened" : "Never opened" },
                ...(app.certificate_number
                  ? [
                      { label: "Certificate", value: app.certificate_number },
                      { label: "Valid until", value: formatDateOnly(app.valid_until) },
                    ]
                  : []),
              ]}
            />

            {access?.invite && !cancelled && (
              <section className="space-y-2">
                <h3 className="text-sm font-bold text-foreground">Supplier link</h3>
                <InviteLinkField token={token} />
              </section>
            )}

            <section className="space-y-2">
              <h3 className="text-sm font-bold text-foreground">Company details</h3>
              <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
                {ACCREDITATION_DETAIL_FIELDS.map((field) => (
                  <div key={field.key} className="min-w-0">
                    <dt className="text-xs text-muted-foreground">{field.label}</dt>
                    <dd className="break-words text-sm text-foreground">
                      {field.bank && bankHidden ? (
                        <Tooltip content="Only the roles set to open Tax & Financial Documents see bank details.">
                          <span>Hidden</span>
                        </Tooltip>
                      ) : (
                        app.details[field.key] || "—"
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>

            <AccreditationPapers
              applicationId={id}
              status={app.status}
              papers={app.papers}
              summary={answers}
              openGroups={openGroups}
              reviewGroups={reviewGroups}
              onChanged={reload}
            />

            <section className="space-y-1">
              <h3 className="text-sm font-bold text-foreground">History</h3>
              <ul className="space-y-1">
                {app.events.map((event) => (
                  <li key={event.id} className="text-xs text-muted-foreground">
                    <span className="text-foreground">{historyLine(event)}</span>
                    {event.created_at && ` · ${formatDate(event.created_at)}`}
                    {event.action === "status" && event.note && <span className="block break-words">{event.note}</span>}
                  </li>
                ))}
              </ul>
            </section>
          </RecordWithRail>
        </div>
      )}
    </ModalShell>
  );
}
