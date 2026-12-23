import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BadgeCheck, Check, Link2Off } from "lucide-react";

import CertificateButton from "@/components/accreditation/CertificateButton";
import SupplierDetails from "@/components/accreditation/SupplierDetails";
import SupplierFrame from "@/components/accreditation/SupplierFrame";
import SupplierPaper from "@/components/accreditation/SupplierPaper";
import SupplierSection from "@/components/accreditation/SupplierSection";
import SupplierSubmit from "@/components/accreditation/SupplierSubmit";
import EmptyState from "@/components/ui/EmptyState";
import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import { ACCREDITATION_DETAIL_FIELDS, ACCREDITATION_GROUPS } from "@/constants/accreditation";
import { cn } from "@/lib/utils";
import { accreditationSupplierService as service } from "@/services/accreditationSupplierService";

const INTRO = {
  draft: "Fill in your details, attach your papers, then submit. You can save and come back later with the same link.",
  submitted: "We have your application and are checking your papers. Open this link any time to see where it stands.",
  under_review: "We have your application and are checking your papers. Open this link any time to see where it stands.",
  returned: "Some papers need fixing. Replace the files below, then send them again.",
  for_approval: "Your papers passed our checks. Your application is waiting for final approval.",
  approved: "Your company is accredited by T3CKGROUP. Print your certificate below.",
  rejected: "Your application was not accepted. The reason is below.",
};
const EXPIRED = "Your accreditation has expired. Send current copies of the papers below to renew it.";
const EXPIRED_NO_PAPERS = "Your accreditation has expired. No paper needs sending again: press the button to ask for renewal.";
const SEND = { returned: "Send again", expired: "Send for renewal" };
const COUNT_WORD = { returned: "fixed", expired: "renewed" };
const paperId = (paper) => `paper-${paper.id}`;

