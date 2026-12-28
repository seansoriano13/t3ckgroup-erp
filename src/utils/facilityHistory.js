import { floorLabel, weekdaysText } from "./facilityStatus";

const switched = {
  name: (c) => `renamed it from "${c.from}" to "${c.to}"`,
  floor: (c) => `changed the floor from ${c.from == null ? "none" : floorLabel(c.from)} to ${c.to == null ? "none" : floorLabel(c.to)}`,
  weekdays: (c) => `changed the schedule from ${weekdaysText(c.from)} to ${weekdaysText(c.to)}`,
  map_room: () => "changed its room on the map",
};

const AND = new Intl.ListFormat("en-GB");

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
    case "skipped":
      return detail.reason ? `skipped it: ${detail.reason}` : "skipped it";
    case "unskipped":
      return "undid the skip";
    case "reported":
      return "reported that it needs cleaning";
    case "report_joined":
      return "added to the report";
    case "report_closed":
      return detail.how === "tick" ? "closed the report by marking it clean" : "marked the report clean";
    case "report_reopened":
      return "reopened the report by undoing the clean mark";
    case "report_taken_back":
      return "took back their report";
    case "area_added":
      return "added the area";
    case "area_changed":
      return AND.format(Object.entries(detail).map(([field, change]) => switched[field]?.(change)).filter(Boolean)) || "changed the area";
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
