import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download } from "lucide-react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/button";
import EmptyState from "@/components/ui/EmptyState";
import PageLoading from "@/components/ui/PageLoading";
import QueryError from "@/components/ui/QueryError";
import { SelectField } from "@/components/ui/SelectField";
import { Tooltip } from "@/components/ui/Tooltip";
import { formatManilaDateTime, manilaToday } from "@/lib/manilaDate.js";
import { yearlyRecordService } from "@/services/yearlyRecordService";
import { downloadBytes, downloadLink } from "@/utils/xlsx";
import { zipStored } from "../../../supabase/functions/_shared/xlsx.js";
import SettingsCard from "./SettingsCard";

const KEY = ["yearly-record"];
/** How often the page asks again while a record is being made. */
const POLL_MS = 3000;
/** And while it is at the PDFs, which take the job much longer (#1848). */
const PDF_POLL_MS = 30_000;
/** The forms the job makes PDFs of. */
const PDF_FORMS = 7;
/** The first year a record is made for (spec #1845). */
const FIRST_YEAR = 2026;

const inProgress = (run) => run.status === "running" && !run.stalled;

/** The years on offer, newest first, and the one picked when the page opens: the last full year. */
function yearChoices() {
  const thisYear = Number(manilaToday().slice(0, 4));
  const years = [];
  for (let y = thisYear; y >= FIRST_YEAR - 1; y -= 1) years.push(y);
  return { years, usual: Math.max(thisYear - 1, FIRST_YEAR) };
}

/** Every file of a record in one zip, so the browser is asked once. */
async function downloadZip(year, links) {
  const files = await Promise.all(
    links.map(async ({ name, url }) => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`${name} could not be downloaded.`);
      return { name, bytes: new Uint8Array(await response.arrayBuffer()) };
    }),
  );
  downloadBytes(`yearly-record-${year}.zip`, zipStored(files), "application/zip");
}

/** A file's row counts: the main sheet's on the line, every sheet's on hover. */
function RowCount({ counts }) {
  const entries = Object.entries(counts ?? {});
  if (!entries.length) return null;
  const [sheet, main] = entries[0];
  const unit = sheet === "PDFs" ? "PDF" : "row";
  return (
    <Tooltip content={entries.map(([sheet, n]) => `${sheet}: ${n}`).join(" · ")}>
      <span tabIndex={0} className="shrink-0 font-mono text-xs text-muted-foreground">
        {main} {main === 1 ? unit : `${unit}s`}
      </span>
    </Tooltip>
  );
}

/** What a try that is still going is doing. */
function progressText(run) {
  if (run.stage !== "pdfs") {
    const done = run.files.filter((f) => f.status === "done").length;
    return `Making file ${Math.min(done + 1, run.files.length)} of ${run.files.length}…`;
  }
  // A job picks the record up once an hour.
  if (run.waiting) return "The Excel files are made. The PDFs start within the hour.";
  return `Making the PDFs: ${run.forms.length} of ${PDF_FORMS} forms done…`;
}

/** Why a try did not become the record. */
function failureText(run) {
  if (run.status === "running") {
    if (run.stage !== "pdfs") return "Stopped part way. Make it again.";
    return run.waiting ? "The PDFs did not start. Make it again." : "Making the PDFs stopped part way. Make it again.";
  }
  // The database's own words when it kept the last record over a less complete one.
  if (run.stage === "pdfs") return run.error?.startsWith("Some PDFs could not be made") ? run.error : "The PDFs could not be made.";
  return run.failed_file ? `The ${run.failed_file} file failed.` : "It could not be finished.";
}

/** How the latest try at a year is going, when it is not the record itself. */
function Attempt({ run }) {
  if (inProgress(run)) {
    return (
      <Tooltip content="You can leave this page. The work goes on.">
        <p tabIndex={0} role="status" className="px-5 py-3 text-sm text-foreground">
          {progressText(run)}
        </p>
      </Tooltip>
    );
  }
  return (
    <Tooltip content={run.error}>
      <p tabIndex={0} role="alert" className="px-5 py-3 text-sm text-destructive">
        {failureText(run)}
      </p>
    </Tooltip>
  );
}

/** The records of a form that have no PDF, by number, so someone can print them from the app. */
function Missing({ form }) {
  return (
    <div className="border-t border-border px-5 py-3">
      <p className="text-sm text-destructive">
        {form.name}: {form.failed.length} of {form.expected} PDFs could not be made
      </p>
      <ul aria-label={`${form.name} records without a PDF`} className="mt-1 font-mono text-xs text-muted-foreground">
        {form.failed.map((number, at) => (
          <li key={`${number}-${at}`}>{number}</li>
        ))}
      </ul>
    </div>
  );
}

/** The forms of a run with a record that has no PDF. */
const shortForms = (run) => run?.forms?.filter((form) => form.failed.length) ?? [];

