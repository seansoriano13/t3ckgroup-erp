import { scrollToGently } from "@/utils/scroll";
import { useEffect, useRef, useState } from "react";
import {
  Archive,
  ChevronDown,
  ChevronLeft,
  ChevronRight as ChevronRightIcon,
  CircleX,
  MoreHorizontal,
  Pencil,
  Target,
  Trash2,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import Spinner from "../../ui/Spinner";
import Dropdown from "../../ui/Dropdown";
import StatusBadge from "../../StatusBadge";
import ConfirmDialog from "../../ui/ConfirmDialog";
import { getStatusTheme } from "../../../constants/status";
import { NO_LOST_STAGE_REASON, noLostStageOnFlow } from "../markLostAvailability";
import MarkLostButton from "../MarkLostButton";
import MarkLostDialogHost from "../MarkLostDialogHost";
import RevertMoveDialogHost from "../RevertMoveDialogHost";
import ReopenButton from "../ReopenButton";
import { isLostCode, isWonCode } from "../../../constants/sor";
import { lostStagesOfFlow } from "../../../constants/salesFlow";
import FlowStageControl from "../FlowStageControl";
import { stageColorDot, stagePickerClass } from "../../../constants/stageColors";
import FlowVersionBadge from "../FlowVersionBadge";
import SorVersionUpdate from "../SorVersionUpdate";
import StageRibbonScroller from "../StageRibbonScroller";
import { Button } from "../../ui/button";
import CopyLinkButton from "../../ui/CopyLinkButton";
import { Input } from "@/components/ui/input";
import { RequiredMark } from "@/components/ui/RequiredMark";
import { sorCodeOf } from "../../../utils/sorCode";
import { blockedLabels } from "./summary/shared";
import { useIsPhone, useShortScreen } from "@/hooks/useScreenBand";
import { RecordBackButton } from "@/components/record/recordBack";
import ClientLink from "../../client/ClientLink";

/**
 * Two rows: identity/actions (Sales Reference or Company, stage badge,
 * title, version badge, edit/delete/expand/close, prev/next) and the stage
 * ribbon (move destinations, Blocked: N — the ribbon's own click is the Move
 * control, same interaction as before this ticket).
 */
export default function SorModalHeader({
  opportunity,
  isEditing,
  editForm,
  setEditForm,
  handleEditToggle,
  updateMutation,
  deleteMutation,
  archiveMutation,
  canArchive = false,
  onClose,
  isFlowDeal,
  flowCanvas,
  currentFlowStage,
  currentFlowStageTone,
  pipelineStages,
  stageMutation,
  handleStageChange,
  checklist,
  missingRequiredStageFields = [],
  // Issue #885 — true while the conditions or Stage Fields are still loading.
  blockersPending = false,
  isOpen,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  canEdit = false,
  moveDisabled = false,
  moveDisabledReason,
  returnStageIds = [],
}) {
  const activeChevronRef = useRef(null);
  const [markLostOpen, setMarkLostOpen] = useState(false);
  // The SOR the Delete question was asked about, so the answer can only ever delete that one.
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [revertOpen, setRevertOpen] = useState(false);
  // On a screen at most 820px tall (a small laptop) the header saves height:
  // one line for reference, title and client, and the stage ribbon behind a chip.
  const shortScreen = useShortScreen();
  const isPhone = useIsPhone();
  const compact = shortScreen || isPhone;
  const [stagePopoverOpen, setStagePopoverOpen] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    // Two rAFs, not a timeout: the first fires once the browser has committed
    // DialogContent's post-open layout, the second once that layout has
    // painted. A fixed delay guessed wrong often enough that the active stage
    // silently stayed scrolled off-screen on deals past the first couple stages.
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => {
        // Scroll the ribbon strip only. scrollIntoView also scrolls every
        // ancestor, and DialogContent's overflow-hidden still allows that, so
        // the whole modal body slid left on later stages.
        const chevron = activeChevronRef.current;
        const scroller = chevron?.closest(".scrollbar-hide");
        if (!chevron || !scroller) return;
        const c = chevron.getBoundingClientRect();
        const s = scroller.getBoundingClientRect();
        scrollToGently(scroller, {
          left: scroller.scrollLeft + (c.left - s.left) - (s.width - c.width) / 2,
        });
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [opportunity?.status, isOpen, stagePopoverOpen]);

  // #814: Mark as Lost from the More-actions menu, open Stages only. The
  // database is the real gate; this only decides whether to offer it.
  const canMarkLost = isFlowDeal
    ? Boolean(currentFlowStage) && !currentFlowStage.is_terminal
    : !isLostCode(opportunity.status, pipelineStages) && !isWonCode(opportunity.status, pipelineStages);
  const lostStages = flowCanvas
    ? lostStagesOfFlow(flowCanvas.stages, flowCanvas.flow?.won_stage_id)
    : [];
  // #1045: an Outright flow has no Lost Stage, so the server would refuse.
  // Say so up front (until #785 lets any Stage go Lost).
  const noLostStage = noLostStageOnFlow({ isFlowDeal, flowCanvas, lostStages });
  const markLostPossible = canMarkLost && !noLostStage;
  // B20: "Clear to move" is only true for a viewer who can move a SOR that is not already closed.
  const canMoveNow = !moveDisabled && canMarkLost;

  const currentIndex = pipelineStages.findIndex((s) => s.code === opportunity.status);
  const lastIndex = pipelineStages.length - 1;
  // Issue #407 — a required, empty Stage Field blocks the move exactly like
  // an unsatisfied required Condition (`assertStageGateSatisfied` refuses
  // either), so both count toward "Blocked: N" and both name themselves in
  // the ribbon's blockedBy list. Before this, the badge only ever looked at
  // `checklist` and could read "Clear to move" while a Stage Field still
  // blocked the server-side move.
  const blockedLabelList = blockedLabels(checklist, missingRequiredStageFields);
  const blockedCount = blockedLabelList.length;
  // A closed SOR has no move left to judge, so it shows no verdict at all.
  const isClosed = isFlowDeal
    ? Boolean(currentFlowStage?.is_terminal)
    : isLostCode(opportunity.status, pipelineStages) || isWonCode(opportunity.status, pipelineStages);
  const showVerdict = !isClosed && (blockersPending || blockedCount > 0 || canMoveNow);
  const verdictBadge = showVerdict && (
    <span aria-live="polite" className="shrink-0">
      <StatusBadge
        theme={blockersPending ? "mauve" : blockedCount > 0 ? "red" : "green"}
        label={blockersPending ? "Checking…" : blockedCount > 0 ? `Blocked: ${blockedCount}` : "Clear to move"}
      />
    </span>
  );

  const legacyRibbon = (
    <div className="relative w-full">
      <StageRibbonScroller>
        <ol data-stage-ribbon aria-label="Pipeline stage" className="flex h-9 min-w-full w-max gap-[2px]">
          {pipelineStages.map((s, index) => {
            const isCompleted = index < currentIndex;
            const isCurrent = index === currentIndex;
            const isUpcoming = index > currentIndex;
            const tone = s.theme || getStatusTheme(s.code);
            const classes = stagePickerClass(tone);

            return (
              <li
                key={s.code}
                ref={isCurrent ? activeChevronRef : undefined}
                className="flex flex-none"
              >
              <Button
                type="button"
                variant="ghost"
                aria-current={isCurrent ? "step" : undefined}
                aria-disabled={moveDisabled || stageMutation.isPending || isCurrent || undefined}
                aria-label={isCurrent ? `${s.label || s.code} (current stage)` : moveDisabled ? `${s.label || s.code}, you can't move this deal` : `Move to ${s.label || s.code}`}
                onClick={() => {
                  if (!moveDisabled && !stageMutation.isPending && s.code !== opportunity.status) {
                    handleStageChange(s.code);
                  }
                }}
                title={moveDisabled ? moveDisabledReason : undefined}
                className={cn(
                  "relative h-full focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-current flex-none rounded-none px-6 text-xs font-bold tracking-wider uppercase",
                  moveDisabled ? "cursor-default" : "cursor-pointer",
                  isCompleted && classes.completed,
                  isCurrent && classes.current,
                  isUpcoming && classes.upcoming,
                  stageMutation.isPending && "pointer-events-none opacity-50",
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
                  <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", isCurrent ? "bg-current" : stageColorDot(tone))} />
                  {s.label}
                </span>
              </Button>
              </li>
            );
          })}
        </ol>
      </StageRibbonScroller>
      {moveDisabled && moveDisabledReason && (
        <p className="mt-2 text-[11px] font-medium text-muted-foreground">
          {moveDisabledReason}
        </p>
      )}
      {stageMutation.isPending && (
        <div className="absolute inset-0 flex items-center justify-center rounded-md bg-background/50 backdrop-blur-[1px]">
          <Spinner size="sm" />
        </div>
      )}
    </div>
  );

  const stageLine = (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          <p className="flex flex-wrap items-center gap-2.5 text-[11px] font-bold tracking-widest text-muted-foreground uppercase">
            Pipeline Stage
            {isFlowDeal && flowCanvas && (
              <>
                {/* The sale type name is on the version chip, so it is not repeated here. */}
                {flowCanvas.flow.won_stage_id === currentFlowStage?.id ? (
                  <span className="rounded-full bg-green-9/15 px-2 py-0.5 text-green-11">Won</span>
                ) : (
                  currentFlowStage?.is_terminal && (
                    <span className="rounded-full bg-mauve-9/15 px-2 py-0.5 text-mauve-11">Closed</span>
                  )
                )}
              </>
            )}
            {/* Issue #885 — no verdict until the conditions and Stage Fields are in. */}
            {verdictBadge}
          </p>
        </div>
  );

  const stageTrailing = (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <FlowVersionBadge
                opportunity={opportunity}
                onOpenVersion={(snapshotId) => {
                  const stage = opportunity.flow_stage_id;
                  const query = stage ? `?stage=${encodeURIComponent(stage)}` : "";
                  window.open(`/flow-versions/${snapshotId}${query}`, "_blank", "noopener");
                }}
              />
              <SorVersionUpdate opportunity={opportunity} />
            </div>
  );

  const fullStageControl = (onAfterMove) => (
      <div className="w-full">
        {!isFlowDeal && <div className="mb-1.5">{stageLine}</div>}
        {isFlowDeal ? (
          <FlowStageControl
            opportunity={opportunity}
            leading={stageLine}
            trailing={stageTrailing}
            showMarkLost={false}
            isMoving={stageMutation.isPending}
            disabled={moveDisabled}
            blockedBy={blockedLabelList}
            returnStageIds={returnStageIds}
            // In the popover the Keep/Remove dialog is drawn by the header, so closing the popover keeps it.
            onRevertNeedsChoice={
              onAfterMove &&
              (() => {
                onAfterMove();
                setRevertOpen(true);
              })
            }
            onMove={(flowStageId) =>
              {
                onAfterMove?.();
                stageMutation.mutate({ next: flowStageId, reason: null, salesReference: null });
              }
            }
          />
        ) : (
          <>
            {legacyRibbon}
            {/* Mark as Lost lives in the "…" menu (#814). */}
            {/* #813: Reopen takes the same spot on a Lost deal. */}
            {isLostCode(opportunity.status, pipelineStages) && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <ReopenButton opportunity={opportunity} />
              </div>
            )}
          </>
        )}
      </div>
  );

  // The phone chip takes its color from the same palette as the popup's ribbon.
  const currentPipelineStage = pipelineStages[currentIndex];
  const chipTone = isFlowDeal
    ? currentFlowStageTone
    : currentPipelineStage?.theme || getStatusTheme(currentPipelineStage?.code ?? opportunity.status);

  const currentStageLabel = isFlowDeal
    ? currentFlowStage?.name || currentFlowStage?.label || "—"
    : pipelineStages[currentIndex]?.label || opportunity.status;

  // Short screens: the ribbon sits behind one chip that opens it in a popover.
  const stageControl = compact ? (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Dropdown
        usePortal
        isOpen={stagePopoverOpen}
        onToggle={() => setStagePopoverOpen((v) => !v)}
        onClose={() => setStagePopoverOpen(false)}
        matchTriggerWidth={false}
        popoverClassName="popover-enter z-popover w-[min(92vw,56rem)] rounded-xl bg-popover p-3 shadow-2xl ring-1 ring-mauve-6"
        className="min-w-0 max-w-full"
        trigger={
          <Button type="button" variant="outline" size="sm" className={cn("max-w-full gap-1.5 border-transparent", stagePickerClass(chipTone).current)} data-stage-chip aria-label={`Stage: ${currentStageLabel}. Open the stage ribbon`}>
            <span className="opacity-80">Stage:</span>
            <span className="truncate font-bold">{currentStageLabel}</span>
            <ChevronDown size={13} className="shrink-0" />
          </Button>
        }
      >
        {() => fullStageControl(() => setStagePopoverOpen(false))}
      </Dropdown>
      {verdictBadge}
      {isFlowDeal && stageTrailing}
    </div>
  ) : (
    fullStageControl()
  );

  return (
    // px-6 on a phone: the title and the client line up with the tabs' words and the page under them (24px in).
    <div className="flex shrink-0 flex-col gap-2.5 border-b border-border/60 px-6 pt-3 pb-3 max-sm:gap-2 max-sm:pt-2 max-sm:pb-2 sm:px-8">
      {/* Phones: the buttons share the code line, and the title takes the full width below it,
          instead of wrapping in a narrow column beside the buttons. */}
      <div className={cn("flex items-start justify-between gap-3 sm:gap-6", isEditing ? "max-sm:flex-wrap" : "max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:gap-x-3 max-sm:gap-y-0")}>
        <div className={cn("min-w-0 flex-1", isEditing ? "max-sm:basis-full" : "max-sm:contents")}>
          {/* Phones: the code line wraps (badge on its own line) instead of running under the buttons beside it. */}
          <div className={cn("flex min-w-0 items-center gap-x-2.5 max-sm:flex-wrap max-sm:gap-y-1", !(compact && !isEditing) && "mb-1")}>
            <RecordBackButton />
            <div className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
              <Target size={13} strokeWidth={2.5} />
            </div>
            {sorCodeOf(opportunity) && (
              // Kept whole: on a small phone "SOR-4" broke into "SOR-" and "4".
              <span className="shrink-0 whitespace-nowrap font-mono text-[13px] font-bold text-foreground">{sorCodeOf(opportunity)}</span>
            )}
            {opportunity.sales_reference && (
              <span className="shrink-0 font-mono text-[13px] font-bold text-muted-foreground">
                {opportunity.sales_reference}
              </span>
            )}
            {/* The stage strip below shows the stage, so only a lost/old deal's badge is kept here. */}
            {!isFlowDeal && <StatusBadge status={opportunity.status} />}
            {compact && !isEditing && (
              <h2 className="min-w-0 truncate text-base leading-tight font-black tracking-[-0.02em] text-foreground max-sm:hidden" title={opportunity.project_title}>
                {opportunity.project_title}
                <span className="font-medium text-muted-foreground">
                  {" · "}
                  <ClientLink companyId={opportunity.client_company_id}>{opportunity.client_name}</ClientLink>
                </span>
              </h2>
            )}
          </div>
          {isEditing ? (
            <div className="space-y-2 mt-2 max-w-xl">
              <div className="flex items-center gap-1.5">
                <Input
                  value={editForm.project_title}
                  onChange={(e) => setEditForm((f) => ({ ...f, project_title: e.target.value }))}
                  containerClassName="w-full" className="text-lg font-black placeholder:text-muted-foreground/30"
                  placeholder="Project Title"
                  aria-required="true"
                  autoFocus
                />
                <RequiredMark />
              </div>
              <div className="flex items-center gap-1.5">
                <Input
                  value={editForm.client_name}
                  onChange={(e) => setEditForm((f) => ({ ...f, client_name: e.target.value }))}
                  containerClassName="w-full" className="h-auto text-xs font-medium text-muted-foreground bg-transparent border-b border-border/50 focus:border-primary focus:outline-none placeholder:text-muted-foreground/30"
                  placeholder="Company"
                  aria-required="true"
                />
                <RequiredMark />
              </div>
            </div>
          ) : (
            <>
              {/* Phones: the title wraps to two lines instead of being cut. */}
              <h2 className={cn("text-xl leading-tight font-black tracking-[-0.02em] text-foreground max-sm:col-span-2 max-sm:line-clamp-2 sm:truncate", compact && "sm:hidden")} title={opportunity.project_title}>{opportunity.project_title}</h2>
              <p className={cn("truncate text-sm font-medium text-muted-foreground max-sm:col-span-2", compact && "sm:hidden")}>
                <ClientLink companyId={opportunity.client_company_id}>{opportunity.client_name}</ClientLink>
              </p>
            </>
          )}
        </div>
        <div className={cn("-mt-1 -mr-2 flex shrink-0 items-center gap-1 sm:-mr-3", !isEditing && "max-sm:col-start-2 max-sm:row-start-1")}>
          {(hasPrev || hasNext) && (
            <>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={onPrev}
                disabled={!hasPrev}
                title="Previous"
                aria-label="Previous SOR"
                className="text-muted-foreground"
              >
                <ChevronLeft size={17} />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={onNext}
                disabled={!hasNext}
                title="Next"
                aria-label="Next SOR"
                className="text-muted-foreground"
              >
                <ChevronRightIcon size={17} />
              </Button>
              <div className="mx-1 h-4 w-px bg-border/60" />
            </>
          )}
          {isEditing ? (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleEditToggle}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => updateMutation.mutate(editForm)}
                disabled={updateMutation.isPending}
              >
                {updateMutation.isPending ? "Saving..." : "Save"}
              </Button>
            </>
          ) : (
            <>
              {canEdit && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={handleEditToggle}
                  title="Edit"
                  aria-label="Edit SOR"
                  className="text-muted-foreground"
                >
                  <Pencil size={16} />
                </Button>
              )}
              {/* Rarely-used actions live behind one menu so the header keeps a single row of intent. */}
              <Dropdown
                usePortal
                placement="bottom-end"
                popoverClassName="popover-enter z-popover w-max min-w-52 rounded-xl bg-popover p-1.5 shadow-2xl ring-1 ring-mauve-6"
                trigger={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    title="More actions"
                    aria-label="More actions"
                    className="text-muted-foreground"
                  >
                    <MoreHorizontal size={17} />
                  </Button>
                }
              >
                {({ close }) => (
                  <div role="menu" aria-label="More actions" className="flex flex-col gap-0.5">
                    {canMarkLost && (
                      <Button
                        type="button"
                        role="menuitem"
                        variant="ghost"
                        disabled={noLostStage}
                        title={noLostStage ? NO_LOST_STAGE_REASON : undefined}
                        onClick={() => {
                          close();
                          setMarkLostOpen(true);
                        }}
                        className="h-auto justify-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-foreground"
                      >
                        <CircleX size={14} className="text-muted-foreground" />
                        <span className="flex flex-col">
                          Mark as Lost
                          {noLostStage && (
                            <span className="text-xs font-normal text-muted-foreground">{NO_LOST_STAGE_REASON}</span>
                          )}
                        </span>
                      </Button>
                    )}
                    {canArchive && archiveMutation && (
                      <Button
                        type="button"
                        role="menuitem"
                        variant="ghost"
                        onClick={() => {
                          close();
                          archiveMutation.mutate(!opportunity?.archived_at);
                        }}
                        className="h-auto justify-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-foreground"
                      >
                        <Archive size={14} className="text-muted-foreground" />
                        {opportunity?.archived_at ? "Un-archive SOR" : "Archive SOR"}
                      </Button>
                    )}
                    {canEdit && (
                      <Button
                        type="button"
                        role="menuitem"
                        variant="ghost"
                        onClick={() => {
                          close();
                          setDeleteTarget({ id: opportunity.id, code: sorCodeOf(opportunity) });
                          setDeleteOpen(true);
                        }}
                        className="h-auto justify-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-foreground hover:bg-red-9/10 hover:text-red-11"
                      >
                        <Trash2 size={14} className="text-red-11" />
                        Delete SOR
                      </Button>
                    )}
                  </div>
                )}
              </Dropdown>
              <CopyLinkButton size="icon" iconSize={17} />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={onClose}
                title="Close"
                aria-label="Close"
                className="text-muted-foreground"
              >
                <X size={17} />
              </Button>
            </>
          )}
        </div>
      </div>

      {stageControl}
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Delete ${deleteTarget?.code || "this SOR"}?`}
        description={
          markLostPossible
            ? "The record is archived, not erased. Client stopped responding? Mark as Lost instead, so it shows in reports."
            : "The record is archived, not erased."
        }
        confirmLabel="Confirm Deletion"
        tone="destructive"
        onConfirm={() => deleteMutation.mutate(deleteTarget.id)}
      />
      <RevertMoveDialogHost
        opportunity={opportunity}
        stageName={currentFlowStage?.name}
        isOpen={revertOpen}
        onClose={() => setRevertOpen(false)}
      />
      <MarkLostDialogHost
        opportunity={opportunity}
        lostStages={lostStages}
        isOpen={markLostOpen}
        onClose={() => setMarkLostOpen(false)}
      />
    </div>
  );
}
