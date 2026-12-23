import { floorLabel, weekdaysText } from "./facilityStatus";

const switched = {
  name: (c) => `renamed it from "${c.from}" to "${c.to}"`,
  floor: (c) => `changed the floor from ${c.from == null ? "none" : floorLabel(c.from)} to ${c.to == null ? "none" : floorLabel(c.to)}`,
  weekdays: (c) => `changed the schedule from ${weekdaysText(c.from)} to ${weekdaysText(c.to)}`,
  map_room: () => "changed its room on the map",
};

/**
 * One facility_events row in plain words, without the person: "marked it clean".
 * Later tickets add kinds; one with no words here still reads as its kind.
 */
export function facilityEventText(event) {
  const detail = event.detail ?? {};
  switch (event.kind) {
    case "ticked":
      return detail.from === "skipped" ? "marked it clean after it was skipped" : "marked it clean";
    case "unticked":
      return "undid the clean mark";
    case "area_added":
      return "added the area";
    case "area_changed":
      return Object.entries(detail)
        .map(([field, change]) => switched[field]?.(change))
        .filter(Boolean)
        .join(", ") || "changed the area";
    case "map_saved":
      return "saved the office map";
    case "area_retired":
      return "retired the area";
    case "area_restored":
      return "restored the area";
    default:
      return event.kind.replace(/_/g, " ");
  }
}
