import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Camera, Check, ChevronDown, ImageIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { FileInput } from "@/components/ui/FileInput";
import { Image } from "@/components/ui/image";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import WarningLine from "@/components/ui/WarningLine";
import { cn } from "@/lib/utils";
import { deliveryService } from "@/services/deliveryService";
import { isShort, qtyLabel, stillToSend } from "@/utils/deliveryCheck";

function Photo({ photo }) {
  const { data: url } = useQuery({
    queryKey: ["delivery-photo", photo.storage_path],
    queryFn: () => deliveryService.photoUrl(photo.storage_path),
    staleTime: 30 * 60 * 1000,
  });
  return (
    <li>
      <Button
        type="button"
        variant="outline"
        className="size-16 overflow-hidden p-0"
        aria-label={`Open ${photo.file_name}`}
        disabled={!url}
        onClick={() => window.open(url, "_blank", "noopener")}
      >
        {url ? <Image src={url} alt={photo.file_name} className="size-full object-cover" /> : <ImageIcon size={20} />}
      </Button>
    </li>
  );
}

/** A number box that keeps what is being typed and reports it once it is a quantity. */
function QtyInput({ value, max, onValue, label, className }) {
  const [draft, setDraft] = useState(null);
  return (
    <Input
      aria-label={label}
      inputMode="decimal"
      className={cn("h-11 text-center text-base tabular-nums", className)}
      value={draft ?? (value ?? "")}
      onFocus={(e) => e.target.select()}
      onBlur={() => setDraft(null)}
      onChange={(e) => {
        const text = e.target.value.replace(",", ".");
        if (!/^\d*\.?\d*$/.test(text)) return;
        setDraft(text);
        if (text === "" || text === ".") return onValue(null);
        onValue(max == null ? Number(text) : Math.min(Number(text), max));
      }}
    />
  );
}

/** One thing to load: a big tick, the count, and under "More" the quantity going, a note and photos. */
export default function DeliveryLine({ line, repairs, disabled, onChange, onPhoto }) {
  const [more, setMore] = useState(false);
  const most = stillToSend(line);
  const inside = line.kind === "inclusion";

  const tick = () =>
    onChange({ ticked: !line.ticked, counted: !line.ticked && line.counted == null ? Number(line.going) : line.counted });

  return (
    <li
      className={cn(
        "rounded-xl border bg-card p-3 transition-colors",
        line.ticked ? "border-green-7 bg-green-a2" : "border-border",
        inside && "ml-4 md:ml-8",
      )}
    >
      <div className="flex items-start gap-3">
        <Button
          type="button"
          variant="outline"
          aria-pressed={line.ticked}
          aria-label={`${line.ticked ? "Untick" : "Tick"} ${line.description}`}
          disabled={disabled}
          onClick={tick}
          className={cn("size-12 shrink-0 rounded-xl", line.ticked && "border-green-9 bg-green-9 text-white hover:bg-green-10 hover:text-white")}
        >
          <Check size={24} strokeWidth={3} className={cn("size-6", !line.ticked && "opacity-15")} />
        </Button>

        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="break-words text-sm font-semibold text-foreground">{line.description}</p>
          <p className="text-sm text-muted-foreground tabular-nums">
            <span className="font-bold text-foreground">{qtyLabel(line.going, line.unit)}</span> going today
            {line.kind !== "extra" && (Number(line.sent_before) > 0 || Number(line.going) < Number(line.promised)) && (
              <> of {Number(line.promised)}</>
            )}
            {Number(line.sent_before) > 0 && <> · {Number(line.sent_before)} sent before</>}
          </p>
          {inside && line.parent_label && <p className="break-words text-xs text-muted-foreground">Comes with {line.parent_label}</p>}
          {line.kind === "extra" && <p className="text-xs text-muted-foreground">Added for this trip</p>}
          {repairs.map((r, i) => (
            <WarningLine key={i} className="break-words">
              In repair: {r.fault}
            </WarningLine>
          ))}
          {line.note && !more && <p className="break-words text-xs text-muted-foreground">Note: {line.note}</p>}
        </div>

        <div className="w-16 shrink-0 space-y-1 text-center">
          {disabled ? (
            <p className="flex h-11 items-center justify-center text-base tabular-nums">{line.counted ?? "-"}</p>
          ) : (
            <QtyInput label={`Count of ${line.description}`} value={line.counted} onValue={(counted) => onChange({ counted })} />
          )}
          <p className="text-[11px] text-muted-foreground">Count</p>
        </div>
      </div>

      {isShort(line) && <WarningLine className="mt-1 pl-15">Short by {Number(line.going) - Number(line.counted)}</WarningLine>}

      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-expanded={more}
        onClick={() => setMore((v) => !v)}
        className="mt-1 h-10 w-full justify-start text-muted-foreground"
      >
        <ChevronDown size={14} className={cn("transition-transform", more && "rotate-180")} />
        {disabled ? "Note and photos" : "Change quantity, add note or photo"}
        {(line.photos?.length ?? 0) > 0 && <span className="ml-auto tabular-nums">{line.photos.length} photo{line.photos.length === 1 ? "" : "s"}</span>}
      </Button>

      {more && (
        <div className="space-y-3 pt-2">
          {!disabled && (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-sm text-muted-foreground">Going today</span>
                <QtyInput
                  label={`Going today: ${line.description}`}
                  className="w-24"
                  value={Number(line.going)}
                  max={most}
                  onValue={(going) => going !== null && onChange({ going })}
                />
                {most != null && <span className="text-xs text-muted-foreground tabular-nums">up to {most}</span>}
                <Button type="button" variant="outline" className="ml-auto h-11" onClick={() => onChange({ going: 0, ticked: false })}>
                  Not going today
                </Button>
              </div>
              <Textarea
                aria-label={`Note on ${line.description}`}
                placeholder="Note"
                rows={2}
                value={line.note ?? ""}
                onChange={(e) => onChange({ note: e.target.value || null })}
              />
            </>
          )}
          {disabled && line.note && <p className="break-words text-sm">{line.note}</p>}
          {(line.photos?.length ?? 0) > 0 && (
            <ul className="flex flex-wrap gap-2">
              {line.photos.map((photo) => (
                <Photo key={photo.id} photo={photo} />
              ))}
            </ul>
          )}
          {!disabled && (
            <FileInput accept="image/*" onFiles={(files) => onPhoto(files[0])} className="h-11 w-full">
              <Camera size={16} />
              Add photo
            </FileInput>
          )}
        </div>
      )}
      {line.waitingPhotos > 0 && (
        <p className="pt-1 text-xs text-muted-foreground">
          {line.waitingPhotos} photo{line.waitingPhotos === 1 ? "" : "s"} kept on this phone, not sent yet
        </p>
      )}
    </li>
  );
}
