import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link2Off } from "lucide-react";

import CertificateButton from "@/components/accreditation/CertificateButton";
import SupplierPaper from "@/components/accreditation/SupplierPaper";
import StatusBadge from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import EmptyState from "@/components/ui/EmptyState";
import { Input } from "@/components/ui/input";
import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import {
  ACCREDITATION_DETAIL_FIELDS,
  ACCREDITATION_GROUPS,
  ACCREDITATION_STATUS_LABELS,
  ACCREDITATION_STATUS_THEMES,
  APPLICANT_KIND_LABELS,
} from "@/constants/accreditation";
import { accreditationSupplierService as service } from "@/services/accreditationSupplierService";

const BANK_KEYS = ACCREDITATION_DETAIL_FIELDS.filter((f) => f.bank).map((f) => f.key);
const savedHint = (saved) => saved && (saved.last4 ? `Saved, ends in ${saved.last4}` : "Saved");

const Frame = ({ children }) => (
  <main className="h-dvh overflow-y-auto bg-mauve-2">
    <div className="mx-auto max-w-2xl space-y-6 p-4 md:py-8">{children}</div>
  </main>
);

const DeadLink = () => (
  <Frame>
    <EmptyState
      icon={Link2Off}
      title="This link does not work"
      description="Check that you opened the whole link. If it still does not work, ask your Purchasing contact for it again."
    />
  </Frame>
);

/**
 * The supplier's private page (#1548): no login. The invite token in the address is the only thing
 * that says whose application this is.
 */