const DeadLink = () => (
  <SupplierFrame>
    <EmptyState
      icon={Link2Off}
      title="This link does not work"
      description="Check that you opened the whole link. If it still does not work, ask your Purchasing contact for it again."
    />
  </SupplierFrame>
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
    Object.fromEntries(ACCREDITATION_DETAIL_FIELDS.map((f) => [f.key, edits[f.key] ?? (f.bank ? data?.bank : data?.details)?.[f.key] ?? ""]));
  const reset = () => {
    setProblem(null);
    setMissing([]);
    setSaved(false);
  };
  // The link never gives the saved account number back, so it is sent only when typed: a blank one
  // would erase it. Once saved, the typed one is dropped and the page shows its last four like any reopen.
  const saveDetails = async () => {
    const { account_number: typed, ...rest } = values();
    await service.save(token, typed.trim() ? { ...rest, account_number: typed } : rest);
    await reload();
    setEdits((prev) => (prev.account_number === typed ? { ...prev, account_number: undefined } : prev));
  };
  const save = useMutation({
    mutationFn: saveDetails,
    onMutate: reset,
    onSuccess: () => setSaved(true),
    onError: (e) => setProblem(e.message),
  });
  const submit = useMutation({
    // Submitting saves the typed details first, so nothing on screen is left behind.
    // A Returned application takes papers only.
    mutationFn: async () => {
      if (data.can_edit) await saveDetails();
      return service.submit(token);
    },
    onMutate: reset,
    onSuccess: reload,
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
      <SupplierFrame>
        <QueryError title={(error ?? reviewError).message} onRetry={refetch} />
      </SupplierFrame>
    );
  }
  if (isPending || ((flaggedOnly || rejected) && !review)) {
    return (
      <SupplierFrame>
        <PageLoading label="your application" />
      </SupplierFrame>
    );
  }

  const remarks = new Map((review?.flagged ?? []).map((f) => [f.paper_id, f.note]));
  // Returned (each with its remarks) or Expired: only the flagged papers.
  const shown = flaggedOnly ? data.papers.filter((p) => remarks.has(p.id)) : data.papers;
  const unsent = new Set((review?.flagged ?? []).filter((f) => f.sent === false).map((f) => f.paper_id));
  const canSend = data.can_edit || flaggedOnly;
  // Whether this paper's file is in: an old file still to be replaced does not count.
  const isIn = (p) => Boolean(p.file) && !unsent.has(p.id);
  const countOf = (papers) => {
    const needed = papers.filter((p) => flaggedOnly || p.required);
    return { done: needed.filter(isIn).length, total: needed.length };
  };
  const groups = ACCREDITATION_GROUPS.map((group) => {
    const papers = shown.filter((p) => p.group_no === group.no);
    return { ...group, id: `papers-${group.no}`, papers, ...countOf(papers) };
  }).filter((group) => group.papers.length > 0);
  // A warning only: submitting is not blocked, and the certificate then runs for a year at most.
  const undated = shown.filter((p) => p.expires && p.can_edit && !unsent.has(p.id) && p.file && !p.file.expiry_date);
  const doneWord = COUNT_WORD[data.status] ?? "added";
  const listed = (papers) => papers.map((p) => ({ id: paperId(p), label: p.label }));
  const intro = expired ? (shown.length > 0 ? EXPIRED : EXPIRED_NO_PAPERS) : INTRO[data.status];

  return (
    <SupplierFrame application={data} intro={intro}>
      <div className={cn("max-lg:flex max-lg:flex-col max-lg:gap-10 lg:grid lg:gap-10", canSend && "lg:grid-cols-[minmax(0,1fr)_17rem]")}>
        <div className="min-w-0 space-y-10">
          {data.status === "approved" && (
            <section className="flex flex-wrap items-center justify-between gap-4 border border-green-7 bg-green-2 p-4 sm:p-5">
              <p className="flex items-center gap-3 font-brand text-lg text-foreground">
                <BadgeCheck aria-hidden size={26} className="shrink-0 text-green-11" />
                Accredited supplier
              </p>
              <CertificateButton className="h-10 rounded-none px-4 font-semibold" certificate={() => service.certificate(token)} />
            </section>
          )}

          {review?.rejected_reason && (
            <SupplierSection title="Why it was rejected">
              <p className="border border-border p-4 text-sm break-words text-foreground">{review.rejected_reason}</p>
            </SupplierSection>
          )}

          {!flaggedOnly && (
            <SupplierDetails
              canEdit={data.can_edit}
              values={values()}
              bankSaved={Object.keys(data.bank ?? {}).length > 0 || Boolean(data.account_number_masked)}
              maskedAccount={data.account_number_masked}
              onEdit={(key, value) => {
                setSaved(false);
                setEdits((prev) => ({ ...prev, [key]: value }));
              }}
              onSave={() => save.mutateAsync().then(() => true, () => false)}
              saving={save.isPending}
              saved={saved}
            />
          )}

          {canSend && groups.length > 0 && (
            <p className="mb-5 text-sm text-muted-foreground">
              {!flaggedOnly && "Send every paper below, except the ones marked Optional. "}PDF, JPG or PNG, up to 10 MB each.
            </p>
          )}
          {groups.map((group) => (
            <SupplierSection
              key={group.no}
              id={group.id}
              title={group.label}
              aside={
                group.total > 0 &&
                (group.done === group.total ? (
                  <p className="flex items-center gap-1.5 text-[13px] font-semibold text-green-11">
                    <Check aria-hidden size={15} strokeWidth={2.75} />
                    {`All ${doneWord}`}
                  </p>
                ) : (
                  <p className="text-[13px] text-muted-foreground tabular-nums">{`${group.done} of ${group.total} ${doneWord}`}</p>
                ))
              }
            >
              <ul className="divide-y divide-border border border-border bg-background">
                {group.papers.map((paper) => (
                  <SupplierPaper
                    key={paper.id}
                    id={paperId(paper)}
                    token={token}
                    paper={paper}
                    note={remarks.get(paper.id)}
                    resend={unsent.has(paper.id)}
                    expired={expired}
                    missing={missing.includes(paper.label)}
                    onChanged={reload}
                  />
                ))}
              </ul>
            </SupplierSection>
          ))}
        </div>

        {canSend && (
          <SupplierSubmit
            groups={groups}
            count={countOf(shown)}
            countWord={flaggedOnly ? `papers ${doneWord}` : "required papers added"}
            problem={problem}
            missing={listed(shown.filter((p) => missing.includes(p.label)))}
            undated={listed(undated)}
            label={SEND[data.status] ?? "Submit application"}
            pending={submit.isPending}
            onSubmit={() => submit.mutate()}
          />
        )}
      </div>
    </SupplierFrame>
  );
}
