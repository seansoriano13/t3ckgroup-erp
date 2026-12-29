import { useEffect, useRef, useState } from "react";
import { Crop, FlipHorizontal2, FlipVertical2, RotateCcw, RotateCw, ZoomIn, ZoomOut } from "lucide-react";
import toast from "react-hot-toast";
import ModalShell from "@/components/ui/ModalShell";
import Spinner from "@/components/ui/Spinner";
import { Button } from "@/components/ui/button";
import { Image } from "@/components/ui/image";
import { cn } from "@/lib/utils";
import { PLAIN_EDIT, flipEdit, isPlainEdit, moveCrop, renderPictureEdit, resizeCrop, shapeCrop, turnEdit, turnedSize } from "@/utils/pictureEdit";

const SHAPES = [
  { label: "Free", ratio: null },
  { label: "Square", ratio: 1 },
  { label: "4:3", ratio: 4 / 3 },
  { label: "3:4", ratio: 3 / 4 },
  { label: "16:9", ratio: 16 / 9 },
];
const MAX_ZOOM = 5;
/** Room around the picture, so the handles on its edge can be grabbed. */
const PADDING = 24;
const NUDGE = 0.01;

// Where each handle sits and how it looks. The box around it is the part a finger can hit.
const HANDLES = {
  nw: "left-0 top-0 cursor-nwse-resize",
  n: "left-1/2 top-0 cursor-ns-resize",
  ne: "left-full top-0 cursor-nesw-resize",
  e: "left-full top-1/2 cursor-ew-resize",
  se: "left-full top-full cursor-nwse-resize",
  s: "left-1/2 top-full cursor-ns-resize",
  sw: "left-0 top-full cursor-nesw-resize",
  w: "left-0 top-1/2 cursor-ew-resize",
};

const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
const between = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, apart: Math.hypot(a.x - b.x, a.y - b.y) });

/** The size of the element, kept up to date. */
function useSize(node) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (!node || typeof ResizeObserver === "undefined") return undefined;
    const watcher = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    watcher.observe(node);
    return () => watcher.disconnect();
  }, [node]);
  return size;
}

/**
 * Crop, turn, flip and zoom one picture. It always works on the untouched original (`blob`) and starts from
 * `edit`, how the picture was changed before, so a crop can be widened again. `onApply` gets the new file and the
 * edit, or a null edit when the picture is back to the original. Works with a mouse, a finger or the keyboard.
 */
