import { scrollIntoViewGently } from "@/utils/scroll";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "../context/AuthContext";

// Hooks
import { useLogTaskData } from "../hooks/useLogTaskData";
import { useLogTaskHandlers } from "../hooks/useLogTaskHandlers";

// Components
import LogTaskDetailsSection from "./log-task/LogTaskDetailsSection";
import LogTaskPropertyBar from "./log-task/LogTaskPropertyBar";
import LogTaskAssignmentBar from "./log-task/LogTaskAssignmentBar";
import ModalShell from "@/components/ui/ModalShell";
import { Checkbox } from "@/components/ui/checkbox";
import Spinner from "@/components/ui/Spinner";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import PeoplePicker from "@/components/ui/PeoplePicker";
import { Switch } from "@/components/ui/switch";

import { Textarea } from "@/components/ui/textarea";
import { FieldBox } from "@/components/ui/FieldBox";
// ═════════════════════════════════════════════════════════════
//  MODAL COMPONENT
// ═════════════════════════════════════════════════════════════
import { categoryMatchesUnit, isSharedCategory } from "../lib/categoryScope";

export default function LogTaskModal({
  isOpen,
  onClose,
  mode = "normal",
  onSubmitOverride,
  initialData,
  // For a form opened from a chat (#1959): where it stacks, and what it shows above the form.
  layer = "record",
  step,
  extra,
  keepDraft,
  openOnSave,
  prepare,
}) {
  const { user } = useAuth();

  // Issue #204 Part 2 — held here rather than in useLogTaskHandlers' formData
  // since it's specific to the automation path, and merged into the payload
  // only at submit rather than threaded through every non-automation caller.
  const [confirmMode, setConfirmMode] = useState(initialData?.confirmMode);
  const [decider, setDecider] = useState(initialData?.decider || []);
  useEffect(() => {
    if (!isOpen) return;
    setConfirmMode(initialData?.confirmMode);
    setDecider(initialData?.decider || []);
  }, [isOpen, initialData]);

  const titleRef = useRef(null);
  const scrollContainerRef = useRef(null);
  const categoryRef = useRef(null);
  const priorityRef = useRef(null);
  const endTimeRef = useRef(null);
  const assignmentRef = useRef(null);

  // ── Data Hook ─────────────────────────────────────────────
  const { categories, employees, availableHeads, isLoadingData, roles } =
    useLogTaskData(isOpen, user);

  // ── Handlers & Form Hook ──────────────────────────────────
  const {
    formData,
    setFormData,
    selectedHead,
    setSelectedHead,
    committeeRole,
    setCommitteeRole,
    othersRemarks,
    setOthersRemarks,
    showChecklist,
    setShowChecklist,
    openPopover,
    setOpenPopover,
    createMore,
    setCreateMore,
    handleChange,
    handleTogglePopover,
    handleSubmit,
    handleClose,
    isSubmitting,
    hrDeptFilter,
    setHrDeptFilter,
    hrSubDeptFilter,
    setHrSubDeptFilter,
  } = useLogTaskHandlers({
    isOpen,
    onClose,
    user,
    categories,
    employees,
    availableHeads,
    roles,
    mode,
    onSubmitOverride: onSubmitOverride
      ? (payload) =>
          onSubmitOverride({
            ...payload,
            confirmMode,
            decider: confirmMode === "confirm" ? decider : undefined,
          })
      : onSubmitOverride,
    initialData,
    keepDraft,
    openOnSave,
    prepare,
  });

  // ── Auto-scroll Helper ────────────────────────────────────
  const scrollToElement = (ref, isSelect = false) => {
    if (ref.current) {
      setTimeout(() => {
        const el = ref.current;
        const popover = document.querySelector(".popover-enter");

        if (popover) {
          scrollIntoViewGently(popover, "center");
        } else {
          scrollIntoViewGently(el, isSelect ? "center" : "nearest");
        }
      }, 150);
    }
  };

  const togglePopoverWithScroll = (name) => {
    handleTogglePopover(name);
    if (name === "category") scrollToElement(categoryRef);
    if (name === "priority") scrollToElement(priorityRef);
    if (name === "endTime") scrollToElement(endTimeRef);
  };

  // ── Effects ───────────────────────────────────────────────
  useEffect(() => {
    if (isOpen) {
      setTimeout(() => titleRef.current?.focus(), 150);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handler = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        document.getElementById("log-task-form")?.requestSubmit();
      }
      if (e.key === "Escape") {
        if (openPopover) setOpenPopover(null);
        else handleClose();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [isOpen, openPopover, onClose, setOpenPopover, handleClose]);

  // ── Derived / Computed ────────────────────────────────────
  const selectedCategoryObj = categories.find(
    (c) => c.category_id === formData.categoryId,
  );
  const isCommittee = selectedCategoryObj?.description
    ?.toUpperCase()
    .includes("COMMITTEE");
  const isOthersGlobal =
    selectedCategoryObj?.category_id?.toUpperCase().includes("OTHERS") ||
    selectedCategoryObj?.description?.toUpperCase().includes("OTHERS");

  const { isHr } = roles;

  const uniqueDepts = [
    ...new Set(
      [
        ...categories.map((c) => c.department),
        ...employees.map((e) => e.department),
      ].filter(Boolean),
    ),
  ].sort();

  const uniqueSubDepts = [
    ...new Set(
      [
        ...categories
          .filter((c) => !hrDeptFilter || c.department === hrDeptFilter)
          .map((c) => c.sub_department),
        ...employees
          .filter((e) => !hrDeptFilter || e.department === hrDeptFilter)
          .map((e) => e.sub_department),
      ].filter(Boolean),
    ),
  ].sort();

  const filteredEmployees = employees
    .filter((emp) => {
      if (!isHr) return true;
      if (hrDeptFilter && emp.department !== hrDeptFilter) return false;
      if (hrSubDeptFilter && emp.sub_department !== hrSubDeptFilter)
        return false;
      return true;
    })
    .sort((a, b) => {
      if (a.id === user.id) return -1;
      if (b.id === user.id) return 1;
      return a.name.localeCompare(b.name);
    });

  const selectedEmployeeInfo = employees.find(
    (emp) => emp.id === formData.loggedById,
  ) || {
    department: user?.department || "N/A",
    sub_department: user?.sub_department || user?.subDepartment || "N/A",
  };

  const filteredCategories = categories.filter((cat) => {
    if (isSharedCategory(cat)) return true;
    if (isHr && hrSubDeptFilter)
      return (
        cat.sub_department === hrSubDeptFilter &&
        (!hrDeptFilter || cat.department === hrDeptFilter)
      );
    if (isHr && hrDeptFilter) return cat.department === hrDeptFilter;
    return categoryMatchesUnit(
      cat,
      selectedEmployeeInfo.department,
      selectedEmployeeInfo.sub_department,
    );
  });


  return (
    <ModalShell
      open={isOpen}
      onOpenChange={(open) => !open && handleClose()}
      layer={layer}
      step={step}
      size="compact"
      expandable
      badge={user?.department?.charAt(0)?.toUpperCase() || "T"}
      badgeClassName="bg-muted text-muted-foreground"
      crumbs={["New task"]}
      title="Log a task"
      // The form below is the scroller, so the shell's body only frames it.
      bodyClassName="gap-0 overflow-hidden p-0"
      footerStart={
        <>
          {/* A form filled from one message makes one task at a time. */}
          {keepDraft !== false && (
            <FieldBox inline className="group flex cursor-pointer items-center gap-2">
              <Checkbox checked={createMore} onCheckedChange={setCreateMore} />
              <span className="text-[11px] font-semibold text-muted-foreground transition-colors group-hover:text-foreground">
                Create more
              </span>
            </FieldBox>
          )}
          <span className="hidden items-center gap-1.5 sm:flex">
            <kbd className="rounded border border-border bg-muted/80 px-1.5 py-0.5 font-sans text-[9px] text-muted-foreground">Ctrl</kbd>
            <span>+</span>
            <kbd className="rounded border border-border bg-muted/80 px-1.5 py-0.5 font-sans text-[9px] text-muted-foreground">Enter</kbd>
            <span className="ml-0.5">to save</span>
          </span>
        </>
      }
      actions={
        <Button type="submit" form="log-task-form" disabled={isSubmitting} className="h-8 rounded-lg px-6">
          {isSubmitting ? (
            <>
              <Spinner size="sm" />
              <span>Logging…</span>
            </>
          ) : (
            <>
              <Check size={16} strokeWidth={3} />
              <span>Log Task</span>
            </>
          )}
        </Button>
      }
    >
        <form
          id="log-task-form"
          ref={scrollContainerRef}
          onSubmit={(e) => handleSubmit(e, { isCommittee, isOthersGlobal })}
          className={`flex-1 overflow-y-auto px-5 py-3 flex flex-col min-h-0 ${openPopover ? "pb-[300px]" : "pb-6"}`}
        >
          {extra}

          <LogTaskDetailsSection
            formData={formData}
            handleChange={handleChange}
            titleRef={titleRef}
            selectedEmployeeInfo={selectedEmployeeInfo}
            showChecklist={showChecklist}
            onToggleChecklist={() => setShowChecklist(!showChecklist)}
            onChecklistChange={(value) =>
              setFormData((prev) => ({ ...prev, checklist: value }))
            }
            onAttachmentsChange={(urls) =>
              setFormData((prev) => ({ ...prev, attachments: urls }))
            }
            mode={mode}
          />

          {mode === "automation" && (
            <div className="mt-2 mb-1 rounded-lg border border-dashed border-mauve-7 px-3 py-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-muted-foreground">
                  Require confirmation before running
                </span>
                <Switch
                  checked={confirmMode === "confirm"}
                  onCheckedChange={(next) => setConfirmMode(next ? "confirm" : undefined)}
                />
              </div>
              {confirmMode === "confirm" && (
                <div className="mt-2 space-y-1">
                  <span className="text-label font-bold text-muted-foreground uppercase tracking-widest">
                    Decider (defaults to the Deal Owner)
                  </span>
                  <PeoplePicker value={decider} onChange={setDecider} allowRoles allowDepartments placeholder="Add Decider" />
                </div>
              )}
            </div>
          )}

          <LogTaskPropertyBar
            formData={formData}
            setFormData={setFormData}
            categories={filteredCategories}
            isLoadingData={isLoadingData}
            categoryRef={categoryRef}
            priorityRef={priorityRef}
            endTimeRef={endTimeRef}
            setCommitteeRole={setCommitteeRole}
            setOthersRemarks={setOthersRemarks}
            openPopover={openPopover}
            onTogglePopover={togglePopoverWithScroll}
            mode={mode}
          />

          {/* Committee / Others details */}
          {(isCommittee || isOthersGlobal) && (
            <div className="py-3 animate-slide-down">
              {!isCommittee && (
                <FieldBox label="Others Details" className="block mb-2" />
              )}

              {isCommittee && (
                <div className="bg-mauve-4/80 /40 p-4 rounded-xl border border-mauve-5/60 /50 mb-3">
                  <FieldBox label="SELECT COMMITTEE ROLE" className="block mb-3" />
                  <div className="flex flex-wrap gap-2">
                    {["EVENT", "CREATIVE", "DEMO", "BAC", "ODOO", "OTHERS"].map(
                      (role) => (
                        <Button
                          key={role}
                          type="button"
                          variant="outline"
                          onClick={(e) => {
                            e.preventDefault();
                            setCommitteeRole(role);
                          }}
                          className={`h-auto px-4 py-2 rounded-full text-[11px] font-bold tracking-wider duration-200 ${
                            committeeRole === role
                              ? "bg-primary text-primary-foreground border-primary hover:bg-primary dark:bg-primary dark:text-primary-foreground dark:border-primary shadow-md"
                              : "bg-card text-mauve-11 border-mauve-5 hover:border-mauve-5 hover:bg-mauve-2   dark:text-muted-foreground dark:hover:bg-muted shadow-sm"
                          }`}
                        >
                          {role}
                        </Button>
                      ),
                    )}
                  </div>
                </div>
              )}

              {(isOthersGlobal || committeeRole === "OTHERS") && (
                <div className="animate-slide-down">
                  {isCommittee && committeeRole === "OTHERS" && (
                    <FieldBox label="Others Details" className="block mb-2" />
                  )}
                  <Textarea
                    placeholder="Specify details..."
                    value={othersRemarks}
                    onChange={(e) => setOthersRemarks(e.target.value)}
                    className="h-20 resize-none rounded-lg px-3 py-2 text-xs md:text-xs"
                  />
                </div>
              )}
            </div>
          )}

          <LogTaskAssignmentBar
            formData={formData}
            setFormData={setFormData}
            roles={roles}
            employees={employees}
            availableHeads={availableHeads}
            filteredEmployees={filteredEmployees}
            selectedHead={selectedHead}
            setSelectedHead={setSelectedHead}
            assignmentRef={assignmentRef}
            uniqueDepts={uniqueDepts}
            uniqueSubDepts={uniqueSubDepts}
            hrDeptFilter={hrDeptFilter}
            setHrDeptFilter={setHrDeptFilter}
            hrSubDeptFilter={hrSubDeptFilter}
            setHrSubDeptFilter={setHrSubDeptFilter}
            onScroll={scrollToElement}
            user={user}
            openPopover={openPopover}
            onTogglePopover={togglePopoverWithScroll}
            mode={mode}
          />
        </form>
    </ModalShell>
  );
}
