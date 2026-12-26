import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { AttachmentList } from "@/components/ui/Attachments";
import { useAuth } from "@/context/AuthContext";
import { formatManilaDateTime, formatManilaTime, isSameManilaDay, manilaToday } from "@/lib/manilaDate";
import { cn } from "@/lib/utils";
import { facilityReportsService, photoFiles } from "@/services/facilityReportsService";
import PhotoPicker from "./PhotoPicker";
import { useReportAction } from "./useFacilityReports";
import { usePhotos } from "./usePhotos";

/** The photos of a report or a history line, as small pictures that open. */
export function ReportPhotos({ photos, className }) {
  return <AttachmentList attachments={photoFiles(photos)} className={cn("[&_img]:size-16", className)} />;
}

/** The time alone for a report from today, like the ticks beside it. */
const sentAt = (at) => (isSameManilaDay(at, new Date()) ? formatManilaTime(at) : formatManilaDateTime(at));

/** Who reported, when, and what they said. `inRow` sits inside the list row's button, so it has no links. */
export function ReportLines({ report, inRow }) {
  return report.people.map((p) => (
    <span key={p.employee_id} className="block w-full text-xs font-normal [overflow-wrap:anywhere]">
      <span className="block text-muted-foreground">
        {p.person?.name ?? "Someone"} · {sentAt(p.created_at)}
      </span>
      {p.note && <span className="block whitespace-pre-line text-foreground">{p.note}</span>}
      {!inRow && <ReportPhotos photos={p.photos} className="mt-1" />}
    </span>
  ));
}

function ReportForm({ area, onDone }) {
  const { user } = useAuth();
  const photos = usePhotos(user?.id);
  const [note, setNote] = useState("");
  const send = useReportAction(
    async () => facilityReportsService.report(area.id, note.trim() || null, await photos.upload()),
    { done: "Reported.", onDone },
  );
  return (
    <div className="space-y-3 rounded-xl border border-border p-3">
      <PhotoPicker label="Photos (optional)" photos={photos} disabled={send.isPending} />
      <Textarea
        label="Note (optional)"
        value={note}
        maxLength={500}
        onChange={(e) => setNote(e.target.value)}
        disabled={send.isPending}
      />
      <div className="flex gap-2">
        <Button type="button" variant="ghost" className="h-12" onClick={onDone} disabled={send.isPending}>
          Cancel
        </Button>
        <Button type="button" className="h-12 flex-1" onClick={() => send.mutate()} disabled={send.isPending}>
          Send report
        </Button>
      </div>
    </div>
  );
}

function CloseReport({ report }) {
  const { user } = useAuth();
  const photos = usePhotos(user?.id);
  const close = useReportAction(async () =>
    facilityReportsService.close(report.id, manilaToday(), await photos.upload()),
  );
  return (
    <div className="space-y-2">
      <PhotoPicker label="After photo (optional)" photos={photos} disabled={close.isPending} />
      <Button
        type="button"
        variant="primary"
        className="h-12 w-full text-sm font-semibold"
        onClick={() => close.mutate()}
        disabled={close.isPending}
      >
        Mark clean
      </Button>
    </div>
  );
}

/** The report part of an area's details: today only. */
export default function AreaReport({ area, report, past, canTick, writing, setWriting }) {
  const { user } = useAuth();
  const takeBack = useReportAction(() => facilityReportsService.takeBack(report.id));
  if (past) return null;
  const mine = report?.people.some((p) => p.employee_id === user?.id);

  return (
    <div className="space-y-3">
      {report && (
        <section aria-label="Open report" className="space-y-2 rounded-xl border border-amber-6 bg-amber-2 p-3">
          <ReportLines report={report} />
        </section>
      )}
      {report && canTick && !writing && <CloseReport key={report.id} report={report} />}
      {area.active &&
        (writing ? (
          <ReportForm area={area} onDone={() => setWriting(false)} />
        ) : (
          <Button type="button" variant="outline" className="h-12 w-full text-sm font-semibold" onClick={() => setWriting(true)}>
            {report ? "Add to the report" : "Needs cleaning"}
          </Button>
        ))}
      {mine && !writing && (
        <Button type="button" variant="ghost" className="h-12 w-full" onClick={() => takeBack.mutate()} disabled={takeBack.isPending}>
          Take back my report
        </Button>
      )}
    </div>
  );
}
