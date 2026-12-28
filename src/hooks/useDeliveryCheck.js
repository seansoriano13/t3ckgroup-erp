import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";

import { useAuth } from "../context/AuthContext";
import { enqueue, flush } from "../lib/deliveryQueue";
import { putPhoto, queuedCheckIds, readQueue, readSnapshot, writeSnapshot } from "../lib/deliveryStore";
import { deliveryService } from "../services/deliveryService";
import { DELIVERY_PHOTO_MAX_BYTES, DELIVERY_STATE } from "../constants/deliveries";
import { applyOps, lineState } from "../utils/deliveryCheck";

export const deliveryKey = (opportunityId) => ["delivery-check", opportunityId];

/** Typing is kept on the phone at once and sent after a short pause. */
const SEND_AFTER_MS = 400;
const RETRY_MS = 15_000;

export const SYNC = { SENT: "sent", SENDING: "sending", WAITING: "waiting" };

const countWaiting = (userId) => queuedCheckIds(userId).reduce((n, id) => n + readQueue(userId, id).length, 0);

/** The server's copy with one sent change folded in, so the screen doesn't step back while it re-reads. */
function withSent(data, op) {
  if (!data) return data;
  return {
    ...data,
    checks: data.checks.map((check) => {
      if (check.id !== op.checkId) return check;
      if (op.type === "save") {
        return { ...check, state: op.outcome, saved_at: op.at, missing_note: op.note };
      }
      return op.type === "line" ? applyOps(check, [op]) : check;
    }),
  };
}

/** One SOR's delivery check on this phone: what to show, how to change it, and whether it has been sent. */
export function useDeliveryCheck(opportunityId) {
  const { user } = useAuth();
  const userId = user?.id;
  const queryClient = useQueryClient();
  const [, setVersion] = useState(0);
  const [sync, setSync] = useState(SYNC.SENT);
  const timer = useRef(null);
  const sendRef = useRef(null);
  const redraw = useCallback(() => setVersion((v) => v + 1), []);

  const query = useQuery({
    queryKey: deliveryKey(opportunityId),
    enabled: Boolean(opportunityId && userId),
    staleTime: 0,
    // Run without a signal too: the answer then is the phone's own copy.
    networkMode: "always",
    retry: false,
    queryFn: async () => {
      try {
        const data = await deliveryService.get(opportunityId);
        writeSnapshot(userId, opportunityId, data);
        return data;
      } catch (error) {
        const kept = readSnapshot(userId, opportunityId);
        if (kept) return kept;
        throw error;
      }
    },
  });

  const send = useCallback(async () => {
    clearTimeout(timer.current);
    if (!userId) return;
    if (countWaiting(userId) === 0) {
      setSync(SYNC.SENT);
      return;
    }
    if (navigator.onLine === false) {
      setSync(SYNC.WAITING);
      return;
    }
    setSync(SYNC.SENDING);
    let changed = false;
    const { waiting } = await flush(userId, deliveryService, {
      onSent: (op) => {
        changed = true;
        const data = withSent(readSnapshot(userId, op.opportunityId), op);
        writeSnapshot(userId, op.opportunityId, data);
        queryClient.setQueryData(deliveryKey(op.opportunityId), (old) => withSent(old, op));
      },
      onRefused: (op, error) => {
        changed = true;
        toast.error(`Not kept: ${error.message.replace(/^delivery_\w+: /, "")}`);
      },
    });
    const left = countWaiting(userId);
    setSync(waiting ? SYNC.WAITING : left ? SYNC.SENDING : SYNC.SENT);
    redraw();
    if (changed && !waiting) queryClient.invalidateQueries({ queryKey: deliveryKey(opportunityId) });
    // Added while the last one was on its way.
    if (!waiting && left) timer.current = setTimeout(() => sendRef.current?.(), SEND_AFTER_MS);
  }, [userId, opportunityId, queryClient, redraw]);

  useEffect(() => {
    sendRef.current = send;
  }, [send]);

  useEffect(() => {
    const offline = () => setSync((s) => (userId && countWaiting(userId) ? SYNC.WAITING : s));
    const visible = () => document.visibilityState === "visible" && send();
    const first = setTimeout(send, 0);
    window.addEventListener("online", send);
    window.addEventListener("offline", offline);
    document.addEventListener("visibilitychange", visible);
    const retry = setInterval(send, RETRY_MS);
    return () => {
      window.removeEventListener("online", send);
      window.removeEventListener("offline", offline);
      document.removeEventListener("visibilitychange", visible);
      clearInterval(retry);
      clearTimeout(first);
      clearTimeout(timer.current);
    };
  }, [send, userId]);

  const data = query.data ?? null;
  const checks = (data?.checks ?? []).map((check) => applyOps(check, userId ? readQueue(userId, check.id) : []));
  const openCheck = checks.find((c) => c.state === DELIVERY_STATE.OPEN) ?? null;

  const queue = (op) => {
    try {
      enqueue(userId, { opportunityId, checkId: openCheck.id, ...op });
    } catch {
      toast.error("This phone couldn't keep that change. Free some space and try again.");
      return false;
    }
    redraw();
    setSync(navigator.onLine === false ? SYNC.WAITING : SYNC.SENDING);
    clearTimeout(timer.current);
    timer.current = setTimeout(send, SEND_AFTER_MS);
    return true;
  };

  /** A time later than the line's last change, so this one is the latest. */
  const after = (previous) => new Date(Math.max(Date.now(), previous ? Date.parse(previous) + 1 : 0)).toISOString();

  const changeLine = (line, changes) =>
    queue({
      key: `line:${line.id}`,
      type: "line",
      lineId: line.id,
      at: after(line.changed_at),
      state: { ...lineState(line), ...changes },
    });

  const addExtra = ({ description, going, unit = null }) => {
    const lineId = crypto.randomUUID();
    return queue({
      key: `line:${lineId}`,
      type: "line",
      lineId,
      at: after(),
      description,
      unit,
      state: { ticked: false, counted: null, going, note: null },
    });
  };

  const addPhoto = async (line, file) => {
    if (!file?.type?.startsWith("image/")) return void toast.error("Photos only.");
    if (file.size > DELIVERY_PHOTO_MAX_BYTES) return void toast.error("A photo must be 20 MB or less.");
    const photoId = crypto.randomUUID();
    try {
      await putPhoto(photoId, file);
    } catch {
      return void toast.error("This phone couldn't keep that photo.");
    }
    queue({ key: `photo:${photoId}`, type: "photo", lineId: line.id, photoId, name: file.name, mime: file.type, size: file.size, at: after() });
  };

  const save = (outcome, { note = null, missingLineIds = [] } = {}) =>
    queue({ key: "save", type: "save", outcome, note, missingLineIds, at: after() });

  return {
    ...query,
    data,
    checks,
    openCheck,
    sync,
    changeLine,
    addExtra,
    addPhoto,
    save,
  };
}