export default function SupplierApplication({ token }) {
  const queryClient = useQueryClient();
  const queryKey = ["accreditation-supplier", token];
  const { data, error, isPending, refetch } = useQuery({
    queryKey,
    queryFn: () => service.open(token),
    enabled: Boolean(token),
    retry: false,
  });
  const reload = () => queryClient.invalidateQueries({ queryKey });
  const returned = data?.status === "returned";
  const rejected = data?.status === "rejected";
  const expired = data?.status === "expired";
  // Returned and Expired ask only for the flagged papers.
  const flaggedOnly = returned || expired;
  const { data: review, error: reviewError } = useQuery({
    queryKey: ["accreditation-supplier", token, "review", data?.status],
    queryFn: () => service.review(token),
    enabled: flaggedOnly || rejected,
    retry: false,
  });

  // What the person has typed and not yet saved; a reload never wipes it.
  const [edits, setEdits] = useState({});
  const [saved, setSaved] = useState(false);
  const [missing, setMissing] = useState([]);
  const [problem, setProblem] = useState(null);

  const values = () =>
    Object.fromEntries(ACCREDITATION_DETAIL_FIELDS.map((f) => [f.key, edits[f.key] ?? data?.details?.[f.key] ?? ""]));
  // A saved bank value is never shown on the link, so a typed one leaves the screen once saved.
  const clearBank = () =>
    setEdits((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => !BANK_KEYS.includes(key))));
  const reset = () => {
    setProblem(null);
    setMissing([]);
    setSaved(false);
  };
  const save = useMutation({
    mutationFn: () => service.save(token, values()),
    onMutate: reset,
    onSuccess: async () => {
      setSaved(true);
      await reload();
      clearBank();
    },
    onError: (e) => setProblem(e.message),
  });
  const submit = useMutation({
    // Submitting saves the typed details first, so nothing on screen is left behind.
    // A Returned application takes papers only.
    mutationFn: async () => {
      if (data.can_edit) await service.save(token, values());
      return service.submit(token);
    },
    onMutate: reset,
    onSuccess: async () => {
      await reload();
      clearBank();
    },
    onError: (e) => {
      setMissing(e.missing ?? []);
      setProblem(e.message);
      // A paper that ran out since the page was opened is now asked for too.
      reload();
    },
  });

  if (!token || error?.reason === "not_found") return <DeadLink />;
  if (error || reviewError) {
    return (
      <Frame>
        <QueryError title={(error ?? reviewError).message} onRetry={refetch} />
      </Frame>
    );
  }
  if (isPending || ((flaggedOnly || rejected) && !review)) {
    return (
      <Frame>
        <PageLoading label="your application" />
      </Frame>
    );
  }

  const current = values();
  const notes = new Map((review?.flagged ?? []).map((f) => [f.paper_id, f.note]));
  // Returned (each with its note) or Expired: only the flagged papers.
  const shown = flaggedOnly ? data.papers.filter((p) => notes.has(p.id)) : data.papers;
  const unsent = new Set((review?.flagged ?? []).filter((f) => f.sent === false).map((f) => f.paper_id));
  const canSend = data.can_edit || flaggedOnly;
  // A warning only: submitting is not blocked, and the certificate then runs for a year at most.
  const undated = shown.filter((p) => p.expires && p.can_edit && !unsent.has(p.id) && p.file && !p.file.expiry_date);

  return (
    <Frame>
      <header className="space-y-1">
        <p className="text-label font-bold uppercase tracking-wider text-muted-foreground">
          Supplier Accreditation · {APPLICANT_KIND_LABELS[data.kind]}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-black tracking-tight text-foreground">{data.company_name}</h1>
          <StatusBadge label={ACCREDITATION_STATUS_LABELS[data.status]} theme={ACCREDITATION_STATUS_THEMES[data.status]} />
        </div>
        <p className="text-sm text-muted-foreground">
          {data.can_edit
            ? "Fill in your details, attach your papers, then submit. You can save and come back later with the same link."
            : returned
              ? "Some papers need fixing. Replace the files below, then send them again."
              : expired
                ? shown.length > 0
                  ? "Your accreditation has expired. Send current copies of the papers below to renew it."
                  : "Your accreditation has expired. No paper needs sending again: press the button to ask for renewal."
                : "Keep this link: it shows where your application stands."}
        </p>
      </header>

      {data.status === "approved" && <CertificateButton className="w-full" certificate={() => service.certificate(token)} />}

      {review?.rejected_reason && (
        <section className="space-y-1 rounded-xl border border-border bg-card p-3">
          <h2 className="text-sm font-bold text-foreground">Why it was rejected</h2>
          <p className="break-words text-sm text-foreground">{review.rejected_reason}</p>
        </section>
      )}

      {!flaggedOnly && (
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <h2 className="text-base font-bold text-foreground">Company details</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          {ACCREDITATION_DETAIL_FIELDS.map((field) => (
            <Input
              key={field.key}
              label={field.label}
              maxLength={500}
              disabled={!data.can_edit}
              value={current[field.key]}
              placeholder={field.bank ? savedHint(data.bank?.[field.key]) : undefined}
              onChange={(e) => {
                setSaved(false);
                setEdits((prev) => ({ ...prev, [field.key]: e.target.value }));
              }}
            />
          ))}
        </div>
        {Object.keys(data.bank ?? {}).length > 0 && (
          <p className="text-xs text-muted-foreground">
            Saved bank details are not shown again on this link.{data.can_edit ? " Leave a field blank to keep it." : ""}
          </p>
        )}
        {data.can_edit && (
          <div className="flex items-center gap-3">
            <Button type="submit" variant="outline" disabled={save.isPending}>
              Save details
            </Button>
            {saved && <span className="text-sm text-muted-foreground">Saved</span>}
          </div>
        )}
      </form>
      )}

      {ACCREDITATION_GROUPS.map((group) => {
        const papers = shown.filter((p) => p.group_no === group.no);
        if (papers.length === 0) return null;
        return (
          <section key={group.no} className="space-y-2">
            <h2 className="text-base font-bold text-foreground">{group.label}</h2>
            <ul className="space-y-2">
              {papers.map((paper) => (
                <SupplierPaper
                  key={paper.id}
                  token={token}
                  paper={paper}
                  note={notes.get(paper.id)}
                  dateLocked={unsent.has(paper.id)}
                  onChanged={reload}
                />
              ))}
            </ul>
          </section>
        );
      })}

      {canSend && (
        <div className="space-y-3 pb-8">
          <p className="text-xs text-muted-foreground">PDF, JPG or PNG, up to 10 MB each.</p>
          {problem && (
            <div role="alert" className="rounded-xl border border-border bg-card p-3 text-sm text-destructive">
              <p className="font-semibold">{problem}</p>
              {missing.length > 0 && (
                <ul className="mt-1 list-disc pl-5">
                  {missing.map((label) => (
                    <li key={label}>{label}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {undated.length > 0 && (
            <div role="status" className="rounded-xl border border-border bg-card p-3 text-sm text-foreground">
              <p className="font-semibold">These papers have no expiry date. You can still send, but please check them.</p>
              <ul className="mt-1 list-disc pl-5">
                {undated.map((p) => (
                  <li key={p.id}>{p.label}</li>
                ))}
              </ul>
            </div>
          )}
          <Button type="button" className="w-full" disabled={submit.isPending} onClick={() => submit.mutate()}>
            {returned ? "Send again" : expired ? "Send for renewal" : "Submit application"}
          </Button>
        </div>
      )}
    </Frame>
  );
}
