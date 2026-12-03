import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { cn } from "../../lib/utils";
import { salesFlowService } from "../../services/salesFlowService";
import { flowStageTone, isLostFlowStage, lostStagesOfFlow, outgoingStages } from "../../constants/salesFlow";
import { bracketRuns } from "../flow-canvas/flowCanvasLayout";
import RevertStageButton from "./RevertStageButton";
import MarkLostButton from "./MarkLostButton";
import ReopenButton from "./ReopenButton";
import StageRibbonScroller from "./StageRibbonScroller";

/**
 * The stage control for a deal that runs a Sales Flow (issue #36, ADR 0006).
 *
 * WHY THIS IS NOT THE CHEVRON RIBBON
 * The ribbon in OpportunityDetailsModal draws the whole pipeline as a line and
 * colours each step completed / current / upcoming by comparing its position
 * against the deal's. That is exactly the presumption a graph removes: a flow
 * has branches, skips and loops, so there is no "index of the current Stage"
 * and no "everything after it". Rendering a graph as a line would show the
 * Operations Manager a shape the system does not implement — the "agreed on
 * behaviour nobody observed" failure this project exists to eliminate.
 *
 * So this shows what is actually true: where the deal is now, and every Stage
 * it may move to next. Those are the outgoing edges she drew, and nothing
 * else is offered, because a path that was never drawn never happens.
 */
/**
 * `leading` is drawn on the left of the top line, with the Revert / Mark as Lost /
 * Reopen buttons on its right, so the SOR header spends one line on both.
 */
