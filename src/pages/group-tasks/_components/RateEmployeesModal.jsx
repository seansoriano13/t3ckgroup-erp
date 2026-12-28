import { useState, useEffect } from "react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { X, Star } from "lucide-react";
import GradeSelector from "../../../components/GradeSelector";
import { confirmActionToast } from "../../../components/ui/CustomToast";
import { parseChecklist } from "@/utils/checklist";
import ChecklistTaskRenderer from "../../../components/ChecklistTaskRenderer";

import { Textarea } from "@/components/ui/textarea";
import { FieldBox } from "@/components/ui/FieldBox";
export default function RateEmployeesModal({
  isOpen,
  onClose,
  task,
  onSubmit,
  isSubmitting,
}) {
  const [ratings, setRatings] = useState([]);

  useEffect(() => {
    if (isOpen && task) {
      // Initialize ratings state
      // Resetting on open is the point: the modal keeps its fields mounted
      // between openings, so without this the next open shows the last
      // session's input. isOpen is the external event being followed.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setRatings(
        task.members.map((m) => ({
          memberId: m.id,
          employeeName: m.employee?.name || "Unknown",
          taskDescription: m.task_description,
          checklist: m.checklist,
          grade: m.grade || 0,
          gradeRemarks: m.grade_remarks || "",
          status: m.status,
        })),
      );
    }
  }, [isOpen, task]);

  const handleRatingChange = (memberId, field, value) => {
    setRatings((prev) =>
      prev.map((r) => (r.memberId === memberId ? { ...r, [field]: value } : r)),
    );
  };

  const notDone = ratings.filter((r) => r.status === "PENDING").length;
  // Someone may have sent the task here by hand, because part of it will never be finished.
  const canSubmit = ratings.length > 0 && (notDone === 0 || task?.status === "AWAITING_EVALUATION");

  const submit = () =>
    onSubmit(
      ratings.map((r) => ({
        memberId: r.memberId,
        grade: r.grade,
        gradeRemarks: r.gradeRemarks,
      })),
    );

  const handleSubmit = () => {
    if (!canSubmit) return;

    const unrated = ratings.filter((r) => r.grade === 0).length;
    const people = (n) => `${n} ${n === 1 ? "member" : "members"}`;
    const missing = [
      notDone > 0 && `${people(notDone)} did not finish.`,
      unrated > 0 && `${people(unrated)} ${unrated === 1 ? "has" : "have"} no grade.`,
    ].filter(Boolean);
    if (missing.length === 0) return submit();
    confirmActionToast(
      notDone > 0 ? "Not everyone is done" : "Missing Grades",
      `${missing.join(" ")} Submit the ratings anyway?`,
      "Submit anyway",
      "submit",
      submit,
    );
  };

  if (!task) return null;

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false}
        className="p-0 gap-0 flex flex-col sm:max-w-4xl max-h-[90dvh] overflow-hidden"
      >
        {/* HEADER */}
        <div className="flex items-start justify-between px-6 pt-5 pb-4 border-b border-mauve-3/40 shrink-0 relative overflow-hidden bg-card">
          <div className="space-y-1 mt-1">
            <div className="flex items-center gap-2 mb-2.5">
              <span className="text-label font-bold bg-warning/10 text-amber-10 px-2.5 py-0.5 rounded-full uppercase tracking-widest shadow-sm border border-amber-500/20">
                Evaluation Mode
              </span>
            </div>
            <h2 className="text-2xl font-black text-foreground tracking-tight leading-tight">
              Rate Group Members
            </h2>
            <div className="flex items-center gap-4 text-xs font-semibold text-muted-foreground mt-2">
              <span className="truncate max-w-[400px]">For: {task.title}</span>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={onClose}
              className="rounded-md text-muted-foreground hover:bg-muted/80 hover:text-foreground"
              aria-label="Close"
            >
              <X size={15} />
            </Button>
          </div>
        </div>

        {/* CONTENT */}
        <div className="p-6 overflow-y-auto custom-scrollbar flex-1 space-y-6 bg-card/50">
          <p className="text-[13px] text-muted-foreground font-medium leading-relaxed max-w-2xl">
            Evaluate the performance of each member based on their specific
            responsibilities. Please ensure all grades are provided before
            submitting.
          </p>

          <div className="space-y-4">
            {ratings.map((rating) => (
              <div
                key={rating.memberId}
                className="p-5 border border-border rounded-xl shadow-sm hover:shadow-md transition-shadow duration-300 bg-card"
              >
                <div className="flex flex-col lg:flex-row gap-6">
                  {/* Info */}
                  <div className="flex-1 space-y-3">
                    <div className="flex items-center gap-2">
                      <h3 className="font-extrabold text-sm text-foreground tracking-tight">
                        {rating.employeeName}
                      </h3>
                      <span
                        className={`text-label font-bold px-2 py-0.5 rounded shadow-sm uppercase tracking-wider ${
                          rating.status === "DONE"
                            ? "bg-green-9/10 text-green-10 border border-green-500/20"
                            : "bg-warning/10 text-amber-10 border border-amber-500/20"
                        }`}
                      >
                        {rating.status}
                      </span>
                    </div>

                    <div className="bg-muted/20 p-3 rounded-xl border border-border/50">
                      <span className="font-bold uppercase tracking-widest text-label text-muted-foreground block mb-1">
                        Assigned Task
                      </span>
                      {/* Description and checklist are separate fields now, so
                          an assignment can have either, both, or (for older
                          rows) a checklist still sitting in task_description.
                          parseChecklist covers all three. */}
                      {(() => {
                        const items = parseChecklist(
                          rating.checklist ?? rating.taskDescription,
                        );
                        const hasText = rating.taskDescription?.trim() &&
                          !rating.taskDescription.trim().startsWith("[") &&
                          !rating.taskDescription.trim().startsWith("{");

                        if (!hasText && items.length === 0) {
                          return (
                            <p className="text-[13px] text-muted-foreground italic">
                              No assignment details recorded.
                            </p>
                          );
                        }

                        return (
                          <>
                            {hasText && (
                              <p className="text-[13px] text-foreground leading-relaxed line-clamp-3 whitespace-pre-wrap">
                                {rating.taskDescription}
                              </p>
                            )}
                            {items.length > 0 && (
                              <div className={hasText ? "mt-2" : ""}>
                                <ChecklistTaskRenderer
                                  description={items}
                                  isOwner={false}
                                  disabled={true}
                                />
                              </div>
                            )}
                          </>
                        );
                      })()}
                    </div>

                    {rating.status !== "DONE" && (
                      <p className="text-label font-bold text-amber-9 uppercase tracking-widest flex items-center gap-1.5 bg-warning/10 w-fit px-2 py-1 rounded-md border border-amber-500/20">
                        Warning: Task not marked DONE by employee
                      </p>
                    )}
                  </div>

                  {/* Rating Controls */}
                  <div className="flex flex-col gap-4 lg:w-[280px] shrink-0 bg-muted/10 p-4 rounded-xl border border-border/50">
                    <div>
                      <FieldBox label="Performance Grade" className="block mb-2" />
                      <GradeSelector
                        grade={rating.grade}
                        onSelect={(g) =>
                          handleRatingChange(rating.memberId, "grade", g)
                        }
                        canEvaluate={true}
                      />
                    </div>
                    <div>
                      <FieldBox label="Remarks (Optional)" className="block mb-2" />
                      <Textarea
                        value={rating.gradeRemarks}
                        onChange={(e) =>
                          handleRatingChange(
                            rating.memberId,
                            "gradeRemarks",
                            e.target.value,
                          )
                        }
                        placeholder="Add feedback for this member…"
                        className="h-20 min-h-0 resize-none text-[13px] md:text-[13px]"
                      />
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* FOOTER */}
        <div className="px-6 py-4 border-t border-border bg-muted/30 flex items-center justify-between shrink-0">
          <div className="hidden sm:flex items-center gap-3 text-label text-muted-foreground font-medium">
            <div className="flex items-center gap-1">
              <kbd className="px-1.5 py-0.5 bg-muted/80 border border-border rounded text-muted-foreground font-sans text-label">
                Esc
              </kbd>
              <span>to close</span>
            </div>
            {ratings.length > 0 && !canSubmit && (
              <span className="text-destructive font-bold bg-destructive/10 px-2 py-0.5 rounded border border-red-500/20">
                Cannot submit: Not all members are DONE
              </span>
            )}
          </div>

          <div className="flex items-center gap-3 ml-auto">
            <Button
              variant="ghost"
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              onClick={handleSubmit}
              disabled={isSubmitting || !canSubmit}
              className="gap-2"
            >
              <Star size={14} fill="currentColor" />
              {isSubmitting ? "Submitting…" : "Submit Ratings & Complete"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
