import { useQuery } from "@tanstack/react-query";
import { Camera, Play, X } from "lucide-react";
import toast from "react-hot-toast";

import { Button } from "@/components/ui/button";
import { FileInput } from "@/components/ui/FileInput";
import { Image } from "@/components/ui/image";
import { TRANSMITTAL_EVIDENCE_KIND } from "@/constants/transmittals";
import { useAuth } from "@/context/AuthContext";
import { repairService } from "@/services/repairService";
import { transmittalService } from "@/services/transmittalService";

import { repairKeys } from "./repairKeys";
import { useRepairAction } from "./useRepairAction";

/** One picture from a private bucket, opened in a new tab. A video shows as a play tile. */
function Thumb({ file, urlOf, onRemove }) {
  const { data: url } = useQuery({
    queryKey: ["repairs", "file-url", file.storage_path],
    queryFn: () => urlOf(file.storage_path),
    staleTime: 30 * 60 * 1000,
  });
  const open = async () => {
    try {
      window.open(url ?? (await urlOf(file.storage_path)), "_blank", "noopener");
    } catch {
      toast.error("The file could not be opened.");
    }
  };

  return (
    <li className="relative">
      <Button
        type="button"
        variant="outline"
        onClick={open}
        aria-label={`Open ${file.file_name}`}
        className="size-20 overflow-hidden p-0"
      >
        {file.kind === TRANSMITTAL_EVIDENCE_KIND.VIDEO ? (
          <Play size={20} />
        ) : url ? (
          <Image src={url} alt={file.file_name} className="size-full object-cover" />
        ) : (
          <Camera size={20} />
        )}
      </Button>
      {onRemove && (
        <Button type="button" variant="secondary" size="icon-sm" className="absolute -right-2 -top-2 rounded-full" onClick={onRemove} aria-label={`Remove ${file.file_name}`}>
          <X size={12} />
        </Button>
      )}
    </li>
  );
}

const caption = "text-label font-bold uppercase tracking-wider text-muted-foreground";

/** The checking's photos of the item's Transmittal, then the ones added on the item. */
export default function RepairPhotos({ item, canAdd }) {
  const { user } = useAuth();
  const { busy, run } = useRepairAction();
  const slip = useQuery({
    queryKey: repairKeys.slipPhotos(item.transmittalId),
    queryFn: () => repairService.slipPhotos(item.transmittalId),
    enabled: Boolean(item.transmittalId),
  });
  const own = useQuery({ queryKey: repairKeys.photos(item.id), queryFn: () => repairService.photos(item.id) });
  const slipFiles = slip.data ?? [];
  const ownFiles = own.data ?? [];

  const add = async (files) => {
    for (const file of Array.from(files ?? [])) {
      const { ok } = await run(() => repairService.addPhoto(item.id, file));
      if (!ok) return;
    }
  };

  return (
    <section className="space-y-3" aria-label="Photos">
      <h3 className={caption}>Photos</h3>
      {slipFiles.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">From the checking</p>
          <ul className="flex flex-wrap gap-3">
            {slipFiles.map((file) => (
              <Thumb key={file.id} file={file} urlOf={(path) => transmittalService.evidenceUrl(path)} />
            ))}
          </ul>
        </div>
      )}
      {ownFiles.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">Added here</p>
          <ul className="flex flex-wrap gap-3">
            {ownFiles.map((file) => (
              <Thumb
                key={file.id}
                file={file}
                urlOf={(path) => repairService.photoUrl(path)}
                onRemove={canAdd && file.uploaded_by === user?.id ? () => run(() => repairService.removePhoto(file)) : undefined}
              />
            ))}
          </ul>
        </div>
      )}
      {(slip.isError || own.isError) && <p className="text-sm text-destructive">Some photos could not be loaded.</p>}
      {slipFiles.length + ownFiles.length === 0 && !slip.isError && !own.isError && (
        <p className="text-sm text-muted-foreground">No photos yet.</p>
      )}
      {canAdd && (
        <FileInput accept="image/*" multiple disabled={busy} onFiles={add} size="sm">
          <Camera size={14} />
          {busy ? "Adding…" : "Add photo"}
        </FileInput>
      )}
    </section>
  );
}
