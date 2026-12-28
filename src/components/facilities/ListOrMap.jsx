import { useState } from "react";
import TabGroup from "@/components/ui/TabGroup";

const VIEWS = [
  { value: "list", label: "List" },
  { value: "map", label: "Map" },
];

/** A phone shows the list, with the map behind a switch: the 3D part loads only when asked for. */
export default function ListOrMap({ list, map }) {
  const [view, setView] = useState("list");
  return (
    <div className="space-y-3">
      <TabGroup label="View" tabs={VIEWS} activeTab={view} onChange={setView} />
      {view === "map" ? map : list}
    </div>
  );
}