export default function FlowStageControl({ opportunity, onMove, isMoving, blockedBy = [], returnStageIds = [], disabled = false, leading = null, trailing = null, showMarkLost = true, onRevertNeedsChoice }) {
  const { data: canvas } = useQuery({
    queryKey: ["salesFlow", opportunity.sale_type_id],
    queryFn: () => salesFlowService.getFlow(opportunity.sale_type_id),
    enabled: Boolean(opportunity.sale_type_id),
  });

  // A long flow overflows the ribbon; bring the current Stage into view.
  // Two frames so the modal's open animation settles before measuring.
  // Scrolls the ribbon only: scrollIntoView would also scroll every ancestor,
  // jumping a page that shows the ribbon inline down to it.
  const currentRef = useRef(null);
  useEffect(() => {
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => {
        const chip = currentRef.current;
        const strip = chip?.closest(".overflow-x-auto");
        if (!chip || !strip) return;
        const c = chip.getBoundingClientRect();
        const s = strip.getBoundingClientRect();
        strip.scrollLeft += c.left + c.width / 2 - (s.left + s.width / 2);
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [canvas, opportunity.flow_stage_id]);

  if (!canvas) return null;

  const { flow, stages, edges } = canvas;
  const current = stages.find((s) => s.id === opportunity.flow_stage_id) || null;
  const destinations = outgoingStages(opportunity.flow_stage_id, stages, edges);

  // Conditions block the way *out* of the current Stage, so an unmet one
  // blocks every destination equally. Until this existed a blocked tile
  // looked exactly like an open one: the click went to the server, was
  // refused by `assertStageGateSatisfied`, and came back as a toast. Now the
  // refusal is visible before the click, naming what is missing.
  const isBlocked = blockedBy.length > 0;
  const blockedTitle = isBlocked
    ? `Blocked — missing: ${blockedBy.join(", ")}`
    : disabled
      ? "You do not have access to move this stage."
      : undefined;

  // Runs of consecutive Stages sharing one bracket label, in canvas order — a
  // brace draws above each labelled run, the same `bracketRuns` grouping the
  // Flow Canvas editor and the locked-snapshot viewer draw (issue #182). An
  // unlabeled Stage is its own one-Stage run with no brace, so mixing
  // bracketed and bare Stages never merges them under a heading neither drew.
  const runs = bracketRuns(stages);
  const sortedStages = runs.flatMap((run) => run.stages);
  const hasBrackets = runs.some((run) => run.label);

  const currentIndex = current ? sortedStages.findIndex((s) => s.id === current.id) : -1;
  const lastIndex = sortedStages.length - 1;

  // A Stage's own `color` (migration 20260828090000) wins when set; otherwise
  // this falls back to the same role classification FlowCanvasNode draws on
  // the canvas (Entry/Won/Terminal/Plain), so a Stage nobody has recolored
  // still reads as *something* meaningful instead of defaulting to mauve.
  const TONE_CLASSES = {
    green: { current: "bg-green-9 text-white", completed: "bg-green-9/20 text-green-11 hover:bg-green-9/30" },
    amber: { current: "bg-amber-9 text-white", completed: "bg-amber-9/20 text-amber-11 hover:bg-amber-9/30" },
    blue: { current: "bg-blue-9 text-white", completed: "bg-blue-9/20 text-blue-11 hover:bg-blue-9/30" },
    red: { current: "bg-red-9 text-white", completed: "bg-red-9/20 text-red-11 hover:bg-red-9/30" },
    violet: { current: "bg-violet-9 text-white", completed: "bg-violet-9/20 text-violet-11 hover:bg-violet-9/30" },
    orange: { current: "bg-orange-9 text-white", completed: "bg-orange-9/20 text-orange-11 hover:bg-orange-9/30" },
    mauve: { current: "bg-mauve-9 text-white", completed: "bg-mauve-9/20 text-mauve-11 hover:bg-mauve-9/30" },
  };

  let globalIndex = -1;

  const actions = (
    <div className="flex flex-wrap items-center gap-2">
      <RevertStageButton opportunity={opportunity} stageName={current?.name} onNeedsChoice={onRevertNeedsChoice} />
      {showMarkLost && current && !current.is_terminal && (
        <MarkLostButton
          opportunity={opportunity}
          lostStages={lostStagesOfFlow(stages, flow?.won_stage_id)}
        />
      )}
      {current && isLostFlowStage(current, flow?.won_stage_id ?? null) && (
        <ReopenButton opportunity={opportunity} />
      )}
    </div>
  );

  return (
    <div className="w-full space-y-2">
      {leading ? (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          {leading}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {trailing}
            {actions}
          </div>
        </div>
      ) : null}
      <StageRibbonScroller className="w-full">
        <div className="flex w-max min-w-full items-end gap-[2px]">
            {runs.map((run) => (
              <div key={run.stages[0].id} className="flex flex-col">
                {run.label ? (
                  <div className="mx-1 mb-1.5 flex">
                    <span
                      className="max-w-full truncate rounded-full bg-violet-9 px-2 py-0.5 text-[9px] font-black tracking-[0.12em] text-white uppercase shadow-sm"
                      title={run.label}
                    >
                      {run.label}
                    </span>
                  </div>
                ) : (
                  hasBrackets && <div className="mb-1.5 h-[19px]" />
                )}

                <ul
                  className={cn(
                    "flex h-9 gap-[2px]",
                    run.label && "border-t-2 border-violet-8 pt-1",
                  )}
                >
                  {run.stages.map((s) => {
                    const index = ++globalIndex;
                    const isCompleted = index < currentIndex;
                    const isCurrent = index === currentIndex;
                    const isUpcoming = index > currentIndex;

                    const tone = flowStageTone(s, flow, stages);
                    const classes = TONE_CLASSES[tone] || TONE_CLASSES.mauve;

                    const isDestination = destinations.some((d) => d.id === s.id);
                    // A move skips gates only when going backward (#390, #831).
                    const isBackwardReturn = returnStageIds.includes(s.id) && current && s.sort_order < current.sort_order;
                    const isBlockedDestination = isDestination && isBlocked && !isBackwardReturn;
                    const isClickable = isDestination && !isBlockedDestination && !disabled;

                    return (
                      <li
                        key={s.id}
                        ref={isCurrent ? currentRef : undefined}
                        title={isBlockedDestination || (isDestination && disabled) ? blockedTitle : undefined}
                        onClick={() => {
                          if (!isMoving && isClickable) {
                            onMove(s.id);
                          }
                        }}
                        className={cn(
                          "relative flex flex-none items-center justify-center px-6 text-xs font-bold tracking-wider uppercase transition-all duration-200",
                          isClickable ? "cursor-pointer hover:brightness-110" : "cursor-default",
                          !isUpcoming && isBlockedDestination && "opacity-40 saturate-50",
                          !isUpcoming && isDestination && disabled && "opacity-40 saturate-50",
                          isCompleted && classes.completed,
                          isCurrent && cn(classes.current, "shadow-inner"),
                          isUpcoming && "bg-muted text-muted-foreground",
                          isMoving && "pointer-events-none opacity-50",
                        )}
                        style={{
                          clipPath:
                            index === 0
                              ? "polygon(0 0, calc(100% - 14px) 0, 100% 50%, calc(100% - 14px) 100%, 0 100%)"
                              : index === lastIndex
                                ? "polygon(0 0, 100% 0, 100% 100%, 0 100%, 14px 50%)"
                                : "polygon(0 0, calc(100% - 14px) 0, 100% 50%, calc(100% - 14px) 100%, 0 100%, 14px 50%)",
                        }}
                      >
                        <span
                          className={cn(
                            "flex items-center gap-1.5 whitespace-nowrap",
                            index > 0 && index < lastIndex && "pl-2",
                            index === lastIndex && "pl-3",
                          )}
                        >
                          {isCurrent && (
                            <div className="size-1.5 shrink-0 animate-pulse rounded-full bg-white" />
                          )}
                          {s.name}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
        </div>
      </StageRibbonScroller>

      {/* Sale Type name and the Won/terminal indicator moved up to sit next
          to the "Pipeline Stage" label in OpportunityDetailsModal, beside the
          rest of the deal's identity rather than buried under the ribbon. */}
      {isBlocked && destinations.length > 0 && (
        <p className="text-[11px] font-semibold text-amber-11">
          Can't move on yet — missing: {blockedBy.join(", ")}.
        </p>
      )}

      {!leading && actions}

      {current?.is_terminal && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-label font-bold tracking-widest text-muted-foreground uppercase">
            Deals stop here
          </span>
        </div>
      )}
    </div>
  );
}
