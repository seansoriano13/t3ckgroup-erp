import { Component, lazy, Suspense, useState } from "react";
import PageLoading from "@/components/ui/PageLoading";
import TabGroup from "@/components/ui/TabGroup";
import { floorLabel } from "@/utils/facilityStatus";
import { areasByRoom } from "@/utils/officeMap";

// The 3D library comes with this chunk, so no other page fetches it.
const OfficeModel = lazy(() => import("./OfficeModel"));

/** A model that cannot load or draw is taken away, and the list has the page. */
class Unless3D extends Component {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    console.log("MAPERR", arguments[0]?.stack);
    this.props.onUnavailable();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** Every drawn room of every floor, each with the list entry tied to it, if any. */
function roomsOf(maps, entries) {
  return maps.flatMap(({ floor, layout }) => {
    const tied = areasByRoom(floor, entries);
    return layout.rooms.map((room) => ({ id: `${floor}/${room.key}`, floor, room, entry: tied.get(room.key) ?? null }));
  });
}

/** The office as a scale model (#1816): a tab per drawn floor, and Both floors. */
export default function OfficeMap({ maps, entries, past, selected, onPick, onUnavailable }) {
  const [view, setView] = useState(maps[0].floor);
  const floors = maps.map((m) => m.floor);

  // A chosen area on another floor brings its floor up.
  const [seen, setSeen] = useState(null);
  if ((selected?.id ?? null) !== seen) {
    setSeen(selected?.id ?? null);
    if (selected && view !== "all" && floors.includes(selected.floor)) setView(selected.floor);
  }
  const shown = view === "all" || floors.includes(view) ? view : floors[0];

  const tabs = floors.map((floor) => ({ value: floor, label: floorLabel(floor) }));
  if (floors.length > 1) tabs.push({ value: "all", label: floors.length > 2 ? "All floors" : "Both floors" });

  return (
    <section aria-label="Office map" className="space-y-2">
      <TabGroup label="Floor" tabs={tabs} activeTab={shown} onChange={setView} />
      <div className="relative h-[70dvh] min-h-80 overflow-hidden rounded-xl border border-border bg-[radial-gradient(ellipse_at_45%_40%,var(--mauve-1),var(--mauve-3)_70%,var(--mauve-5))] lg:h-[calc(100dvh-16rem)] lg:min-h-[26rem]">
        <Unless3D onUnavailable={onUnavailable}>
          <Suspense fallback={<PageLoading label="map" />}>
            <OfficeModel
              maps={maps}
              view={shown}
              rooms={roomsOf(maps, entries)}
              past={past}
              selectedId={selected?.id ?? null}
              onPick={onPick}
              onUnavailable={onUnavailable}
            />
          </Suspense>
        </Unless3D>
      </div>
    </section>
  );
}

