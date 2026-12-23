import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Minus, Plus, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/Tooltip";
import { statusWord } from "@/utils/facilityStatus";
import { placeLabels } from "@/utils/officeMap";
import { cn } from "@/lib/utils";
import { createOfficeModel } from "./officeModel";
import { STATUS_ICONS } from "./statusIcons";
import { useDarkTheme } from "./useDarkTheme";

const TOOLS = [
  { label: "Zoom in", icon: Plus, run: (model) => model.zoom(1.25) },
  { label: "Zoom out", icon: Minus, run: (model) => model.zoom(0.8) },
  { label: "Reset the view", icon: RotateCcw, run: (model) => model.home() },
];

// A card over its room; an icon alone when the room is small (data-mode, set as the model moves).
const LABEL =
  "group/label pointer-events-auto absolute left-0 top-0 flex h-auto w-max flex-col items-center gap-0.5 whitespace-nowrap rounded-[10px] bg-mauve-1/90 px-2.5 py-1 text-center leading-tight text-foreground shadow-md active:not-aria-[haspopup]:translate-y-0 data-[mode=tiny]:bg-transparent data-[mode=tiny]:p-1 data-[mode=tiny]:shadow-none";
const NAME = "text-[13px] font-bold group-data-[mode=small]/label:text-[11.5px] group-data-[mode=tiny]/label:hidden";
const DOTS = {
  clean: "border-green-11 bg-green-11 text-mauve-1",
  needs_cleaning: "border-amber-9 bg-amber-9 text-amber-12 dark:text-amber-1",
};

function AreaLabel({ entry, past, selected, onPick, ...props }) {
  const { area, status } = entry;
  const word = statusWord(status, { past });
  const Icon = STATUS_ICONS[status] ?? STATUS_ICONS.not_yet;
  return (
    <Tooltip content={`${area.name}: ${word}`}>
      <Button
        type="button"
        variant="ghost"
        aria-label={`${area.name}, ${word}`}
        aria-current={selected || undefined}
        onClick={() => onPick(area.id)}
        className={cn(LABEL, "hover:bg-mauve-1 data-[mode=tiny]:hover:bg-transparent", selected && "outline-2 outline-mauve-12")}
        {...props}
      >
        <span className={NAME}>{area.name}</span>
        <span className="flex items-center gap-1 text-[11.5px] font-semibold group-data-[mode=small]/label:text-[10.5px]">
          <span className={cn("grid size-4 place-items-center rounded-full border border-mauve-8 bg-mauve-1 text-mauve-11 group-data-[mode=tiny]/label:size-[22px] group-data-[mode=tiny]/label:shadow-md", DOTS[status])}>
            <Icon className="size-[11px]" aria-hidden="true" />
          </span>
          <span className="group-data-[mode=tiny]/label:hidden">{word}</span>
        </span>
      </Button>
    </Tooltip>
  );
}

/** The label's size in one mode, as the browser lays it out. */
function sizeIn(node, mode) {
  node.dataset.mode = mode;
  return [node.offsetWidth, node.offsetHeight];
}

/**
 * The 3D part of the office map: the model, a real button over each tied room, and zoom and reset.
 * `rooms` are `{ id, floor, room, entry }`. Loaded on its own, with three.js.
 */
export default function OfficeModel({ maps, view, rooms, past, selectedId, onPick, onUnavailable }) {
  const host = useRef(null);
  const model = useRef(null);
  const labels = useRef(new Map());
  const sizes = useRef(new Map());
  const latest = useRef({});
  const drawn = useRef(false);
  const [fonts, setFonts] = useState(0);
  const dark = useDarkTheme();
  const shown = rooms.filter((r) => view === "all" || r.floor === view);

  const place = () => {
    const stage = host.current;
    if (!model.current || !stage) return;
    const { view, shown, selectedId } = latest.current;
    const wanted = [];
    for (const { id, floor, room, entry } of shown) {
      const node = labels.current.get(id);
      const size = sizes.current.get(id);
      if (!node || !size) continue;
      const at = model.current.project(floor, room.label, room.w, room.h);
      node.style.visibility = at.hidden ? "hidden" : "";
      node.style.transform = `translate(${at.x}px, ${at.y}px) translate(-50%, -50%)`;
      if (at.hidden) continue;
      const chosen = !!entry && entry.area.id === selectedId;
      wanted.push({ id, x: at.x, y: at.y, roomWidth: at.w, roomHeight: at.h, priority: (chosen ? 1e9 : 0) + (entry ? 1e6 : 0) + room.w * room.h, ...size });
    }
    const modes = placeLabels(wanted, { stageWidth: stage.clientWidth, iconsOnly: view === "all" });
    for (const { id } of wanted) labels.current.get(id).dataset.mode = modes.get(id);
  };

  // Read by the model's frames, which run outside React.
  useLayoutEffect(() => {
    latest.current = { view, shown, selectedId, onPick, rooms, place };
  });

  useEffect(() => {
    try {
      model.current = createOfficeModel(host.current, {
        floors: maps,
        onPick: (areaId) => latest.current.onPick(areaId),
        onFrame: () => latest.current.place(),
      });
    } catch (err) {
      console.log("MAPERR2", err.stack);
      onUnavailable();
      return undefined;
    }
    drawn.current = false;
    document.fonts?.ready.then(() => setFonts((n) => n + 1));
    return () => {
      model.current.dispose();
      model.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [maps]);

  useEffect(() => {
    model.current?.setView(view, !drawn.current);
    drawn.current = true;
  }, [maps, view]);

  useEffect(() => {
    const byRoom = new Map(rooms.map((r) => [r.id, r.entry && { status: r.entry.status, areaId: r.entry.area.id }]));
    model.current?.paint({ dark, rooms: byRoom, selectedId });
  });

  useLayoutEffect(() => {
    for (const { id, entry } of shown) {
      const node = labels.current.get(id);
      if (!node) continue;
      const hidden = node.style.visibility;
      sizes.current.set(id, {
        full: sizeIn(node, "full"),
        small: sizeIn(node, "small"),
        // A room with no area has no icon to fall back to.
        tiny: entry ? sizeIn(node, "tiny") : [0, 0],
      });
      node.style.visibility = hidden;
    }
    place();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, rooms, past, selectedId, fonts]);

  const ref = (id) => (node) => {
    if (node) labels.current.set(id, node);
    else labels.current.delete(id);
  };

  return (
    <>
      <div ref={host} className="absolute inset-0 [&_canvas]:block [&_canvas]:cursor-grab" />
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {shown.map(({ id, room, entry }) =>
          entry ? (
            <AreaLabel key={id} ref={ref(id)} entry={entry} past={past} selected={entry.area.id === selectedId} onPick={onPick} />
          ) : (
            <span key={id} ref={ref(id)} className={cn(LABEL, "pointer-events-none text-muted-foreground data-[mode=tiny]:hidden")}>
              <span className={NAME}>{room.name}</span>
            </span>
          ),
        )}
      </div>
      <div className="absolute bottom-3 right-3 flex flex-col overflow-hidden rounded-xl border border-border bg-mauve-1">
        {TOOLS.map(({ label, icon: Icon, run }) => (
          <Button key={label} type="button" variant="ghost" size="icon" aria-label={label} title={label} onClick={() => run(model.current)} className="size-10 rounded-none">
            <Icon />
          </Button>
        ))}
      </div>
    </>
  );
}
