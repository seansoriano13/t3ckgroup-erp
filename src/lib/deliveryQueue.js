/**
 * The delivery checklist's offline queue (#2012). Every change is written to the phone first, then sent
 * in order. Sending twice is harmless: the database ignores what it already has, and for one line the
 * latest change by the phone's time wins.
 *
 * An op is `{ key, type: "line" | "photo" | "save", opportunityId, checkId, at, ... }`.
 */
import { deletePhoto, getPhoto, queuedCheckIds, readQueue, writeQueue } from "./deliveryStore";

/** Replaces the waiting change of the same key where it is (only its latest state is worth sending). */
export function enqueue(userId, op) {
  const ops = readQueue(userId, op.checkId);
  const index = ops.findIndex((o) => o.key === op.key);
  if (index === -1) ops.push(op);
  else ops[index] = { ...ops[index], ...op };
  writeQueue(userId, op.checkId, ops);
}

/**
 * The database said no, so sending again can't help: a refusal code from a function, or a file the
 * storage won't take. Anything else (no signal, a server or sign-in hiccup) is tried again.
 */
export function isRefusal(error) {
  if (/^(22|23)[0-9A-Z]{3}$|^42501$|^P0001$/.test(error?.code ?? "")) return true;
  return ["403", "413", "415"].includes(String(error?.statusCode ?? ""));
}

async function send(op, service) {
  if (op.type === "line") return service.putLine(op);
  if (op.type === "save") return service.save(op);
  const blob = await getPhoto(op.photoId);
  if (!blob) throw Object.assign(new Error("A photo was no longer on this phone."), { code: "P0001" });
  await service.addPhoto(op, blob);
}

/** Takes a sent op off the list, unless a newer change took its place while it was on the way. */
function finish(userId, op) {
  const ops = readQueue(userId, op.checkId);
  writeQueue(userId, op.checkId, ops.filter((o) => !(o.key === op.key && o.at === op.at)));
}

async function run(userId, service, { onSent, onRefused }) {
  for (const checkId of queuedCheckIds(userId)) {
    for (let [op] = readQueue(userId, checkId); op; [op] = readQueue(userId, checkId)) {
      let outcome;
      try {
        outcome = await send(op, service);
      } catch (error) {
        if (!isRefusal(error)) return { waiting: true };
        onRefused?.(op, error);
        outcome = "refused";
      }
      if (outcome !== "refused") onSent?.(op, outcome);
      finish(userId, op);
      if (op.type === "photo") await deletePhoto(op.photoId).catch(() => {});
    }
  }
  return { waiting: false };
}

const running = new Map();

/** Sends everything waiting for this person. Calls made while one is running share its result. */
export function flush(userId, service, handlers = {}) {
  if (!running.has(userId)) {
    running.set(userId, run(userId, service, handlers).finally(() => running.delete(userId)));
  }
  return running.get(userId);
}