export default function PictureEditor({ blob, name, edit: startEdit, onApply, onClose }) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    const made = URL.createObjectURL(blob);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [blob]);

  const imageRef = useRef(null);
  // State, not a ref: the window puts its content on the page a moment after this first renders.
  const [view, setViewNode] = useState(null);
  const pointers = useRef(new Map());
  const drag = useRef(null);
  const [natural, setNatural] = useState(null);
  const [edit, setEdit] = useState(startEdit ?? PLAIN_EDIT);
  const [shape, setShape] = useState(SHAPES[0]);
  const [look, setLook] = useState({ zoom: 1, x: 0, y: 0 });
  const [busy, setBusy] = useState(false);

  const room = useSize(view);
  const turned = natural ? turnedSize(natural.width, natural.height, edit.rotate) : { width: 1, height: 1 };
  const fit = Math.max(0, Math.min((room.width - PADDING * 2) / turned.width, (room.height - PADDING * 2) / turned.height));
    // The crop is kept in parts of the picture, so its shape is too.
  const ratioIn = (s, size) => (s.ratio ? (s.ratio * size.height) / size.width : null);

  const inBounds = ({ zoom, x, y }) => {
    const next = clamp(zoom, 1, MAX_ZOOM);
    const spareX = Math.max(0, (turned.width * fit * next + PADDING * 2 - room.width) / 2);
    const spareY = Math.max(0, (turned.height * fit * next + PADDING * 2 - room.height) / 2);
    return { zoom: next, x: clamp(x, -spareX, spareX), y: clamp(y, -spareY, spareY) };
  };
  const shown = inBounds(look);
  const stage = { width: turned.width * fit * shown.zoom, height: turned.height * fit * shown.zoom };

  /** Zooms around a point of the view (from its middle), so what is under it stays there. */
  const zoomTo = (from, zoom, at = { x: 0, y: 0 }, to = at) => {
    const next = clamp(zoom, 1, MAX_ZOOM);
    const grow = next / from.zoom;
    setLook(inBounds({ zoom: next, x: to.x - (at.x - from.x) * grow, y: to.y - (at.y - from.y) * grow }));
  };

  /** Where the pointer is, from the middle of the view. */
  const pointIn = (e) => {
    const box = view.getBoundingClientRect();
    return { x: e.clientX - box.left - box.width / 2, y: e.clientY - box.top - box.height / 2 };
  };

  // The wheel zooms. Added by hand, because React's own listener cannot stop the page from scrolling.
  const onWheel = useRef(null);
  useEffect(() => {
    onWheel.current = (e) => {
      e.preventDefault();
      zoomTo(shown, shown.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15), pointIn(e));
    };
  });
  useEffect(() => {
    if (!view) return undefined;
    const listen = (e) => onWheel.current(e);
    view.addEventListener("wheel", listen, { passive: false });
    return () => view.removeEventListener("wheel", listen);
  }, [view]);

  const onPointerDown = (e) => {
    if (busy || !natural || e.button > 0) return;
    view.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, pointIn(e));
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      drag.current = { mode: "pinch", start: between(a, b), view: shown };
      return;
    }
    const handle = e.target.closest("[data-handle]")?.dataset.handle;
    const whole = edit.crop.w > 0.999 && edit.crop.h > 0.999;
    const mode = handle ? "resize" : e.target.closest("[data-crop]") && !whole ? "move" : "pan";
    drag.current = { mode, handle, start: pointIn(e), crop: edit.crop, view: shown };
  };

  const onPointerMove = (e) => {
    const now = drag.current;
    if (!now || !pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, pointIn(e));
    if (now.mode === "pinch") {
      const [a, b] = [...pointers.current.values()];
      if (!b) return;
      const mid = between(a, b);
      zoomTo(now.view, now.view.zoom * (mid.apart / Math.max(1, now.start.apart)), now.start, mid);
      return;
    }
    const at = pointIn(e);
    const dx = at.x - now.start.x;
    const dy = at.y - now.start.y;
    if (now.mode === "pan") {
      setLook(inBounds({ ...now.view, x: now.view.x + dx, y: now.view.y + dy }));
      return;
    }
    const partX = dx / stage.width;
    const partY = dy / stage.height;
    setEdit((cur) => ({
      ...cur,
      crop: now.mode === "move" ? moveCrop(now.crop, partX, partY) : resizeCrop(now.crop, now.handle, partX, partY, ratioIn(shape, turned)),
    }));
  };

  const onPointerUp = (e) => {
    pointers.current.delete(e.pointerId);
    // Lifting one of two fingers ends the zoom; it never turns into a crop.
    drag.current = null;
  };

  const onKeyDown = (e) => {
    const [x, y] = { ArrowLeft: [-NUDGE, 0], ArrowRight: [NUDGE, 0], ArrowUp: [0, -NUDGE], ArrowDown: [0, NUDGE] }[e.key] ?? [];
    if (x === undefined || busy) return;
    e.preventDefault();
    setEdit((cur) => ({ ...cur, crop: e.shiftKey ? resizeCrop(cur.crop, x ? "e" : "s", x, y, ratioIn(shape, turned)) : moveCrop(cur.crop, x, y) }));
  };

  const pickShape = (next) => {
    setShape(next);
    if (next.ratio) setEdit((cur) => ({ ...cur, crop: shapeCrop(cur.crop, ratioIn(next, turned)) }));
  };

  const turn = (direction) => {
    const next = turnEdit(edit, direction);
    // A shape other than free is kept through a turn: 4:3 stays 4:3.
    const size = turnedSize(natural.width, natural.height, next.rotate);
    setEdit(shape.ratio ? { ...next, crop: shapeCrop(next.crop, ratioIn(shape, size)) } : next);
    setLook({ zoom: 1, x: 0, y: 0 });
  };

  const reset = () => {
    setEdit(PLAIN_EDIT);
    setShape(SHAPES[0]);
    setLook({ zoom: 1, x: 0, y: 0 });
  };

  const apply = async () => {
    if (isPlainEdit(edit)) {
      onApply(null, null);
      return;
    }
    setBusy(true);
    try {
      onApply(await renderPictureEdit(imageRef.current, edit, { name, type: blob.type }), edit);
    } catch (e) {
      toast.error(e.message || "The picture could not be saved. Try again.");
      setBusy(false);
    }
  };

  const off = busy || !natural;
  const tool = (label, Icon, onClick, disabled = false) => (
    <Button type="button" variant="outline" size="icon" aria-label={label} title={label} disabled={off || disabled} onClick={onClick}>
      <Icon />
    </Button>
  );

  return (
    <ModalShell
      open
      onOpenChange={(next) => !next && !busy && onClose()}
      size="wide"
      layer="dialog-over"
      step="the memo"
      className="h-[calc(100dvh-2rem)] !max-h-none sm:h-[min(46rem,calc(100dvh-4rem))] sm:w-[820px]"
      bodyClassName="gap-0 p-0"
      badge={<Crop size={11} />}
      badgeClassName="bg-muted text-muted-foreground"
      crumbs={["Pictures", name]}
      title={`Edit ${name}`}
      footerStart={
        <Button type="button" variant="ghost" size="sm" disabled={off || isPlainEdit(edit)} onClick={reset}>
          Reset to original
        </Button>
      }
      actions={
        <Button type="button" variant="primary" disabled={off} onClick={apply}>
          {busy ? "Applying…" : "Apply"}
        </Button>
      }
    >
      <div
        ref={setViewNode}
        data-testid="picture-view"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        className="relative min-h-0 flex-1 touch-none overflow-hidden bg-neutral-900 select-none"
      >
        {!natural && (
          <div role="status" className="absolute inset-0 flex items-center justify-center">
            <Spinner size="md" />
            <span className="sr-only">Opening the picture</span>
          </div>
        )}
        {url && (
          <div
            className={cn("absolute top-1/2 left-1/2 overflow-visible", !natural && "invisible")}
            style={{ width: stage.width, height: stage.height, transform: `translate(calc(-50% + ${shown.x}px), calc(-50% + ${shown.y}px))` }}
          >
            <Image
              ref={imageRef}
              src={url}
              alt={name}
              draggable={false}
              onLoad={(e) => setNatural({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
              onError={() => {
                toast.error("This picture could not be opened.");
                onClose();
              }}
              className="pointer-events-none absolute top-1/2 left-1/2 max-w-none"
              style={{
                width: (natural?.width ?? 1) * fit * shown.zoom,
                height: (natural?.height ?? 1) * fit * shown.zoom,
                transform: `translate(-50%, -50%) scale(${edit.flipH ? -1 : 1}, ${edit.flipV ? -1 : 1}) rotate(${edit.rotate}deg)`,
              }}
            />
            {/* What is left out is dimmed by one very wide shadow, cut off at the picture's edge. */}
            <div className="pointer-events-none absolute inset-0 overflow-hidden">
              <div
                className="absolute shadow-[0_0_0_9999px_rgb(0_0_0/0.6)]"
                style={{ left: `${edit.crop.x * 100}%`, top: `${edit.crop.y * 100}%`, width: `${edit.crop.w * 100}%`, height: `${edit.crop.h * 100}%` }}
              />
            </div>
            <div
              data-crop
              role="group"
              tabIndex={0}
              aria-label="Crop area. The arrow keys move it; with Shift they change its size."
              onKeyDown={onKeyDown}
              className="absolute cursor-move border border-white outline-none focus-visible:ring-2 focus-visible:ring-white"
              style={{ left: `${edit.crop.x * 100}%`, top: `${edit.crop.y * 100}%`, width: `${edit.crop.w * 100}%`, height: `${edit.crop.h * 100}%` }}
            >
              <div className="pointer-events-none absolute inset-x-0 inset-y-1/3 border-y border-white/40" />
              <div className="pointer-events-none absolute inset-x-1/3 inset-y-0 border-x border-white/40" />
              {Object.entries(HANDLES).map(([side, place]) => (
                <div
                  key={side}
                  data-handle={side}
                  className={cn("absolute flex size-10 -translate-x-1/2 -translate-y-1/2 items-center justify-center", place, side.length === 2 && "z-10")}
                >
                  <span
                    className={cn(
                      "block rounded-full bg-white shadow ring-1 ring-black/40",
                      side.length === 2 ? "size-4" : side === "n" || side === "s" ? "h-1.5 w-6" : "h-6 w-1.5",
                    )}
                  />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-border bg-card px-4 py-3">
        <div role="group" aria-label="Shape" className="flex gap-1">
          {SHAPES.map((s) => (
            <Button
              key={s.label}
              type="button"
              size="sm"
              variant={shape === s ? "secondary" : "ghost"}
              aria-pressed={shape === s}
              disabled={off}
              onClick={() => pickShape(s)}
            >
              {s.label}
            </Button>
          ))}
        </div>
        <div className="flex items-center gap-2 max-sm:w-full max-sm:justify-between">
          <div className="flex gap-1">
            {tool("Rotate left", RotateCcw, () => turn(-1))}
            {tool("Rotate right", RotateCw, () => turn(1))}
            {tool("Flip side to side", FlipHorizontal2, () => setEdit((cur) => flipEdit(cur, "h")))}
            {tool("Flip top to bottom", FlipVertical2, () => setEdit((cur) => flipEdit(cur, "v")))}
          </div>
          <div className="flex items-center gap-1">
            {tool("Zoom out", ZoomOut, () => zoomTo(shown, shown.zoom / 1.5), shown.zoom <= 1)}
            <span className="w-11 text-center text-xs font-medium text-muted-foreground tabular-nums">{Math.round(shown.zoom * 100)}%</span>
            {tool("Zoom in", ZoomIn, () => zoomTo(shown, shown.zoom * 1.5), shown.zoom >= MAX_ZOOM)}
          </div>
        </div>
      </div>
    </ModalShell>
  );
}
