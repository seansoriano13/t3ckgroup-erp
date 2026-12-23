import { useQuery, useQueryClient } from "@tanstack/react-query";

import AccreditationActions from "@/components/accreditation/AccreditationActions";
import AccreditationPapers from "@/components/accreditation/AccreditationPapers";
import InviteActions from "@/components/accreditation/InviteActions";
import InviteLinkField from "@/components/accreditation/InviteLinkField";
import { accreditationKeys } from "@/components/accreditation/accreditationKeys";
import PropertyPills from "@/components/record/PropertyPills";
import RecordHeader from "@/components/record/RecordHeader";
import RecordWithRail from "@/components/record/RecordWithRail";
import ModalShell from "@/components/ui/ModalShell";
import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import RecordNotFound from "@/components/ui/RecordNotFound";
import {
  ACCREDITATION_DETAIL_FIELDS,
  ACCREDITATION_STATUS_LABELS,
  ACCREDITATION_STATUS_THEMES,
  APPLICANT_KIND_LABELS,
} from "@/constants/accreditation";
import { STATUS_THEME } from "@/constants/statusTheme";
import { accreditationService } from "@/services/accreditationService";
import { formatDate } from "@/utils/formatDate";

const NEXT = {
  draft: "Waiting for the supplier to submit",
  submitted: "Waiting for review",
  under_review: "Waiting for review",
  returned: "Waiting for the supplier to re-send",
};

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
  const queryClient = useQueryClient();
  // The list's status changes with the record's.
  const reload = () => queryClient.invalidateQueries({ queryKey: accreditationKeys.list });
  const answers = new Map((summary ?? []).map((s) => [s.paper_id, s]));

  const bankHidden = access && !access.open.includes(2);
  const cancelled = Boolean(app?.invite?.cancelled_at);
  // Nothing is reviewed once the invite is cancelled.
  const reviewGroups = cancelled ? [] : (access?.review ?? []);
  const next = app && (cancelled ? "Invite cancelled: the link no longer works" : (NEXT[app.status] ?? ACCREDITATION_STATUS_LABELS[app.status]));

  return (
    <ModalShell
      open
      exitFirst
      size="record"
      onOpenChange={(open) => !open && onClose()}
      crumbs={["Accreditations", app?.invite?.company_name ?? "Application"]}
    >
      {isPending && <PageLoading label="application" />}
      {isError && <QueryError title="The application could not be loaded." onRetry={refetch} />}
      {!isPending && !isError && !app && <RecordNotFound recordType="application" onBack={onClose} />}
      {app && (
        <div className="space-y-6 pb-2">
          <RecordHeader
            name={app.invite?.company_name}
            badge={
              cancelled
                ? { label: "Cancelled", theme: STATUS_THEME.GREY }
                : { label: ACCREDITATION_STATUS_LABELS[app.status], theme: ACCREDITATION_STATUS_THEMES[app.status] }
            }
            line={`Invited ${formatDate(app.invite?.created_at)}${app.invite?.creator?.name ? ` by ${app.invite.creator.name}` : ""}`}
          />
          <RecordWithRail
            status={next}
            mine={reviewGroups.length > 0 && (app.status === "submitted" || app.status === "under_review")}
            rail={
              <div className="space-y-3 rounded-xl border border-border bg-card p-4">
                <p className="text-sm font-bold text-foreground">{next}</p>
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
                    <InviteLinkField token={token} />
                    <InviteActions accreditationId={id} invite={app.invite} />
                  </>
                )}
              </div>
            }
          >
            <PropertyPills
              items={[
                { label: "Kind", value: APPLICANT_KIND_LABELS[app.kind] },
                { label: "Email", value: app.invite?.email },
                { label: "Odoo", value: app.invite?.odoo_supplier_id ? "Linked supplier" : "New supplier" },
                { label: "Link", value: app.invite?.first_opened_at ? "Opened" : "Never opened" },
              ]}
            />

            <section className="space-y-2">
              <h3 className="text-sm font-bold text-foreground">Company details</h3>
              <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
                {ACCREDITATION_DETAIL_FIELDS.map((field) => (
                  <div key={field.key} className="min-w-0">
                    <dt className="text-xs text-muted-foreground">{field.label}</dt>
                    <dd className="break-words text-sm text-foreground">
                      {field.bank && bankHidden ? (
                        <span title="Only the roles set to open Tax & Financial Documents see bank details.">Hidden</span>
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
              openGroups={access?.open ?? []}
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