function YearCard({ year, current, attempt, onDownload, busy }) {
  const missing = shortForms(current);
  const listed = new Set(missing.map((form) => `${form.form}:${form.failed.join()}`));
  // A failed try's numbers too, but not a list the record already shows.
  const tried = attempt?.status === "failed" ? shortForms(attempt).filter((form) => !listed.has(`${form.form}:${form.failed.join()}`)) : [];
  return (
    <SettingsCard
      title={`${year}`}
      description={current ? `Made ${formatManilaDateTime(current.finished_at)}${current.made_by ? ` by ${current.made_by}` : ""}` : undefined}
      action={
        current && (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => onDownload(current)}>
            <Download size={14} />
            Download all
          </Button>
        )
      }
      className="overflow-hidden"
    >
      {attempt && <Attempt run={attempt} />}
      {tried.map((form) => <Missing key={form.form} form={form} />)}
      {current && (
        <ul className="divide-y divide-border border-t border-border first:border-t-0">
          {current.files.map((file) => (
            <li key={file.id} className="flex items-center gap-3 px-5 py-2.5">
              <span className="min-w-0 flex-1 text-sm text-foreground">{file.name}</span>
              <RowCount counts={file.row_counts} />
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={busy}
                onClick={() => onDownload(current, file)}
                aria-label={`Download ${file.name} ${year}`}
                title={`Download ${file.name}`}
              >
                <Download size={14} />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {missing.map((form) => <Missing key={form.form} form={form} />)}
    </SettingsCard>
  );
}

/** Settings > Yearly record (Super Admins): make a year's records into Excel files and PDFs and download them. */
export default function YearlyRecordSettings() {
  const queryClient = useQueryClient();
  const { years, usual } = yearChoices();
  const [year, setYear] = useState(usual);

  const { data, isPending, isError, refetch } = useQuery({
    queryKey: KEY,
    queryFn: yearlyRecordService.overview,
    refetchInterval: (query) => {
      const going = query.state.data?.runs?.filter(inProgress) ?? [];
      if (!going.length) return false;
      return going.every((run) => run.stage === "pdfs") ? PDF_POLL_MS : POLL_MS;
    },
  });

  const make = useMutation({
    mutationFn: yearlyRecordService.make,
    onError: (error) => toast.error(error.message || "The record could not be started."),
    onSettled: () => queryClient.invalidateQueries({ queryKey: KEY }),
  });

  const download = useMutation({
    mutationFn: async ({ run, file }) => {
      const links = await yearlyRecordService.links(run.id, file?.id ?? null);
      // An expiring link names its file itself.
      if (file) links.forEach(({ name, url }) => downloadLink(name, url));
      else await downloadZip(run.year, links);
    },
    onError: (error) => toast.error(error.message || "The download did not work."),
    // Downloading writes a history line.
    onSettled: () => queryClient.invalidateQueries({ queryKey: KEY }),
  });

  // Runs come newest first within a year, so the first one seen is the latest try.
  const byYear = new Map();
  for (const run of data?.runs ?? []) {
    const entry = byYear.get(run.year) ?? byYear.set(run.year, { latest: run }).get(run.year);
    if (run.status === "current") entry.current = run;
  }
  const making = Boolean(byYear.get(year) && inProgress(byYear.get(year).latest));

  return (
    <>
      <SettingsCard title="Yearly record" description="Excel files and PDFs of signed forms, for the records created in one year. Nothing is removed from the app.">
        <div className="flex flex-wrap items-center gap-3 px-5 py-4">
          <SelectField
            aria-label="Year"
            containerClassName="w-28"
            options={years.map((y) => ({ value: y, label: `${y}` }))}
            value={year}
            onChange={setYear}
          />
          <Button disabled={!data || make.isPending || making} onClick={() => make.mutate(year)}>
            Make yearly record
          </Button>
        </div>
      </SettingsCard>

      {isPending && <PageLoading label="yearly records" />}
      {isError && <QueryError title="The yearly records could not be loaded." onRetry={refetch} />}

      {[...byYear].map(([y, { latest, current }]) => (
        <YearCard
          key={y}
          year={y}
          current={current}
          attempt={latest.status === "current" ? null : latest}
          busy={download.isPending}
          onDownload={(run, file) => download.mutate({ run, file })}
        />
      ))}

      {data && (
        <SettingsCard title="History" className="overflow-hidden">
          {data.events.length === 0 ? (
            <EmptyState title="Nothing yet" />
          ) : (
            <ul className="divide-y divide-border">
              {data.events.map((event) => (
                <li key={event.id} className="px-5 py-2.5">
                  <p className="text-sm text-foreground">{event.detail}</p>
                  <p className="text-xs text-muted-foreground">
                    {event.actor ?? "Someone"} · {formatManilaDateTime(event.created_at)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </SettingsCard>
      )}
    </>
  );
}
