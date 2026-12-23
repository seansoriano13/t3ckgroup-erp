import { useState } from "react";
import { CircleCheck, CircleDashed, CircleX, ExternalLink, FileText } from "lucide-react";

import { DecisionButtons, DeclineRemarks } from "@/components/accreditation/PaperDecision";
import StatusBadge from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { FileInput } from "@/components/ui/FileInput";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/SelectField";
import { Tooltip } from "@/components/ui/Tooltip";
import {
  ACCREDITATION_ACCEPT,
  ACCREDITATION_RESULTS,
  ACCREDITATION_VERDICT_LABELS,
  ACCREDITATION_VERDICT_THEMES,
} from "@/constants/accreditation";
import { STATUS_THEME } from "@/constants/statusTheme";
import { formatDate, formatDateOnly } from "@/utils/formatDate";

const RESULT_THEMES = { pass: STATUS_THEME.GREEN, flag: STATUS_THEME.RED, not_done: STATUS_THEME.GREY };

/** Where the paper stands, readable down the left edge of the list. */
function PaperMark({ verdict, hasFile }) {
  if (verdict === "ok") return <CircleCheck aria-hidden className="mt-px size-5 shrink-0 text-green-11" />;
  if (verdict === "needs_fix") return <CircleX aria-hidden className="mt-px size-5 shrink-0 text-red-11" />;
  if (hasFile) return <FileText aria-hidden className="mt-px size-5 shrink-0 text-muted-foreground" />;
  return <CircleDashed aria-hidden className="mt-px size-5 shrink-0 text-mauve-8" />;
}

/** One paper of a record window: its file, its answer and what this person may do with it. */
export default function AccreditationPaperRow({
  paper,
  answer,
  mayOpen,
  mayVerdict,
  mayDate,
  mayStaff,
  busy,
  onOpen,
  onApprove,
  onDecline,
  onExpiry,
  onUpload,
  onResult,
}) {
  // null: the answer is shown. "choose": answering again. "decline": writing the remarks.
  const [step, setStep] = useState(null);
  const file = paper.file;
  const removed = Boolean(file?.removed_at);
  const verdict = file?.verdict ?? answer?.verdict;
  const hasFile = Boolean(file) || Boolean(answer?.has_file);
  const resultLabel = ACCREDITATION_RESULTS.find((r) => r.value === paper.result)?.label;
  const mayAnswer = mayVerdict && Boolean(file) && !removed;
  const answering = mayAnswer && step !== "decline" && (!verdict || step === "choose");

  return (
    <li data-testid={`paper-${paper.label}`} className="flex gap-3 px-3.5 py-3">
      <PaperMark verdict={verdict} hasFile={hasFile} />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {/* Its own line on a phone: beside the badge and Open the name was a narrow column. */}
          <div className="min-w-0 flex-1 max-sm:basis-full">
            <p className="text-sm font-medium text-foreground">
              {paper.label}
              {!paper.required && <span className="font-normal text-muted-foreground"> (optional)</span>}
            </p>
            <p className="break-all text-xs text-muted-foreground">
              {mayOpen ? (
                <>
                  <span>{removed ? `File removed ${formatDate(file.removed_at)}` : (file?.file_name ?? "No file")}</span>
                  {file?.expiry_date && !mayDate && !removed && <span>{` · expires ${formatDateOnly(file.expiry_date)}`}</span>}
                </>
              ) : (
                <Tooltip content="Only the roles set to open this group see its files.">
                  <span>Hidden</span>
                </Tooltip>
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {mayOpen && file && !removed && (
              <Button type="button" variant="outline" size="sm" className="max-sm:h-9" onClick={() => onOpen(file.path)}>
                <ExternalLink />
                Open
              </Button>
            )}
            {answering && (
              <DecisionButtons
                busy={busy}
                onApprove={() => {
                  setStep(null);
                  onApprove();
                }}
                onDecline={() => setStep("decline")}
              />
            )}
            {step === "choose" && (
              <Button type="button" variant="ghost" size="sm" className="text-muted-foreground max-sm:h-9" onClick={() => setStep(null)}>
                Cancel
              </Button>
            )}
            {hasFile && !paper.staff_only && !answering && step !== "decline" && (
              <StatusBadge
                label={ACCREDITATION_VERDICT_LABELS[verdict] ?? "Not checked"}
                theme={ACCREDITATION_VERDICT_THEMES[verdict] ?? STATUS_THEME.GREY}
              />
            )}
            {mayAnswer && verdict && step === null && (
              <Button type="button" variant="ghost" size="sm" className="text-muted-foreground max-sm:h-9" disabled={busy} onClick={() => setStep("choose")}>
                Change
              </Button>
            )}
            {paper.has_result && <StatusBadge label={resultLabel ?? "No result"} theme={RESULT_THEMES[paper.result] ?? STATUS_THEME.GREY} />}
          </div>
        </div>
        {file?.verdict && step !== "decline" && (
          <div className="text-xs text-muted-foreground">
            {file.verdict_note && <p className="break-words text-[13px] text-foreground">{file.verdict_note}</p>}
            <p>{[file.reviewer?.name, file.verdict_at && formatDate(file.verdict_at)].filter(Boolean).join(" · ")}</p>
          </div>
        )}
        {mayAnswer && step === "decline" && (
          <DeclineRemarks
            paper={paper}
            busy={busy}
            onCancel={() => setStep(null)}
            // Kept open until the decline is saved, so a failed one does not lose the remarks.
            onConfirm={(remarks) => onDecline(remarks, () => setStep(null))}
          />
        )}
        {((mayDate && file && paper.expires) || mayStaff) && (
          <div className="flex flex-wrap items-center gap-2">
            {mayDate && file && paper.expires && (
              <Input
                key={file.expiry_date ?? ""}
                type="date"
                label="Expiry date"
                containerClassName="sm:w-52"
                defaultValue={file.expiry_date ?? ""}
                // Saved on leaving the field, so typing a year is not sent digit by digit.
                onBlur={(e) => {
                  if (e.target.value !== (file.expiry_date ?? "")) onExpiry(e.target.value);
                }}
              />
            )}
            {mayStaff && (
              <>
                <FileInput accept={ACCREDITATION_ACCEPT} disabled={busy} onFiles={([picked]) => onUpload(picked)}>
                  {file ? "Replace file" : "Choose file"}
                </FileInput>
                {paper.has_result && (
                  <SelectField
                    aria-label={`${paper.label} result`}
                    placeholder="Result"
                    options={ACCREDITATION_RESULTS}
                    value={paper.result ?? ""}
                    onChange={onResult}
                    disabled={busy}
                    size="sm"
                    className="w-32"
                  />
                )}
              </>
            )}
          </div>
        )}
      </div>
    </li>
  );
}
