import { useState } from "react";

/** What the zoom follows: the piece `id` and, one at a time on a narrow space, the level `step`. It is at `start` until someone picks. */
export function useZoom(model, start) {
  const [picked, setPicked] = useState({ id: null, step: null });
  // A refresh can take a piece away.
  const there = model?.departments.some((d) => d.pieces.some((p) => p.id === picked.id));
  return {
    id: there ? picked.id : (start?.id ?? null),
    step: picked.step ?? start?.step,
    follow: (id) => setPicked((now) => ({ ...now, id })),
    setStep: (step) => setPicked((now) => ({ ...now, step })),
  };
}
