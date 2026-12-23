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
  onOk,
  onNeedsFix,
  onExpiry,
  onUpload,
  onResult,
}) {
  const file = paper.file;
  const removed = Boolean(file?.removed_at);
  const verdict = file?.verdict ?? answer?.verdict;
  const hasFile = Boolean(file) || Boolean(answer?.has_file);
  const resultLabel = ACCREDITATION_RESULTS.find((r) => r.value === paper.result)?.label;

  return (
    <li data-testid={`paper-${paper.label}`} className="space-y-1 px-3 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {/* Its own line on a phone: beside the badge and Open the name was a narrow column. */}
        <div className="min-w-0 flex-1 max-sm:basis-full">
          <p className="text-sm text-foreground">
            {paper.label}
            {!paper.required && <span className="text-muted-foreground"> (optional)</span>}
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
        {hasFile && !paper.staff_only && (
          <StatusBadge
            label={ACCREDITATION_VERDICT_LABELS[verdict] ?? "Not checked"}
            theme={ACCREDITATION_VERDICT_THEMES[verdict] ?? STATUS_THEME.GREY}
          />
        )}
        {paper.has_result && <StatusBadge label={resultLabel ?? "No result"} theme={RESULT_THEMES[paper.result] ?? STATUS_THEME.GREY} />}
        {mayOpen && file && !removed && (
          <Button type="button" variant="outline" size="sm" onClick={() => onOpen(file.path)}>
            Open
          </Button>
        )}
      </div>
      {file?.verdict && (
        <p className="text-xs text-muted-foreground">
          {file.verdict_note && <span className="text-foreground">{`${file.verdict_note} · `}</span>}
          {[file.reviewer?.name, file.verdict_at && formatDate(file.verdict_at)].filter(Boolean).join(" · ")}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {mayVerdict && file && (
          <>
            <Button type="button" variant="outline" size="sm" disabled={busy || file.verdict === "ok"} onClick={onOk}>
              OK
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onNeedsFix}>
              Needs fix
            </Button>
          </>
        )}
        {mayDate && file && paper.expires && (
          <Input
            key={file.expiry_date ?? ""}
            type="date"
            label="Expiry date"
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
    </li>
  );
}
