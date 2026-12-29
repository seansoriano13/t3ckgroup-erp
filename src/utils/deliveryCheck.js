/** How the delivery checklist reads (#2012): pure functions over what the database sent and the queue. */

const norm = (text) => String(text ?? "").trim().replace(/\s+/g, " ").toLowerCase();

export const lineState = (line) => ({
  ticked: Boolean(line.ticked),
  counted: line.counted == null ? null : Number(line.counted),
  going: Number(line.going),
  note: line.note ?? null,
});

/** The most of a line that can go on this trip; a typed extra line has no limit. */
export const stillToSend = (line) => (line.kind === "extra" ? null : Math.max(Number(line.promised) - Number(line.sent_before), 0));

/** A check as the phone has it: the server's copy with the waiting changes on top. */
export function applyOps(check, ops) {
  const lines = check.lines.map((line) => ({ ...line, waitingPhotos: 0 }));
  let pendingSave = null;
  for (const op of ops) {
    if (op.checkId !== check.id) continue;
    const line = lines.find((l) => l.id === op.lineId);
    if (op.type === "line" && line) {
      Object.assign(line, op.state, { changed_at: op.at });
      if (line.kind === "extra") line.promised = op.state.going;
    } else if (op.type === "line" && op.description) {
      lines.push({
        id: op.lineId, kind: "extra", description: op.description, unit: op.unit, parent_label: null,
        promised: op.state.going, sent_before: 0, photos: [], missing: false, waitingPhotos: 0,
        changed_at: op.at, ...op.state,
      });
    } else if (op.type === "photo" && line) {
      line.waitingPhotos += 1;
    } else if (op.type === "save") {
      pendingSave = op;
    }
  }
  return { ...check, lines, pendingSave };
}

/** The open repairs warned on a line: those of the same product name. */
export const repairsOnLine = (line, repairs = []) => repairs.filter((r) => norm(r.product) === norm(line.description));

/** Open repairs that match no line of the check, still worth a warning. */
export const repairsElsewhere = (lines, repairs = []) =>
  repairs.filter((r) => !lines.some((l) => norm(l.description) === norm(r.product)));

export const qtyLabel = (n, unit) => [Number(n), unit].filter((v) => v !== null && v !== undefined && v !== "").join(" ");

export const isShort = (line) => line.counted != null && Number(line.counted) < Number(line.going);

/** One history line in everyday words. */
export function describeDeliveryEvent(event) {
  const detail = event.detail ?? {};
  switch (event.kind) {
    case "started":
      return "Started the check";
    case "line_added":
      return `Added ${detail.item}`;
    case "photo_added":
      return `Added a photo of ${detail.item}`;
    case "all_set":
      return "Saved as All set";
    case "missing":
      return ["Saved as Something is missing", detail.missing, detail.note].filter(Boolean).join(". ");
    case "line_changed": {
      const { from = {}, to = {} } = detail;
      const said = [];
      if (from.ticked !== to.ticked) said.push(to.ticked ? "ticked" : "unticked");
      if (from.counted !== to.counted) said.push(`counted ${to.counted ?? "nothing"}`);
      if (from.going !== to.going) said.push(`going today ${from.going} to ${to.going}`);
      if (from.note !== to.note) said.push(to.note ? `note: ${to.note}` : "note removed");
      return `${detail.item}: ${said.join(", ")}`;
    }
    default:
      return event.kind;
  }
}
