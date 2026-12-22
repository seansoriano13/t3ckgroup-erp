import { RequiredMark } from "@/components/ui/RequiredMark";
import React, { useId } from "react"
import { MessageCircle } from "lucide-react"
import { Textarea } from "@/components/ui/textarea"
import GradeSelector from "./GradeSelector"
import { FieldBox } from "@/components/ui/FieldBox";

/** The remarks box the head writes before grading or returning; it also fills the timeline message. */
function RemarksField({ remarks, setRemarks, timelineMessageRef, className }) {
  const id = useId()
  return (
    <div className={`flex flex-col gap-1.5 ${className ?? ""}`}>
      <FieldBox htmlFor={id} label={<><MessageCircle size={11} />
        Remarks
        <span className="font-normal normal-case tracking-normal text-muted-foreground/60">
          (required to reject)
        </span></>} />
      <Textarea
        id={id}
        value={remarks}
        onChange={(e) => {
          setRemarks(e.target.value)
          if (timelineMessageRef?.current !== undefined) {
            timelineMessageRef.current = e.target.value
          }
        }}
        placeholder="Leave feedback for the employee..."
        className="w-full bg-card border border-border text-foreground rounded-xl p-3 outline-none transition-[color,background-color,border-color,box-shadow,opacity] h-20 resize-none text-[13px] shadow-sm"
      />
    </div>
  )
}

/**
 * The head's grading work inside the Grade step of the Your move card: the grade, then the remarks, above the
 * Approve and Return buttons. The same state as the window, so the 1 to 5 keys still pick the grade.
 */
export function TaskGradeWork({ grade, setGrade, remarks, setRemarks, timelineMessageRef }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-1.5">
        <FieldBox label={<>Performance Grade <RequiredMark /></>} />
        <GradeSelector grade={grade} onSelect={setGrade} canEvaluate finalized={false} />
      </div>
      <RemarksField remarks={remarks} setRemarks={setRemarks} timelineMessageRef={timelineMessageRef} />
    </div>
  )
}

/**
 * `gradeInCard`: the Your move card shows, so grading happens there (for whoever the engine asks) and the grade
 * box here is left out until the task is graded, when it shows the grade read-only as before.
 */
export default function TaskEvaluationSection({
  isEditing,
  canReEvalGrade,
  editGrade,
  setEditGrade,
  isComplete,
  isNotApproved,
  isFinalized,
  canEvaluate,
  task,
  activeTask,
  approvalGrade,
  setApprovalGrade,
  approvalRemarks,
  setApprovalRemarks,
  timelineMessageRef,
  gradeInCard = false,
}) {
  return (
    <>
      {/* --- GRADE EDIT (Re-evaluation during edit mode) --- */}
      {canReEvalGrade && (
        <div className="flex flex-col gap-1.5 pt-2">
          <FieldBox label={<>Performance Grade
            <span className="font-normal normal-case tracking-normal text-muted-foreground/70">
              (editing)
            </span></>} className="pl-1" />
          <GradeSelector
            grade={editGrade}
            onSelect={setEditGrade}
            canEvaluate={true}
            finalized={false}
          />
        </div>
      )}

      {/* --- GRADE SELECTOR (for evaluation) --- */}
      {!isEditing && !(gradeInCard && !isFinalized) && (
        <div
          className={`p-4 rounded-xl border ${
            isComplete
              ? "bg-muted/50/50 border-border"
              : isNotApproved
                ? "bg-destructive/10 border-destructive/20"
                : "border-mauve-8"
          }`}
        >
          <div className="grid gap-1 mb-3">
            <div className="text-xs font-bold uppercase tracking-wider">
              {isFinalized
                ? "Performance Grade"
                : canEvaluate
                  ? <>Performance Grade <RequiredMark /></>
                  : "Evaluation Status (Not Yet Evaluated)"}
            </div>

            {isFinalized && task.evaluatedByName && (
              <div className="text-[11px] text-muted-foreground flex items-center justify-between">
                <div className="flex items-center gap-1">
                  Evaluated by:{" "}
                  <span className="font-bold text-muted-foreground">
                    {task.evaluatedByName}
                  </span>
                </div>
                {task.evaluatedById === task.loggedById && (
                  <span className="px-2 py-0.5 rounded-full bg-purple-900/20 text-plum-9 text-label font-black uppercase tracking-widest border border-purple-500/30">
                    Self-Verified
                  </span>
                )}
              </div>
            )}
          </div>

          <GradeSelector
            grade={isFinalized ? activeTask?.grade : approvalGrade}
            onSelect={setApprovalGrade}
            canEvaluate={canEvaluate && !isFinalized}
            finalized={isFinalized}
          />

          {/* --- APPROVAL REMARKS (only shown to evaluators before finalization) --- */}
          {canEvaluate && !isFinalized && (
            <RemarksField
              className="mt-4"
              remarks={approvalRemarks}
              setRemarks={setApprovalRemarks}
              timelineMessageRef={timelineMessageRef}
            />
          )}
        </div>
      )}
    </>
  )
}
