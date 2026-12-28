import { useMemo } from "react";
import { useZoom } from "./useZoom";
import ZoomFigure from "./ZoomFigure";
import { zoomModel, zoomStart } from "./zoomModel";

/**
 * How one SOR's contract becomes one person's commission: the contract, the pool, the department, the
 * person. `view` is what commission_sor_view sent, so it can show nothing this viewer may not see. It
 * starts on the viewer, or on `employeeId` on someone else's page. `children` go under it.
 */
export default function CommissionZoom({ view, viewerId, employeeId = null, children }) {
  const model = useMemo(() => zoomModel(view, viewerId), [view, viewerId]);
  const start = useMemo(() => model && zoomStart(model, employeeId), [model, employeeId]);
  const zoom = useZoom(model, start);

  if (!start) return <p className="text-sm text-muted-foreground">{model ? "No Commission Department has a share yet." : "There is no Commission Rate for this SOR's date yet, so there is nothing to show."}</p>;
  return <ZoomFigure model={model} zoom={zoom}>{children}</ZoomFigure>;
}
