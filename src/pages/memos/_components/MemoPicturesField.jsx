import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ImageOff, ImagePlus, Trash2 } from "lucide-react";
import { DragGrip, SortableStageList, SortableStageRow } from "@/components/flow-canvas/SortableStageList";
import { Button } from "@/components/ui/button";
import { FileInput } from "@/components/ui/FileInput";
import { Image } from "@/components/ui/image";
import { cn } from "@/lib/utils";
import { MEMO_MAX_PICTURES, MEMO_PICTURE_ACCEPT, memoService } from "@/services/memoService";

/**
 * The pictures half of the Memo form: add several, drag to reorder, replace or remove each one. `pictures` is
 * what useMemoPictures returns.
 */
export default function MemoPicturesField({ pictures, disabled }) {
  const { items } = pictures;
  const [over, setOver] = useState(false);
  const stored = items.filter((p) => p.path);
  const { data: links = [] } = useQuery({
    queryKey: ["memoPictureThumbs", stored.map((p) => p.path).sort()],
    queryFn: () => memoService.pictureLinks(stored.map(({ path, name }) => ({ path, name }))),
    enabled: stored.length > 0,
    staleTime: Infinity,
    gcTime: 0,
    placeholderData: (before) => before,
  });
  const srcOf = (p) => p.preview ?? links.find((l) => l.path === p.path)?.url ?? null;

  return (
    <section
      aria-label="Pictures"
      onDragOver={(e) => {
        // Dragging a row to reorder it is not a file.
        if (!e.dataTransfer?.types?.includes("Files")) return;
        e.preventDefault();
        if (!disabled) setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (!disabled) pictures.add([...e.dataTransfer.files]);
      }}
      className={cn("shrink-0 border-t border-border bg-card px-4 py-3 transition-colors", over && "bg-muted")}
    >
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-foreground">
            Pictures{items.length > 0 && <span className="font-normal text-muted-foreground"> ({items.length})</span>}
          </h3>
          <p className="text-xs text-muted-foreground">
            {items.length > 1 ? "Shown in this order. Drag to change it." : "JPG, PNG or WebP. Shown below the document, or on their own."}
          </p>
        </div>
        <FileInput accept={MEMO_PICTURE_ACCEPT} multiple onFiles={pictures.add} disabled={disabled || items.length >= MEMO_MAX_PICTURES} size="sm">
          <ImagePlus size={14} /> Add pictures
        </FileInput>
      </div>

      {items.length > 0 && (
        <SortableStageList items={items} onReorder={(next) => !disabled && pictures.reorder(next)}>
          <ul className="mt-3 space-y-2 lg:max-h-[34dvh] lg:overflow-y-auto lg:overscroll-contain">
            {items.map((p, i) => (
              <li key={p.id}>
                <SortableStageRow
                  id={p.id}
                  className={cn("flex items-center gap-2 rounded-lg border bg-card p-2", p.broken ? "border-destructive" : "border-border")}
                >
                  <DragGrip label={`Move picture ${i + 1}, ${p.name}`} />
                  <div className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded bg-muted">
                    {p.broken ? (
                      <ImageOff size={18} className="text-muted-foreground" aria-hidden="true" />
                    ) : (
                      srcOf(p) && <Image src={srcOf(p)} alt="" className="size-full object-cover" onError={() => pictures.markBroken(p.id)} />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-foreground">{p.name}</p>
                    {p.broken && <p className="text-xs text-red-11">This picture could not be opened. Replace or remove it.</p>}
                  </div>
                  <FileInput
                    accept={MEMO_PICTURE_ACCEPT}
                    onFiles={(files) => pictures.replace(p.id, files)}
                    disabled={disabled}
                    size="sm"
                    variant="ghost"
                    aria-label={`Replace ${p.name}`}
                  >
                    Replace
                  </FileInput>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={disabled}
                    aria-label={`Remove ${p.name}`}
                    title="Remove"
                    onClick={() => pictures.remove(p.id)}
                  >
                    <Trash2 />
                  </Button>
                </SortableStageRow>
              </li>
            ))}
          </ul>
        </SortableStageList>
      )}
    </section>
  );
}
